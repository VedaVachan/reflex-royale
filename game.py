import math
import re
import secrets
import time
import uuid
from dataclasses import dataclass, field

TEAM_ROUNDS = 5
TEAM_MAX_PLAYERS = 15
MIN_PLAYERS = 2
MIN_RED_MS = 1500
MAX_RED_MS = 5000
ROUND_TIMEOUT_MS = 3000
MISS_PENALTY_MS = 1000
# nobody really reacts faster than this, so it has to be a guess
FALSE_START_MS = 100
ROOM_MAX_IDLE_MS = 30 * 60 * 1000
MAX_NAME_LENGTH = 16
CODE_LENGTH = 4
CODE_LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ'  # no O or I, they look like 0 and 1

rooms = {}


def now_ms():
    return int(time.time() * 1000)


@dataclass
class Player:
    name: str
    # secret, the phone needs it to rejoin
    id: str = field(default_factory=lambda: str(uuid.uuid4()))
    sid: str | None = None
    connected: bool = True
    alive: bool = True
    eliminated_in_round: int | None = None
    total: int = 0
    tap: dict | None = None  # {'status': 'ok' | 'false-start' | 'miss', 'ms'}


@dataclass
class Room:
    code: str
    # secret, the host needs it to reconnect
    host_id: str = field(default_factory=lambda: str(uuid.uuid4()))
    host_sid: str | None = None
    # only set when the host plays along on their phone
    host_player: Player | None = None
    mode: str = 'team'
    phase: str = 'lobby'
    round: int = 0
    players: list = field(default_factory=list)
    round_results: list = field(default_factory=list)
    last_activity: float = field(default_factory=now_ms)


def is_number(value):
    # True counts as 1 in python, so leave out booleans
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def create_room():
    while True:
        code = ''.join(secrets.choice(CODE_LETTERS) for _ in range(CODE_LENGTH))
        if code not in rooms:
            break
    rooms[code] = Room(code)
    return rooms[code]


def get_room(code):
    return rooms.get(code)


def delete_room(room):
    rooms.pop(room.code, None)


def get_idle_rooms(now=None):
    now = now_ms() if now is None else now
    return [room for room in rooms.values() if now - room.last_activity > ROOM_MAX_IDLE_MS]


def set_mode(room, mode):
    if room.phase == 'lobby' and mode in ('team', 'tournament'):
        room.mode = mode


def make_unique_name(room, raw_name):
    base_name = re.sub(r'\s+', ' ', raw_name.strip())[:MAX_NAME_LENGTH].strip()
    if not base_name:
        return ''

    taken = {player.name.lower() for player in room.players}
    name = base_name
    number = 2
    while name.lower() in taken:
        suffix = f' {number}'
        name = base_name[:MAX_NAME_LENGTH - len(suffix)].strip() + suffix
        number += 1
    return name


def add_player(room, raw_name):
    """Returns (player, error), one of them is None."""
    if room.phase != 'lobby':
        return None, 'That game has already started.'
    name = make_unique_name(room, raw_name)
    if not name:
        return None, 'Please enter a name.'
    player = Player(name)
    room.players.append(player)
    return player, None


def remove_player(room, player):
    if room.phase == 'lobby':
        room.players.remove(player)
    else:
        # keep them in the list so the leaderboard stays complete
        disconnect_player(room, player)


def disconnect_player(room, player):
    player.connected = False
    if is_round_running(room) and player.alive and not player.tap:
        player.tap = {'status': 'miss', 'ms': None}


def get_alive_players(room):
    return [player for player in room.players if player.alive]


def get_start_error(room):
    if room.phase != 'lobby':
        return 'The game has already started.'
    connected = sum(player.connected for player in room.players)
    if connected < MIN_PLAYERS:
        return f'You need at least {MIN_PLAYERS} players.'
    if room.mode == 'team' and len(room.players) > TEAM_MAX_PLAYERS:
        return f'Team mode is for up to {TEAM_MAX_PLAYERS} players. Switch to Tournament.'
    return None


def is_round_running(room):
    return room.phase in ('waiting', 'go')


def start_round(room):
    room.round += 1
    room.phase = 'waiting'
    room.round_results = []
    for player in room.players:
        player.tap = None
        # don't make everyone wait for a phone that isn't there
        if player.alive and not player.connected:
            player.tap = {'status': 'miss', 'ms': None}


def go_green(room):
    room.phase = 'go'


