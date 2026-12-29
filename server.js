// Web server and Socket.IO events.
// This file handles connections and timing. The rules of the game are in game.js.

const http = require('http');
const os = require('os');
const path = require('path');
const express = require('express');
const QRCode = require('qrcode');
const { Server } = require('socket.io');
const game = require('./game');

const PORT = process.env.PORT || 3000;
const MIN_RED_MS = 1500;
const MAX_RED_MS = 5000;

const app = express();
const server = http.createServer(app);
const io = new Server(server);

// ---------- Web pages ----------

// Render sits in front of us as a proxy. This makes req.protocol say "https".
app.set('trust proxy', true);

app.use(express.static(path.join(__dirname, 'public')));

// The QR code image for a room's join link.
app.get('/qr/:code', async (req, res) => {
  if (!game.getRoom(req.params.code)) return res.sendStatus(404);
  const joinUrl = `${req.protocol}://${req.get('host')}/?room=${req.params.code}`;
  const svg = await QRCode.toString(joinUrl, { type: 'svg', margin: 2 });
  res.type('svg').send(svg);
});

// ---------- Sending state to screens ----------

function sendHostState(room) {
  if (room.hostSocketId) io.to(room.hostSocketId).emit('state', game.getHostView(room));
}

function sendPlayerState(room, player) {
  if (player.connected) io.to(player.socketId).emit('state', game.getPlayerView(room, player));
}

function sendStateToAll(room) {
  sendHostState(room);
  for (const player of room.players) sendPlayerState(room, player);
}

// ---------- Running a round ----------

const timers = new Map(); // room code -> the one timer that room is waiting for

function setRoomTimer(room, callback, ms) {
  clearTimeout(timers.get(room.code));
  timers.set(room.code, setTimeout(callback, ms));
}

function clearRoomTimer(room) {
  clearTimeout(timers.get(room.code));
  timers.delete(room.code);
}

// Red screen, then green after a random delay.
function startRound(room) {
  game.startRound(room);
  io.to(room.code).emit('ready', room.round);
  sendHostState(room);

  const delay = MIN_RED_MS + Math.random() * (MAX_RED_MS - MIN_RED_MS);
  setRoomTimer(room, () => goGreen(room), delay);
  finishRoundIfDone(room); // only true here if every remaining player is offline
}

function goGreen(room) {
  game.goGreen(room);
  io.to(room.code).emit('go');
  sendHostState(room);
  setRoomTimer(room, () => finishRound(room), game.TAP_WINDOW_MS);
}

function finishRound(room) {
  clearRoomTimer(room);
  game.endRound(room);
  sendStateToAll(room);
}

function finishRoundIfDone(room) {
  const roundIsRunning = room.phase === 'waiting' || room.phase === 'go';
  if (roundIsRunning && game.hasEveryoneTapped(room)) finishRound(room);
}

function closeRoom(room) {
  clearRoomTimer(room);
  game.deleteRoom(room);
  io.to(room.code).emit('room-closed'); // players
  if (room.hostSocketId) io.to(room.hostSocketId).emit('room-closed');
  io.socketsLeave(room.code);
}

// ---------- Socket events ----------

// Anyone can send us anything, so only accept real strings.
function toText(value) {
  return typeof value === 'string' ? value : '';
}

// The room this socket is hosting, if any.
function findHostedRoom(socket) {
  const room = game.getRoom(socket.data.code);
  if (!room || room.hostSocketId !== socket.id) return null;
  game.touchRoom(room);
  return room;
}

// The room and player this socket is playing as, if any.
function findPlayer(socket) {
  const room = game.getRoom(socket.data.code);
  const player = room && room.players.find((p) => p.socketId === socket.id);
  if (!player) return {};
  game.touchRoom(room);
  return { room, player };
}

function connectHost(socket, room) {
  const oldSocketId = room.hostSocketId;
  room.hostSocketId = socket.id;
  socket.data.code = room.code;
  if (oldSocketId) io.in(oldSocketId).disconnectSockets(); // an older tab
  sendHostState(room);
}

