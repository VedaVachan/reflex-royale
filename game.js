const crypto = require('crypto');

const TEAM_ROUNDS = 5;
const TEAM_MAX_PLAYERS = 15;
const MIN_PLAYERS = 2;
const MIN_RED_MS = 1500;
const MAX_RED_MS = 5000;
const ROUND_TIMEOUT_MS = 3000;
const MISS_PENALTY_MS = 1000;
// nobody really reacts faster than this, so it has to be a guess
const FALSE_START_MS = 100;
const ROOM_MAX_IDLE_MS = 30 * 60 * 1000;
const MAX_NAME_LENGTH = 16;
const CODE_LENGTH = 4;
const CODE_LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // no O or I, they look like 0 and 1

const rooms = new Map();

function createRoom() {
  let code;
  do {
    code = '';
    for (let i = 0; i < CODE_LENGTH; i++) {
      code += CODE_LETTERS[crypto.randomInt(CODE_LETTERS.length)];
    }
  } while (rooms.has(code));

  const room = {
    code,
    hostId: crypto.randomUUID(), // secret, the host needs it to reconnect
    hostSocketId: null,
    mode: 'team',
    phase: 'lobby',
    round: 0,
    players: [],
    roundResults: [],
    lastActivity: Date.now(),
  };
  rooms.set(code, room);
  return room;
}

function getRoom(code) {
  return rooms.get(code);
}

function deleteRoom(room) {
  rooms.delete(room.code);
}

function getIdleRooms(now = Date.now()) {
  return [...rooms.values()].filter((room) => now - room.lastActivity > ROOM_MAX_IDLE_MS);
}

function setMode(room, mode) {
  if (room.phase !== 'lobby') return;
  if (mode === 'team' || mode === 'tournament') room.mode = mode;
}

function makeUniqueName(room, rawName) {
  const letters = [...rawName.trim().replace(/\s+/g, ' ')]; // spread so emoji don't get cut in half
  const baseName = letters.slice(0, MAX_NAME_LENGTH).join('').trim();
  if (!baseName) return '';

  function isTaken(name) {
    return room.players.some((player) => player.name.toLowerCase() === name.toLowerCase());
  }

  let name = baseName;
  for (let number = 2; isTaken(name); number++) {
    const suffix = ' ' + number;
    name = [...baseName].slice(0, MAX_NAME_LENGTH - suffix.length).join('').trim() + suffix;
  }
  return name;
}

function addPlayer(room, rawName) {
  if (room.phase !== 'lobby') return { error: 'That game has already started.' };

  const name = makeUniqueName(room, rawName);
  if (!name) return { error: 'Please enter a name.' };

  const player = {
    id: crypto.randomUUID(), // secret, the phone needs it to rejoin
    socketId: null,
    name,
    connected: true,
    alive: true,
    eliminatedInRound: null,
    total: 0,
    tap: null, // { status: 'ok' | 'false-start' | 'miss', ms }
  };
  room.players.push(player);
  return { player };
}

function removePlayer(room, player) {
  if (room.phase === 'lobby') {
    room.players = room.players.filter((other) => other !== player);
  } else {
    // keep them in the list so the leaderboard stays complete
    disconnectPlayer(room, player);
  }
}

function disconnectPlayer(room, player) {
  player.connected = false;
  const roundIsRunning = room.phase === 'waiting' || room.phase === 'go';
  if (roundIsRunning && player.alive && !player.tap) {
    player.tap = { status: 'miss', ms: null };
  }
}

function getAlivePlayers(room) {
  return room.players.filter((player) => player.alive);
}

function getStartError(room) {
  if (room.phase !== 'lobby') return 'The game has already started.';
  const connected = room.players.filter((player) => player.connected).length;
  if (connected < MIN_PLAYERS) return `You need at least ${MIN_PLAYERS} players.`;
  if (room.mode === 'team' && room.players.length > TEAM_MAX_PLAYERS) {
    return `Team mode is for up to ${TEAM_MAX_PLAYERS} players. Switch to Tournament.`;
  }
  return null;
}

function startRound(room) {
  room.round += 1;
  room.phase = 'waiting';
  room.roundResults = [];
  for (const player of room.players) {
    player.tap = null;
    // don't make everyone wait for a phone that isn't there
    if (player.alive && !player.connected) player.tap = { status: 'miss', ms: null };
  }
}

function goGreen(room) {
  room.phase = 'go';
}

function recordTap(room, player, round, ms) {
  const roundIsRunning = room.phase === 'waiting' || room.phase === 'go';
  if (!roundIsRunning || round !== room.round) return false;
  if (!player.alive || player.tap) return false;
  if (!Number.isFinite(ms)) return false;

  if (room.phase === 'waiting' || ms < FALSE_START_MS) {
    player.tap = { status: 'false-start', ms: null };
  } else if (ms > ROUND_TIMEOUT_MS) {
    player.tap = { status: 'miss', ms: null };
  } else {
    player.tap = { status: 'ok', ms: Math.round(ms) };
  }
  return true;
}

