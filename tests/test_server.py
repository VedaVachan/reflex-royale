"""Plays against the real server like a browser would."""
import asyncio
import urllib.error
import urllib.request

import pytest
from socketio import AsyncSimpleClient

import game
import server


@pytest.fixture
def short_rounds(monkeypatch):
    monkeypatch.setattr(game, 'MIN_RED_MS', 150)
    monkeypatch.setattr(game, 'MAX_RED_MS', 300)
    monkeypatch.setattr(game, 'ROUND_TIMEOUT_MS', 700)


async def connect(url):
    client = AsyncSimpleClient()
    await client.connect(url)
    return client


async def wait_for(client, wanted, check=lambda message: True):
    """Skips other messages until the wanted one arrives, and returns its data."""
    while True:
        event, *args = await client.receive(timeout=5)
        message = args[0] if args else None
        if event == wanted and check(message):
            return message


async def wait_for_phase(client, phase):
    return await wait_for(client, 'state', lambda state: state['phase'] == phase)


async def open_room(url):
    host = await connect(url)
    await host.emit('create-room')
    return host, await wait_for(host, 'room-created')


async def join(url, code, name):
    player = await connect(url)
    await player.emit('join', (code, name))
    return player, await wait_for(player, 'joined')


async def host_and_play(url, name):
    host = await connect(url)
    await host.emit('host-and-play', name)
    return host, await wait_for(host, 'joined')


async def close(*clients):
    for client in clients:
        await client.disconnect()


def test_players_can_join_with_a_lowercase_code_and_get_unique_names(url):
    async def play():
        host, room = await open_room(url)
        first, _ = await join(url, room['code'].lower(), 'Sam')
        second, me = await join(url, room['code'], 'Sam')
        assert me['name'] == 'Sam 2'
        state = await wait_for(host, 'state', lambda state: len(state['players']) == 2)
        assert [player['name'] for player in state['players']] == ['Sam', 'Sam 2']
        await close(host, first, second)
    asyncio.run(play())


def test_joining_an_unknown_room_shows_a_problem(url):
    async def play():
        player = await connect(url)
        await player.emit('join', ('OOOO', 'Sam'))
        assert await wait_for(player, 'problem') == 'No room with that code.'
        await close(player)
    asyncio.run(play())


def test_the_host_cannot_start_with_one_player(url):
    async def play():
        host, room = await open_room(url)
        player, _ = await join(url, room['code'], 'Sam')
        await host.emit('start-game')
        assert await wait_for(host, 'problem') == 'You need at least 2 players.'
        await close(host, player)
    asyncio.run(play())


def test_a_full_round(url, short_rounds):
    async def play():
        host, room = await open_room(url)
        ann, _ = await join(url, room['code'], 'Ann')
        ben, _ = await join(url, room['code'], 'Ben')
        await host.emit('start-game')

        await wait_for(ben, 'ready')
        await ben.emit('tap', (1, 0))
        await wait_for(ann, 'go')
        await ann.emit('tap', (1, 250))
        state = await wait_for_phase(host, 'results')
        results = [(row['name'], row['status'], row['ms']) for row in state['results']]
        assert results == [('Ann', 'ok', 250), ('Ben', 'false-start', None)]
        await close(host, ann, ben)
    asyncio.run(play())


def test_the_host_can_reconnect_but_only_with_the_secret_id(url):
    async def play():
        host, room = await open_room(url)
        await close(host)

        stranger = await connect(url)
        await stranger.emit('rejoin-host', (room['code'], 'wrong id'))
        await wait_for(stranger, 'room-closed')

        host = await connect(url)
        await host.emit('rejoin-host', (room['code'], room['hostId']))
        assert (await wait_for(host, 'state'))['code'] == room['code']
        await close(stranger, host)
    asyncio.run(play())


def test_opening_a_new_room_closes_the_old_one_for_its_players(url):
    async def play():
        host, room = await open_room(url)
        player, _ = await join(url, room['code'], 'Sam')
        await host.emit('create-room')
        await wait_for(player, 'room-closed')
        new_room = await wait_for(host, 'room-created')
        assert new_room['code'] != room['code']
        await close(host, player)
    asyncio.run(play())


