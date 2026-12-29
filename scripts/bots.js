// Fake players for testing and demos.
//
//   npm run bots -- ABCD 30                              (local server)
//   npm run bots -- ABCD 30 https://my-game.onrender.com (live server)

const { io } = require('socket.io-client');

const FALSE_START_CHANCE = 0.05;

const roomCode = process.argv[2];
const botCount = Number(process.argv[3] || 10);
const url = process.argv[4] || 'http://localhost:3000';

if (!roomCode || !Number.isInteger(botCount) || botCount < 1) {
  console.log('Usage: npm run bots -- ROOMCODE COUNT [URL]');
  process.exit(1);
}

function startBot(number) {
  // forceNew gives every bot its own connection, like a separate phone.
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
      console.log(`Game over. Winner: ${state.standings[0].name}`);
    }
  });

  socket.on('ready', (newRound) => {
    round = newRound;
    willFalseStart = Math.random() < FALSE_START_CHANCE;
    if (state.alive && willFalseStart) setTimeout(() => socket.emit('tap', round, 0), 500);
  });

  socket.on('go', () => {
    if (!state.alive || willFalseStart) return;
    const ms = 180 + Math.random() * 270; // 180–450 ms
    setTimeout(() => socket.emit('tap', round, ms), ms);
  });
}

function stop(message) {
  console.log(message);
  process.exit(1);
}

for (let number = 1; number <= botCount; number++) startBot(number);
console.log(`${botCount} bots are joining room ${roomCode} on ${url}. Press Ctrl+C to stop.`);