function hasEveryoneTapped(room) {
  return getAlivePlayers(room).every((player) => player.tap);
}

function endRound(room) {
  const alivePlayers = getAlivePlayers(room);
  for (const player of alivePlayers) {
    if (!player.tap) player.tap = { status: 'miss', ms: null };
  }

  if (room.mode === 'team') {
    for (const player of alivePlayers) {
      // capped, otherwise not tapping at all would beat a very slow tap
      player.total +=
        player.tap.status === 'ok' ? Math.min(player.tap.ms, MISS_PENALTY_MS) : MISS_PENALTY_MS;
    }
  } else {
    for (const player of chooseEliminated(alivePlayers)) {
      player.alive = false;
      player.eliminatedInRound = room.round;
    }
  }

  room.roundResults = rankRound(alivePlayers);

  const isOver =
    room.mode === 'team' ? room.round >= TEAM_ROUNDS : getAlivePlayers(room).length === 1;
  room.phase = isOver ? 'finished' : 'results';
}

function chooseEliminated(alivePlayers) {
  const finishers = alivePlayers.filter((player) => player.tap.status === 'ok');

  // everyone missed, so nobody goes out and the round gets replayed
  if (finishers.length === 0) return [];

  const survivorCount = alivePlayers.length - Math.floor(alivePlayers.length / 2);
  const times = finishers.map((player) => player.tap.ms).sort((a, b) => a - b);
  // slowest time that still gets through. only times above it are dropped,
  // so players tied exactly at the cutoff all stay in
  const cutoff = times[Math.min(survivorCount, times.length) - 1];

  return alivePlayers.filter((player) => player.tap.status !== 'ok' || player.tap.ms > cutoff);
}

function rankRound(alivePlayers) {
  const finishers = alivePlayers
    .filter((player) => player.tap.status === 'ok')
    .sort((a, b) => a.tap.ms - b.tap.ms);
  const others = alivePlayers.filter((player) => player.tap.status !== 'ok');

  return [...finishers, ...others].map((player) => ({
    name: player.name,
    status: player.tap.status,
    ms: player.tap.ms,
    place:
      player.tap.status === 'ok'
        ? 1 + finishers.filter((other) => other.tap.ms < player.tap.ms).length
        : null,
    total: player.total,
    eliminated: !player.alive,
  }));
}

function getStandings(room) {
  const compare = room.mode === 'team' ? compareTeam : compareTournament;

  return [...room.players].sort(compare).map((player) => ({
    place: 1 + room.players.filter((other) => compare(other, player) < 0).length,
    name: player.name,
    total: player.total,
    eliminatedInRound: player.eliminatedInRound,
  }));
}

function compareTeam(a, b) {
  return a.total - b.total;
}

function compareTournament(a, b) {
  // the champion has no eliminatedInRound, so count that as lasting forever
  const roundsA = a.eliminatedInRound || Infinity;
  const roundsB = b.eliminatedInRound || Infinity;
  if (roundsA === roundsB) return 0;
  return roundsA > roundsB ? -1 : 1;
}

function resetRoom(room) {
  room.phase = 'lobby';
  room.round = 0;
  room.roundResults = [];
  room.players = room.players.filter((player) => player.connected);
  for (const player of room.players) {
    player.alive = true;
    player.eliminatedInRound = null;
    player.total = 0;
    player.tap = null;
  }
}

// player ids stay out of these views, anyone who knows an id can rejoin as that player
function getHostView(room) {
  const alivePlayers = getAlivePlayers(room);
  return {
    code: room.code,
    mode: room.mode,
    phase: room.phase,
    round: room.round,
    totalRounds: TEAM_ROUNDS,
    players: room.players.map((player) => ({ name: player.name, connected: player.connected })),
    aliveCount: alivePlayers.length,
    tappedCount: alivePlayers.filter((player) => player.tap).length,
    results: room.roundResults,
    standings: room.phase === 'finished' ? getStandings(room) : [],
  };
}

function getPlayerView(room, player) {
  return {
    code: room.code,
    name: player.name,
    alive: player.alive,
    mode: room.mode,
    phase: room.phase,
    round: room.round,
    totalRounds: TEAM_ROUNDS,
    aliveCount: getAlivePlayers(room).length,
    results: room.roundResults,
    standings: room.phase === 'finished' ? getStandings(room) : [],
  };
}

module.exports = {
  MIN_RED_MS,
  MAX_RED_MS,
  ROUND_TIMEOUT_MS,
  createRoom,
  getRoom,
  deleteRoom,
  getIdleRooms,
  setMode,
  addPlayer,
  removePlayer,
  disconnectPlayer,
  getStartError,
  startRound,
  goGreen,
  recordTap,
  hasEveryoneTapped,
  endRound,
  resetRoom,
  getHostView,
  getPlayerView,
};