def test_pages_and_qr_code_load(url):
    async def get_code():
        host, room = await open_room(url)
        await close(host)
        return room['code']

    code = asyncio.run(get_code())
    for path in ('/', '/host.html', '/player.js', f'/qr/{code}'):
        assert urllib.request.urlopen(url + path).status == 200
    with pytest.raises(urllib.error.HTTPError, match='404'):
        urllib.request.urlopen(url + '/qr/NOPE')


def test_a_host_who_plays_along_counts_as_a_player(url):
    async def play():
        host, me = await host_and_play(url, 'Hana')
        state = await wait_for(host, 'host-state')
        assert [player['name'] for player in state['players']] == ['Hana']
        await host.emit('start-game')
        assert await wait_for(host, 'problem') == 'You need at least 2 players.'

        ben, _ = await join(url, me['code'], 'Ben')
        assert not (await wait_for(ben, 'state'))['isHost']
        await wait_for(host, 'host-state', lambda state: len(state['players']) == 2)
        await host.emit('start-game')
        await wait_for(ben, 'ready')
        await wait_for(host, 'ready')
        await close(host, ben)
    asyncio.run(play())


def test_a_host_who_plays_along_needs_a_name(url):
    async def play():
        host = await connect(url)
        await host.emit('host-and-play', '  ')
        assert await wait_for(host, 'problem') == 'Please enter a name.'
        await close(host)
    asyncio.run(play())


def test_only_the_host_can_choose_the_mode_start_and_go_on(url, short_rounds):
    async def play():
        host, me = await host_and_play(url, 'Hana')
        ben, _ = await join(url, me['code'], 'Ben')
        room = game.get_room(me['code'])

        async def ben_tries(event, *data):
            await ben.emit(event, *data)
            # an unknown room always gets an answer, so after it the server has seen both
            await ben.emit('rejoin-host', (me['code'], 'wrong id'))
            await wait_for(ben, 'room-closed')

        await ben_tries('set-mode', 'tournament')
        assert room.mode == 'team'
        await ben_tries('start-game')
        assert room.phase == 'lobby'

        await host.emit('start-game')
        await wait_for_phase(ben, 'results')
        await ben_tries('next-round')
        assert (room.phase, room.round) == ('results', 1)

        await host.emit('next-round')
        await wait_for(ben, 'ready')
        assert room.round == 2
        await close(host, ben)
    asyncio.run(play())


def test_a_host_who_is_out_can_still_start_the_next_round(url, short_rounds):
    async def play():
        host, me = await host_and_play(url, 'Hana')
        others = [(await join(url, me['code'], name))[0] for name in ('Ann', 'Ben', 'Cas')]
        await host.emit('set-mode', 'tournament')
        await host.emit('start-game')
        for player in others[:2]:
            await wait_for(player, 'go')
            await player.emit('tap', (1, 250))
        state = await wait_for_phase(host, 'results')
        assert not state['alive']
        assert state['aliveCount'] == 2

        await host.emit('next-round')
        await wait_for(others[0], 'ready')
        await close(host, *others)
    asyncio.run(play())


def test_a_host_who_plays_along_is_still_the_host_after_a_refresh(url, short_rounds):
    async def play():
        host, me = await host_and_play(url, 'Hana')
        ben, _ = await join(url, me['code'], 'Ben')
        await host.emit('start-game')
        await wait_for(host, 'ready')
        await close(host)

        host = await connect(url)
        await host.emit('rejoin', (me['code'], me['playerId']))
        assert (await wait_for(host, 'state'))['isHost']
        assert (await wait_for(host, 'host-state'))['code'] == me['code']
        await wait_for_phase(host, 'results')
        await host.emit('next-round')
        await wait_for(host, 'ready')
        await close(host, ben)
    asyncio.run(play())


def test_when_a_host_who_plays_along_leaves_the_room_closes(url):
    async def play():
        host, me = await host_and_play(url, 'Hana')
        ben, _ = await join(url, me['code'], 'Ben')
        await host.emit('leave')
        await wait_for(ben, 'room-closed')
        await wait_for(host, 'room-closed')
        assert game.get_room(me['code']) is None
        await close(host, ben)
    asyncio.run(play())


def test_both_app_names_start_the_full_game():
    assert server.fastapi_app is server.app


def test_the_browser_has_to_check_for_new_files(url):
    for path in ('/', '/host.html', '/shared.js'):
        response = urllib.request.urlopen(url + path)
        assert response.headers['Cache-Control'] == 'no-cache'
