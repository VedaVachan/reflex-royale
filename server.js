const http = require('http');
const os = require('os');
const path = require('path');
const express = require('express');
const QRCode = require('qrcode');
const { Server } = require('socket.io');
const game = require('./game');

const PORT = process.env.PORT || 3000;

const app = express();
const server = http.createServer(app);
const io = new Server(server);

// render puts a proxy in front, without this the QR link says http instead of https
app.set('trust proxy', true);

app.use(express.static(path.join(__dirname, 'public')));

app.get('/qr/:code', async (req, res) => {
  if (!game.getRoom(req.params.code)) return res.sendStatus(404);
  const joinUrl = `${req.protocol}://${req.get('host')}/?room=${req.params.code}`;
  const svg = await QRCode.toString(joinUrl, { type: 'svg', margin: 2 });
  res.type('svg').send(svg);
});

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

const timers = new Map(); // room code -> timeout

function setRoomTimer(room, callback, ms) {
  clearTimeout(timers.get(room.code));
  timers.set(room.code, setTimeout(callback, ms));
}

function clearRoomTimer(room) {
  clearTimeout(timers.get(room.code));
  timers.delete(room.code);
}

function startRound(room) {
  game.startRound(room);
  io.to(room.code).emit('ready', room.round);
  sendHostState(room);

  const delay = game.MIN_RED_MS + Math.random() * (game.MAX_RED_MS - game.MIN_RED_MS);
  setRoomTimer(room, () => goGreen(room), delay);
  finishRoundIfDone(room); // in case every player left is offline
}

function goGreen(room) {
  game.goGreen(room);
  io.to(room.code).emit('go');
  sendHostState(room);
  setRoomTimer(room, () => finishRound(room), game.ROUND_TIMEOUT_MS);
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
  io.to(room.code).emit('room-closed');
  if (room.hostSocketId) io.to(room.hostSocketId).emit('room-closed');
  io.socketsLeave(room.code);
}

// clients can send anything, and calling .trim() on an object would crash the server
function toText(value) {
  return typeof value === 'string' ? value : '';
}

function findHostedRoom(socket) {
  const room = game.getRoom(socket.data.code);
  if (!room || room.hostSocketId !== socket.id) return null;
  room.lastActivity = Date.now();
  return room;
}

function findPlayer(socket) {
  const room = game.getRoom(socket.data.code);
  const player = room && room.players.find((p) => p.socketId === socket.id);
  if (!player) return {};
  room.lastActivity = Date.now();
  return { room, player };
}

function connectHost(socket, room) {
  const oldSocketId = room.hostSocketId;
  room.hostSocketId = socket.id;
  socket.data.code = room.code;
  if (oldSocketId) io.in(oldSocketId).disconnectSockets(); // same person in an older tab
  sendHostState(room);
}

function connectPlayer(socket, room, player) {
  const oldSocketId = player.socketId;
  player.socketId = socket.id;
  player.connected = true;
  socket.data.code = room.code;
  socket.join(room.code);
  if (oldSocketId) io.in(oldSocketId).disconnectSockets(); // same person in an older tab

  socket.emit('joined', { code: room.code, playerId: player.id, name: player.name });
  sendPlayerState(room, player);
  sendHostState(room);
}

io.on('connection', (socket) => {
  socket.on('create-room', () => {
    const oldRoom = findHostedRoom(socket);
    if (oldRoom) {
      // the host page creates a room when it hears room-closed, so telling it here would loop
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

  socket.on('join', (code, name) => {
    if (findPlayer(socket).player) return; // double tap on join
    const room = game.getRoom(toText(code).trim().toUpperCase());
    if (!room) return socket.emit('problem', 'No room with that code.');

    const { player, error } = game.addPlayer(room, toText(name));
    if (error) return socket.emit('problem', error);
    room.lastActivity = Date.now();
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
    sendHostState(room);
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

  socket.on('disconnect', () => {
    const room = game.getRoom(socket.data.code);
    if (!room) return;
    // after a reconnect the room already has the new socket id, so an old
    // socket closing late doesn't match anything here
    if (room.hostSocketId === socket.id) room.hostSocketId = null;

    const player = room.players.find((p) => p.socketId === socket.id);
    if (!player) return;
    game.disconnectPlayer(room, player);
    sendHostState(room);
    finishRoundIfDone(room);
  });
});

setInterval(() => {
  for (const room of game.getIdleRooms()) closeRoom(room);
}, 60 * 1000);

server.listen(PORT, () => {
  console.log(`listening on ${PORT}`);
  if (process.env.NODE_ENV === 'production') return;

  // phones can't open localhost, so print the wifi address too
  for (const address of Object.values(os.networkInterfaces()).flat()) {
    if (address.family === 'IPv4' && !address.internal) {
      console.log(`on wifi: http://${address.address}:${PORT}`);
    }
  }
});