def record_tap(room, player, round_number, ms):
    if not is_round_running(room) or not player.alive or player.tap:
        return False
    if not is_number(round_number) or round_number != room.round:
        return False
    if not is_number(ms) or not math.isfinite(ms):
        return False

    if room.phase == 'waiting' or ms < FALSE_START_MS:
        player.tap = {'status': 'false-start', 'ms': None}
    elif ms > ROUND_TIMEOUT_MS:
        player.tap = {'status': 'miss', 'ms': None}
    else:
        # round() would turn 200.5 into 200, this always rounds .5 up
        player.tap = {'status': 'ok', 'ms': math.floor(ms + 0.5)}
    return True


def has_everyone_tapped(room):
    return all(player.tap for player in get_alive_players(room))


def end_round(room):
    alive_players = get_alive_players(room)
    for player in alive_players:
        if not player.tap:
            player.tap = {'status': 'miss', 'ms': None}

    if room.mode == 'team':
        for player in alive_players:
            # capped, otherwise not tapping at all would beat a very slow tap
            if player.tap['status'] == 'ok':
                player.total += min(player.tap['ms'], MISS_PENALTY_MS)
            else:
                player.total += MISS_PENALTY_MS
    else:
        for player in choose_eliminated(alive_players):
            player.alive = False
            player.eliminated_in_round = room.round

    room.round_results = rank_round(alive_players)

    if room.mode == 'team':
        is_over = room.round >= TEAM_ROUNDS
    else:
        is_over = len(get_alive_players(room)) == 1
    room.phase = 'finished' if is_over else 'results'


def choose_eliminated(alive_players):
    times = sorted(p.tap['ms'] for p in alive_players if p.tap['status'] == 'ok')

    # everyone missed, so nobody goes out and the round gets replayed
    if not times:
        return []

    survivor_count = len(alive_players) - len(alive_players) // 2
    # slowest time that still gets through. only times above it are dropped,
    # so players tied exactly at the cutoff all stay in
    cutoff = times[min(survivor_count, len(times)) - 1]
    return [p for p in alive_players if p.tap['status'] != 'ok' or p.tap['ms'] > cutoff]


def rank_round(alive_players):
    finishers = [p for p in alive_players if p.tap['status'] == 'ok']
    finishers.sort(key=lambda p: p.tap['ms'])
    others = [p for p in alive_players if p.tap['status'] != 'ok']

    round_results = []
    for player in finishers + others:
        place = None
        if player.tap['status'] == 'ok':
            place = 1 + sum(p.tap['ms'] < player.tap['ms'] for p in finishers)
        round_results.append({
            'name': player.name,
            'status': player.tap['status'],
            'ms': player.tap['ms'],
            'place': place,
            'total': player.total,
            'eliminated': not player.alive,
        })
    return round_results


def get_standings(room):
    key = team_key if room.mode == 'team' else tournament_key
    return [
        {
            'place': 1 + sum(key(other) < key(player) for other in room.players),
            'name': player.name,
            'total': player.total,
            'eliminatedInRound': player.eliminated_in_round,
        }
        for player in sorted(room.players, key=key)
    ]


def tournament_key(player):
    # the champion has no eliminated_in_round, so count that as lasting forever
    return -(player.eliminated_in_round or math.inf)


def team_key(player):
    return player.total


def reset_room(room):
    room.phase = 'lobby'
    room.round = 0
    room.round_results = []
    room.players = [player for player in room.players if player.connected]
    for player in room.players:
        player.alive = True
        player.eliminated_in_round = None
        player.total = 0
        player.tap = None


# player ids stay out of these views, anyone who knows an id can rejoin as that player.
# the keys are camelCase because the browser code reads them
def get_host_view(room):
    alive_players = get_alive_players(room)
    return {
        'code': room.code,
        'mode': room.mode,
        'phase': room.phase,
        'round': room.round,
        'totalRounds': TEAM_ROUNDS,
        'players': [{'name': p.name, 'connected': p.connected} for p in room.players],
        'aliveCount': len(alive_players),
        'tappedCount': sum(player.tap is not None for player in alive_players),
        'results': room.round_results,
        'standings': get_standings(room) if room.phase == 'finished' else [],
    }


def get_player_view(room, player):
    return {
        'code': room.code,
        'name': player.name,
        'isHost': player is room.host_player,
        'alive': player.alive,
        'mode': room.mode,
        'phase': room.phase,
        'round': room.round,
        'totalRounds': TEAM_ROUNDS,
        'aliveCount': len(get_alive_players(room)),
        'results': room.round_results,
        'standings': get_standings(room) if room.phase == 'finished' else [],
    }
