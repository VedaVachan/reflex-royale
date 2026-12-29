// usage: npm run bots -- ROOMCODE COUNT [URL]
const { io } = require('socket.io-client');

const FALSE_START_CHANCE = 0.05;
const MIN_TAP_MS = 180;
const MAX_TAP_MS = 450;

const roomCode = process.argv[2];
const botCount = Number(process.argv[3] || 10);
const url = process.argv[4] || 'http://localhost:3000';

if (!roomCode || !Number.isInteger(botCount) || botCount < 1) {
  console.log('usage: npm run bots -- ROOMCODE COUNT [URL]');
  process.exit(1);
}

function startBot(number) {
  // forceNew so each bot gets its own connection, like a separate phone
  const socket = io(url, { forceNew: true });
  let state = null;
  let round = 0;
  let willFalseStart = false;

  socket.on('connect', () => socket.emit('join', roomCode, 'Bot ' + number));
  socket.on('problem', stop);
  socket.on('room-closed', () => stop('The room was closed.'));

  socket.on('state', (newState) => {
    state = newState;
    if (number === 1 && state.phase === 'finished') {
      console.log(`winner: ${state.standings[0].name}`);
    }
  });

  socket.on('ready', (newRound) => {
    round = newRound;
    willFalseStart = Math.random() < FALSE_START_CHANCE;
    if (state.alive && willFalseStart) setTimeout(() => socket.emit('tap', round, 0), 500);
  });

  socket.on('go', () => {
    if (!state.alive || willFalseStart) return;
    const ms = MIN_TAP_MS + Math.random() * (MAX_TAP_MS - MIN_TAP_MS);
    setTimeout(() => socket.emit('tap', round, ms), ms);
  });
}

function stop(message) {
  console.log(message);
  process.exit(1);
}

for (let number = 1; number <= botCount; number++) startBot(number);
console.log(`${botCount} bots joining ${roomCode} on ${url}`);
