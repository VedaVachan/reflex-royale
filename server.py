import asyncio
import io
import logging
import os
import random
import socket
from contextlib import suppress
from pathlib import Path

import segno
import socketio
import uvicorn
from fastapi import FastAPI, Request, Response
from fastapi.staticfiles import StaticFiles

import game

fastapi_app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
sio = socketio.AsyncServer(async_mode='asgi')

players_by_sid = {}  # sid -> (room, player)
rooms_by_host_sid = {}
timers = {}  # room code -> task


# without this the browser may keep using an old shared.js together with a new host.js,
# and then the page stays empty. no-cache means it has to ask if the file changed
@fastapi_app.middleware('http')
async def always_check_for_new_files(request: Request, call_next):
    response = await call_next(request)
    response.headers['Cache-Control'] = 'no-cache'
    return response


@fastapi_app.get('/qr/{code}')
async def qr_code(code: str, request: Request):
    if not game.get_room(code):
        return Response(status_code=404)
    # render puts a proxy in front, without this the QR link says http instead of https
    scheme = request.headers.get('x-forwarded-proto', request.url.scheme).split(',')[0]
    qr = segno.make(f"{scheme}://{request.headers['host']}/?room={code}", error='m', micro=False)
    svg = io.BytesIO()
    qr.save(svg, kind='svg', border=2, light='white', omitsize=True)
    return Response(svg.getvalue(), media_type='image/svg+xml')


# this has to come after /qr, because it answers every other path
fastapi_app.mount('/', StaticFiles(directory=Path(__file__).parent / 'public', html=True))


# awaiting an emit lets other events run in between, so a tap could arrive while a round is
# half finished. instead everything goes in this queue and one task sends it in order
outbox = asyncio.Queue()


def send(to, event, data=None):
    outbox.put_nowait(sio.emit(event, data, to=to))


async def send_outbox():
    while True:
        message = await outbox.get()
        try:
            await message
        except Exception:
            logging.exception('could not send a message')


def send_host_state(room):
    if room.host_sid:
        # a host who plays along already gets 'state' as a player
        event = 'host-state' if room.host_player else 'state'
        send(room.host_sid, event, game.get_host_view(room))


def send_player_state(room, player):
    if player.connected:
        send(player.sid, 'state', game.get_player_view(room, player))


def send_state_to_all(room):
    send_host_state(room)
    for player in room.players:
        send_player_state(room, player)


async def run_timer(room, callback, ms):
    await asyncio.sleep(ms / 1000)
    # remove it first, or a callback that sets the next timer would cancel itself
    timers.pop(room.code)
    callback(room)


def set_room_timer(room, callback, ms):
    clear_room_timer(room)
    timers[room.code] = sio.start_background_task(run_timer, room, callback, ms)


def clear_room_timer(room):
    if room.code in timers:
        timers.pop(room.code).cancel()


def start_round(room):
    game.start_round(room)
    send(room.code, 'ready', room.round)
    send_host_state(room)
    set_room_timer(room, go_green, random.uniform(game.MIN_RED_MS, game.MAX_RED_MS))
    finish_round_if_done(room)  # in case every player left is offline


def go_green(room):
    game.go_green(room)
    send(room.code, 'go')
    send_host_state(room)
    set_room_timer(room, finish_round, game.ROUND_TIMEOUT_MS)


def finish_round(room):
    clear_room_timer(room)
    game.end_round(room)
    send_state_to_all(room)


def finish_round_if_done(room):
    if game.is_round_running(room) and game.has_everyone_tapped(room):
        finish_round(room)


def close_room(room):
    clear_room_timer(room)
    game.delete_room(room)
    send(room.code, 'room-closed')
    if room.host_sid:
        if not room.host_player:
            send(room.host_sid, 'room-closed')
        rooms_by_host_sid.pop(room.host_sid, None)
    for player in room.players:
        players_by_sid.pop(player.sid, None)
    outbox.put_nowait(sio.close_room(room.code))


# clients can send anything, and calling .strip() on a number would fail
def to_text(value):
    return value if isinstance(value, str) else ''


def find_hosted_room(sid):
    room = rooms_by_host_sid.get(sid)
    if room:
        room.last_activity = game.now_ms()
    return room


def find_player(sid):
    room, player = players_by_sid.get(sid, (None, None))
    if room:
        room.last_activity = game.now_ms()
    return room, player


def connect_host(sid, room):
    old_sid = room.host_sid
    room.host_sid = sid
    if old_sid and old_sid != sid:
        rooms_by_host_sid.pop(old_sid, None)
        disconnect_old_tab(old_sid)
    rooms_by_host_sid[sid] = room
    send_host_state(room)


async def connect_player(sid, room, player):
    old_sid = player.sid
    player.sid = sid
    player.connected = True
    if old_sid and old_sid != sid:
        players_by_sid.pop(old_sid, None)
        disconnect_old_tab(old_sid)
    players_by_sid[sid] = (room, player)
    if player is room.host_player:
        rooms_by_host_sid.pop(old_sid, None)
        rooms_by_host_sid[sid] = room
        room.host_sid = sid
    await sio.enter_room(sid, room.code)

    send(sid, 'joined', {'code': room.code, 'playerId': player.id, 'name': player.name})
    send_player_state(room, player)
    send_host_state(room)


