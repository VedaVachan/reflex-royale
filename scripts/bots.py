# usage: python scripts/bots.py ROOMCODE COUNT [URL]
import asyncio
import random
import sys

import socketio

FALSE_START_CHANCE = 0.05
MIN_TAP_MS = 180
MAX_TAP_MS = 450


async def start_bot(number, room_code, url, stopped):
    sio = socketio.AsyncClient()
    state = None
    round_number = 0
    will_false_start = False

    @sio.event
    async def connect():
        await sio.emit('join', (room_code, f'Bot {number}'))

    @sio.on('problem')
    def on_problem(message):
        stop(message)

    @sio.on('room-closed')
    def on_room_closed():
        stop('The room was closed.')

    def stop(message):
        if not stopped.done():
            stopped.set_result(message)

    @sio.on('state')
    def on_state(new_state):
        nonlocal state
        state = new_state
        if number == 1 and new_state['phase'] == 'finished':
            print(f"winner: {new_state['standings'][0]['name']}", flush=True)

    @sio.on('ready')
    async def on_ready(new_round):
        nonlocal round_number, will_false_start
        round_number = new_round
        will_false_start = random.random() < FALSE_START_CHANCE
        if state['alive'] and will_false_start:
            await asyncio.sleep(0.5)
            await sio.emit('tap', (round_number, 0))

    @sio.on('go')
    async def on_go():
        if not state['alive'] or will_false_start:
            return
        ms = random.uniform(MIN_TAP_MS, MAX_TAP_MS)
        await asyncio.sleep(ms / 1000)
        await sio.emit('tap', (round_number, ms))

    await sio.connect(url, retry=True)


async def main():
    room_code = sys.argv[1] if len(sys.argv) > 1 else ''
    bot_count = sys.argv[2] if len(sys.argv) > 2 else '10'
    url = sys.argv[3] if len(sys.argv) > 3 else 'http://localhost:3000'

    if not room_code or not bot_count.isdigit() or int(bot_count) < 1:
        sys.exit('usage: python scripts/bots.py ROOMCODE COUNT [URL]')

    print(f'{bot_count} bots joining {room_code} on {url}', flush=True)
    stopped = asyncio.get_running_loop().create_future()
    numbers = range(1, int(bot_count) + 1)
    await asyncio.gather(*(start_bot(number, room_code, url, stopped) for number in numbers))
    sys.exit(await stopped)


asyncio.run(main())