function connectPlayer(socket, room, player) {
  const oldSocketId = player.socketId;
  player.socketId = socket.id;
  player.connected = true;
  socket.data.code = room.code;
  socket.join(room.code); // so io.to(room.code) reaches every player
  if (oldSocketId) io.in(oldSocketId).disconnectSockets(); // an older tab

  socket.emit('joined', { code: room.code, playerId: player.id, name: player.name });
  sendPlayerState(room, player);
  sendHostState(room);
}

io.on('connection', (socket) => {
  // ----- Host -----

  socket.on('create-room', () => {
    const oldRoom = findHostedRoom(socket);
    if (oldRoom) {
      // The host page answers "room-closed" by creating a room, so don't tell it.
      oldRoom.hostSocketId = null;
      closeRoom(oldRoom);
    }
    const room = game.createRoom();
    socket.emit('room-created', { code: room.code, hostId: room.hostId });
    connectHost(socket, room);
  });

  socket.on('rejoin-host', (code, hostId) => {
    const room = game.getRoom(code);
    if (!room || room.hostId !== hostId) return socket.emit('room-closed');
    connectHost(socket, room);
  });

  socket.on('set-mode', (mode) => {
    const room = findHostedRoom(socket);
    if (!room) return;
    game.setMode(room, mode);
    sendHostState(room);
  });

  socket.on('start-game', () => {
    const room = findHostedRoom(socket);
    if (!room) return;
    const error = game.getStartError(room);
    if (error) return socket.emit('problem', error);
    startRound(room);
  });

  socket.on('next-round', () => {
    const room = findHostedRoom(socket);
    if (room && room.phase === 'results') startRound(room);
  });

  socket.on('play-again', () => {
    const room = findHostedRoom(socket);
    if (!room || room.phase !== 'finished') return;
    game.resetRoom(room);
    sendStateToAll(room);
  });

  // ----- Player -----

  socket.on('join', (code, name) => {
    if (findPlayer(socket).player) return; // double tap on the Join button
    const room = game.getRoom(toText(code).trim().toUpperCase());
    if (!room) return socket.emit('problem', 'No room with that code.');

    const { player, error } = game.addPlayer(room, toText(name));
    if (error) return socket.emit('problem', error);
    game.touchRoom(room);
    connectPlayer(socket, room, player);
  });

  socket.on('rejoin', (code, playerId) => {
    const room = game.getRoom(code);
    const player = room && room.players.find((p) => p.id === playerId);
    if (!player) return socket.emit('room-closed');
    connectPlayer(socket, room, player);
  });

  socket.on('tap', (round, ms) => {
    const { room, player } = findPlayer(socket);
    if (!player || !game.recordTap(room, player, round, ms)) return;
    sendHostState(room); // updates "12 of 30 tapped"
    finishRoundIfDone(room);
  });

  socket.on('leave', () => {
    const { room, player } = findPlayer(socket);
    if (!player) return;
    game.removePlayer(room, player);
    player.socketId = null;
    socket.leave(room.code);
    sendHostState(room);
    finishRoundIfDone(room);
  });

  // ----- Both -----

  socket.on('disconnect', () => {
    // After a reconnect the room points at the NEW socket, so when the old one
    // finally closes, neither of these finds anything and nothing happens.
    const room = game.getRoom(socket.data.code);
    if (!room) return;
    if (room.hostSocketId === socket.id) room.hostSocketId = null;

    const player = room.players.find((p) => p.socketId === socket.id);
    if (!player) return;
    game.disconnectPlayer(room, player);
    sendHostState(room);
    finishRoundIfDone(room);
  });
});

// ---------- Clean up and start ----------

setInterval(() => {
  for (const room of game.getIdleRooms()) closeRoom(room);
}, 60 * 1000);

server.listen(PORT, () => {
  console.log(`Reflex Royale is running on http://localhost:${PORT}`);
  if (process.env.NODE_ENV === 'production') return;

  // Phones can't open "localhost", so print this computer's Wi-Fi address too.
  for (const address of Object.values(os.networkInterfaces()).flat()) {
    if (address.family === 'IPv4' && !address.internal) {
      console.log(`Phones on the same Wi-Fi:  http://${address.address}:${PORT}`);
    }
  }
});