def disconnect_old_tab(sid):
    # not in the outbox, because closing a dead connection can take a while
    sio.start_background_task(sio.disconnect, sid)


@sio.on('create-room')
def on_create_room(sid):
    old_room = find_hosted_room(sid)
    if old_room:
        # the host page creates a room when it hears room-closed, so telling it here would loop
        old_room.host_sid = None
        close_room(old_room)
    room = game.create_room()
    send(sid, 'room-created', {'code': room.code, 'hostId': room.host_id})
    connect_host(sid, room)


@sio.on('host-and-play')
async def on_host_and_play(sid, name=None):
    if find_player(sid)[1] or find_hosted_room(sid):
        return  # double tap on create
    room = game.create_room()
    player, error = game.add_player(room, to_text(name))
    if error:
        game.delete_room(room)
        send(sid, 'problem', error)
        return
    room.host_player = player
    await connect_player(sid, room, player)


@sio.on('rejoin-host')
def on_rejoin_host(sid, code=None, host_id=None):
    room = game.get_room(to_text(code))
    if not room or room.host_id != host_id:
        send(sid, 'room-closed')
        return
    connect_host(sid, room)


@sio.on('set-mode')
def on_set_mode(sid, mode=None):
    room = find_hosted_room(sid)
    if room:
        game.set_mode(room, mode)
        send_host_state(room)


@sio.on('start-game')
def on_start_game(sid):
    room = find_hosted_room(sid)
    if not room:
        return
    error = game.get_start_error(room)
    if error:
        send(sid, 'problem', error)
        return
    start_round(room)


@sio.on('next-round')
def on_next_round(sid):
    room = find_hosted_room(sid)
    if room and room.phase == 'results':
        start_round(room)


@sio.on('play-again')
def on_play_again(sid):
    room = find_hosted_room(sid)
    if room and room.phase == 'finished':
        game.reset_room(room)
        send_state_to_all(room)


@sio.on('join')
async def on_join(sid, code=None, name=None):
    if find_player(sid)[1]:
        return  # double tap on join
    room = game.get_room(to_text(code).strip().upper())
    if not room:
        send(sid, 'problem', 'No room with that code.')
        return
    player, error = game.add_player(room, to_text(name))
    if error:
        send(sid, 'problem', error)
        return
    room.last_activity = game.now_ms()
    await connect_player(sid, room, player)


@sio.on('rejoin')
async def on_rejoin(sid, code=None, player_id=None):
    room = game.get_room(to_text(code))
    player = next((p for p in room.players if p.id == player_id), None) if room else None
    if not player:
        send(sid, 'room-closed')
        return
    await connect_player(sid, room, player)


@sio.on('tap')
def on_tap(sid, round_number=None, ms=None):
    room, player = find_player(sid)
    if player and game.record_tap(room, player, round_number, ms):
        send_host_state(room)
        finish_round_if_done(room)


@sio.on('leave')
async def on_leave(sid):
    room, player = find_player(sid)
    if not player:
        return
    if player is room.host_player:
        close_room(room)  # nobody else could start the next round
        return
    game.remove_player(room, player)
    player.sid = None
    del players_by_sid[sid]
    await sio.leave_room(sid, room.code)
    send_host_state(room)
    finish_round_if_done(room)


@sio.on('disconnect')
def on_disconnect(sid, reason):
    # an old tab was already taken out of both dicts when the new one connected,
    # so when it closes late nothing happens here
    hosted_room = rooms_by_host_sid.pop(sid, None)
    if hosted_room:
        hosted_room.host_sid = None

    room, player = players_by_sid.pop(sid, (None, None))
    if not player:
        return
    player.sid = None
    game.disconnect_player(room, player)
    send_host_state(room)
    finish_round_if_done(room)


async def close_idle_rooms():
    while True:
        await asyncio.sleep(60)
        for room in game.get_idle_rooms():
            close_room(room)


background_tasks = []


async def start_background_tasks():
    # asyncio can throw away a running task if nothing keeps a reference to it
    background_tasks.append(sio.start_background_task(send_outbox))
    background_tasks.append(sio.start_background_task(close_idle_rooms))


# both names are the full game. fastapi_app on its own has the pages but no socket.io, and
# when render started that one, the host page stayed empty
app = fastapi_app = socketio.ASGIApp(sio, fastapi_app, on_startup=start_background_tasks)


# "python server.py" also lets phones on the same wifi connect
if __name__ == '__main__':
    port = int(os.environ.get('PORT', 3000))
    with suppress(OSError):
        for address in socket.gethostbyname_ex(socket.gethostname())[2]:
            print(f'on wifi: http://{address}:{port}')
    uvicorn.run(app, host='0.0.0.0', port=port)
