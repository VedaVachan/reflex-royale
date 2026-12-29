// Pure game logic: rooms, rounds, scoring and elimination.
// There is no socket code and there are no timers here. server.js decides WHEN
// things happen, this file decides WHAT happens.
//
// A room moves through these phases:
//
//   lobby -> waiting (red) -> go (green) -> results -> waiting -> ... -> finished

const crypto = require('crypto');

const TEAM_ROUNDS = 5;
const TEAM_MAX_PLAYERS = 15;
const MIN_PLAYERS = 2;
const PENALTY_MS = 1000; // team score for a false start or no tap
const ANTICIPATION_MS = 100; // faster than this is a guess, not a reaction
const TAP_WINDOW_MS = 3000; // how long the screen stays green
const ROOM_MAX_IDLE_MS = 30 * 60 * 1000;
const MAX_NAME_LENGTH = 16;
const CODE_LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // no O or I

const rooms = new Map(); // room code -> room

// ---------- Rooms ----------

function createRoom() {
  let code;
  do {
    code = '';
    for (let i = 0; i < 4; i++) {
      code += CODE_LETTERS[crypto.randomInt(CODE_LETTERS.length)];
    }
  } while (rooms.has(code));

  const room = {
    code,
    hostId: crypto.randomUUID(), // secret that lets the host reconnect
    hostSocketId: null,
    mode: 'team', // 'team' or 'tournament'
    phase: 'lobby',
    round: 0,
    players: [],
    results: [], // ranked results of the last round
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

function touchRoom(room) {
  room.lastActivity = Date.now();
}

function getIdleRooms(now = Date.now()) {
  return [...rooms.values()].filter((room) => now - room.lastActivity > ROOM_MAX_IDLE_MS);
}

function setMode(room, mode) {
  if (room.phase !== 'lobby') return;
  if (mode === 'team' || mode === 'tournament') room.mode = mode;
}

// ---------- Players ----------

// Trims the name, limits it to 16 characters, and adds a number if it is taken.
// Returns '' if there is nothing left.
function makeUniqueName(room, rawName) {
  const letters = [...rawName.trim().replace(/\s+/g, ' ')]; // [...] keeps emoji whole
  const baseName = letters.slice(0, MAX_NAME_LENGTH).join('').trim();
  if (!baseName) return '';

  const isTaken = (name) =>
    room.players.some((player) => player.name.toLowerCase() === name.toLowerCase());

  let name = baseName;
  for (let number = 2; isTaken(name); number++) {
    const suffix = ' ' + number;
    name = [...baseName].slice(0, MAX_NAME_LENGTH - suffix.length).join('').trim() + suffix;
  }
  return name;
}

// Returns { player } or { error }.
function addPlayer(room, rawName) {
  if (room.phase !== 'lobby') return { error: 'That game has already started.' };

  const name = makeUniqueName(room, rawName);
  if (!name) return { error: 'Please enter a name.' };

  const player = {
    id: crypto.randomUUID(), // secret that lets the player reconnect
    socketId: null,
    name,
    connected: true,
    alive: true, // false once knocked out of a tournament
    eliminatedInRound: null,
    total: 0, // team mode score, lowest wins
    tap: null, // this round: { status: 'ok' | 'false-start' | 'miss', ms }
  };
  room.players.push(player);
  return { player };
}

// Someone pressed "Leave". Once the game has started we keep their row, so the
// leaderboard stays complete.
function removePlayer(room, player) {
  if (room.phase === 'lobby') {
    room.players = room.players.filter((other) => other !== player);
  } else {
    disconnectPlayer(room, player);
  }
}

// Dropping out in the middle of a round counts as no tap.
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

// ---------- Playing a round ----------

// Returns an error message, or null if the game can start.
function getStartError(room) {
  if (room.phase !== 'lobby') return 'The game has already started.';
  const connected = room.players.filter((player) => player.connected).length;
  if (connected < MIN_PLAYERS) return `You need at least ${MIN_PLAYERS} players.`;
  if (room.mode === 'team' && room.players.length > TEAM_MAX_PLAYERS) {
    return `Team mode is for up to ${TEAM_MAX_PLAYERS} players. Switch to Tournament.`;
  }
  return null;
}

// The screen turns red.
function startRound(room) {
  room.round += 1;
  room.phase = 'waiting';
  room.results = [];
  for (const player of room.players) {
    player.tap = null;
    // Don't make everyone wait for a phone that isn't there.
    if (player.alive && !player.connected) player.tap = { status: 'miss', ms: null };
  }
}

// The screen turns green.
function goGreen(room) {
  room.phase = 'go';
}

// Saves a player's tap. Returns true if it counted.
// The phone sends 0 ms when it was tapped while still red.
function recordTap(room, player, round, ms) {
  const roundIsRunning = room.phase === 'waiting' || room.phase === 'go';
  if (!roundIsRunning || round !== room.round) return false; // too late, old round
  if (!player.alive || player.tap) return false; // out, or already tapped
  if (!Number.isFinite(ms)) return false;

  if (room.phase === 'waiting' || ms < ANTICIPATION_MS) {
    player.tap = { status: 'false-start', ms: null };
  } else if (ms > TAP_WINDOW_MS) {
    player.tap = { status: 'miss', ms: null };
  } else {
    player.tap = { status: 'ok', ms: Math.round(ms) };
  }
  return true;
}

function hasEveryoneTapped(room) {
  return getAlivePlayers(room).every((player) => player.tap);
}

// Scores the round and moves the room to 'results' or 'finished'.
function endRound(room) {
  const active = getAlivePlayers(room);
  for (const player of active) {
    if (!player.tap) player.tap = { status: 'miss', ms: null };
  }

  if (room.mode === 'team') {
    for (const player of active) player.total += getRoundScore(player.tap);
  } else {
    for (const player of chooseEliminated(active)) {
      player.alive = false;
      player.eliminatedInRound = room.round;
    }
  }

  room.results = rankRound(active);

  const isOver =
    room.mode === 'team' ? room.round >= TEAM_ROUNDS : getAlivePlayers(room).length === 1;
  room.phase = isOver ? 'finished' : 'results';
}

// Team mode: a slow tap never costs more than not tapping at all.
function getRoundScore(tap) {
  return tap.status === 'ok' ? Math.min(tap.ms, PENALTY_MS) : PENALTY_MS;
}

// Tournament mode: decides who goes out this round.
function chooseEliminated(active) {
  const finishers = active.filter((player) => player.tap.status === 'ok');

  // Nobody has a valid time, so nobody goes out and the round is replayed.
  if (finishers.length === 0) return [];

  // The slowest time that still gets through. If several players share that
  // exact time they all stay in, because we only drop times ABOVE it.
  const survivorCount = active.length - Math.floor(active.length / 2);
  const times = finishers.map((player) => player.tap.ms).sort((a, b) => a - b);
  const cutoff = times[Math.min(survivorCount, times.length) - 1];

  return active.filter((player) => player.tap.status !== 'ok' || player.tap.ms > cutoff);
}

// Fastest first, then everyone without a valid time. Equal times share a place.
function rankRound(active) {
  const finishers = active
    .filter((player) => player.tap.status === 'ok')
    .sort((a, b) => a.tap.ms - b.tap.ms);
  const others = active.filter((player) => player.tap.status !== 'ok');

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

// ---------- End of the game ----------

// The final leaderboard: [{ place, name, total, eliminatedInRound }]
function getStandings(room) {
  // Compare returns below 0 if a finished ahead of b, and 0 if they tied.
  const compare = room.mode === 'team' ? (a, b) => a.total - b.total : compareTournament;

  return [...room.players].sort(compare).map((player) => ({
    place: 1 + room.players.filter((other) => compare(other, player) < 0).length,
    name: player.name,
    total: player.total,
    eliminatedInRound: player.eliminatedInRound,
  }));
}

// Lasting more rounds is better. The champion was never eliminated.
// Players knocked out in the same round share a place.
function compareTournament(a, b) {
  const roundsA = a.eliminatedInRound || Infinity;
  const roundsB = b.eliminatedInRound || Infinity;
  if (roundsA === roundsB) return 0;
  return roundsA > roundsB ? -1 : 1;
}

// Back to the lobby with the same people. Anyone who has left is dropped.
function resetRoom(room) {
  room.phase = 'lobby';
  room.round = 0;
  room.results = [];
  room.players = room.players.filter((player) => player.connected);
  for (const player of room.players) {
    player.alive = true;
    player.eliminatedInRound = null;
    player.total = 0;
    player.tap = null;
  }
}

// ---------- What each screen is allowed to see ----------
// These never include player ids, because an id is what lets you rejoin.

function getHostView(room) {
  const active = getAlivePlayers(room);
  return {
    code: room.code,
    mode: room.mode,
    phase: room.phase,
    round: room.round,
    totalRounds: TEAM_ROUNDS,
    players: room.players.map((player) => ({ name: player.name, connected: player.connected })),
    aliveCount: active.length,
    tappedCount: active.filter((player) => player.tap).length,
    results: room.results,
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
    results: room.results,
    standings: room.phase === 'finished' ? getStandings(room) : [],
  };
}

module.exports = {
  TAP_WINDOW_MS,
  createRoom,
  getRoom,
  deleteRoom,
  touchRoom,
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
