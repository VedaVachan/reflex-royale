// Tests for the rules in game.js. Run with: npm test
const test = require('node:test');
const assert = require('node:assert');
const game = require('../game');

function makeRoom(mode, playerCount) {
  const room = game.createRoom();
  game.setMode(room, mode);
  for (let i = 1; i <= playerCount; i++) game.addPlayer(room, 'P' + i);
  return room;
}

// Plays one round. times[i] belongs to the i-th player still in the game:
// a number is a reaction time, 0 is a false start, null is no tap.
function playRound(room, times) {
  const active = room.players.filter((player) => player.alive);
  game.startRound(room);
  game.goGreen(room);
  active.forEach((player, i) => {
    if (times[i] !== null) game.recordTap(room, player, room.round, times[i]);
  });
  game.endRound(room);
}

const aliveNames = (room) => room.players.filter((p) => p.alive).map((p) => p.name);

test('room codes are 4 letters without O or I', () => {
  for (let i = 0; i < 200; i++) assert.match(game.createRoom().code, /^[A-HJ-NP-Z]{4}$/);
});

test('names are trimmed, limited to 16 characters and unique', () => {
  const room = game.createRoom();
  assert.equal(game.addPlayer(room, '  Sam ').player.name, 'Sam');
  assert.equal(game.addPlayer(room, 'sam').player.name, 'sam 2');
  assert.equal(game.addPlayer(room, 'Sam').player.name, 'Sam 3');
  assert.equal(game.addPlayer(room, 'A'.repeat(30)).player.name, 'A'.repeat(16));
  assert.equal(game.addPlayer(room, 'A'.repeat(30)).player.name, 'A'.repeat(14) + ' 2');
  assert.ok(game.addPlayer(room, '   ').error);
});

test('nobody can join after the game has started', () => {
  const room = makeRoom('team', 2);
  game.startRound(room);
  assert.ok(game.addPlayer(room, 'Late').error);
});

test('team mode needs 2 to 15 players, tournament has no upper limit', () => {
  assert.ok(game.getStartError(makeRoom('team', 1)));
  assert.equal(game.getStartError(makeRoom('team', 15)), null);
  assert.ok(game.getStartError(makeRoom('team', 16)));
  assert.equal(game.getStartError(makeRoom('tournament', 100)), null);
});

test('team mode: 5 rounds, lowest total wins, penalties are 1000 ms', () => {
  const room = makeRoom('team', 4);
  for (let round = 1; round <= 5; round++) {
    playRound(room, [200, 300, 0, null]);
    assert.equal(room.phase, round < 5 ? 'results' : 'finished');
  }
  const standings = game.getHostView(room).standings;
  assert.deepEqual(standings.map((row) => row.total), [1000, 1500, 5000, 5000]);
  assert.deepEqual(standings.map((row) => row.place), [1, 2, 3, 3]);
});

test('team mode: a very slow tap never costs more than no tap', () => {
  const room = makeRoom('team', 2);
  playRound(room, [2500, 200]);
  assert.equal(room.players[0].total, 1000);
});

test('tapping on red or under 100 ms is a false start', () => {
  const room = makeRoom('team', 3);
  const [early, guess, fine] = room.players;
  game.startRound(room);
  game.recordTap(room, early, 1, 250); // still red, whatever time it claims
  game.goGreen(room);
  game.recordTap(room, guess, 1, 99);
  game.recordTap(room, fine, 1, 100);
  assert.deepEqual(
    [early, guess, fine].map((p) => p.tap.status),
    ['false-start', 'false-start', 'ok']
  );
});

test('only the first tap counts, and taps from an old round are ignored', () => {
  const room = makeRoom('team', 2);
  const player = room.players[0];
  game.startRound(room);
  game.goGreen(room);
  assert.equal(game.recordTap(room, player, 0, 200), false);
  assert.equal(game.recordTap(room, player, 1, 300), true);
  assert.equal(game.recordTap(room, player, 1, 150), false);
  assert.equal(player.tap.ms, 300);
});

test('tournament: the slower half goes out, rounded down', () => {
  const room = makeRoom('tournament', 5);
  playRound(room, [500, 200, 400, 300, 250]);
  assert.deepEqual(aliveNames(room), ['P2', 'P4', 'P5']);
});

test('tournament: false starts and misses go out before slow players', () => {
  const room = makeRoom('tournament', 6);
  playRound(room, [0, null, 200, 300, 400, 500]); // 3 go out: both misses + the slowest
  assert.deepEqual(aliveNames(room), ['P3', 'P4', 'P5']);
});

test('tournament: every miss goes out, even if that is more than half', () => {
  const room = makeRoom('tournament', 4);
  playRound(room, [0, null, 0, 900]);
  assert.deepEqual(aliveNames(room), ['P4']);
  assert.equal(room.phase, 'finished');
});

test('tournament: everyone tied at the cutoff stays in', () => {
  const room = makeRoom('tournament', 4);
  playRound(room, [200, 300, 300, 400]);
  assert.deepEqual(aliveNames(room), ['P1', 'P2', 'P3']);
});

test('tournament: a final that ends in a tie is replayed', () => {
  const room = makeRoom('tournament', 2);
  playRound(room, [250, 250]);
  assert.equal(room.phase, 'results');
  assert.equal(aliveNames(room).length, 2);
  playRound(room, [250, 251]);
  assert.equal(game.getHostView(room).standings[0].name, 'P1');
});

test('tournament: if everyone false-starts or misses, nobody goes out', () => {
  const room = makeRoom('tournament', 4);
  playRound(room, [0, 0, null, 0]);
  assert.equal(room.phase, 'results');
  assert.equal(aliveNames(room).length, 4);
});

test('tournament: any size ends with exactly one champion', () => {
  for (let size = 2; size <= 100; size++) {
    const room = makeRoom('tournament', size);
    while (room.phase !== 'finished') {
      assert.ok(room.round < 500, 'the tournament never ended');
      const count = aliveNames(room).length;
      // Few distinct times, so there are plenty of ties and false starts.
      playRound(room, Array.from({ length: count }, () => Math.floor(Math.random() * 30) * 10 + 80));
    }
    assert.equal(aliveNames(room).length, 1);
    const winners = game.getHostView(room).standings.filter((row) => row.place === 1);
    assert.equal(winners.length, 1);
  }
});

test('disconnecting mid-round counts as no tap and does not hold up the round', () => {
  const room = makeRoom('team', 2);
  const [stays, leaves] = room.players;
  game.startRound(room);
  game.goGreen(room);
  game.recordTap(room, stays, 1, 200);
  assert.equal(game.hasEveryoneTapped(room), false);
  game.disconnectPlayer(room, leaves);
  assert.equal(game.hasEveryoneTapped(room), true);
  game.endRound(room);
  assert.equal(leaves.total, 1000);
});

test('rooms are idle after 30 minutes', () => {
  const room = game.createRoom();
  assert.ok(!game.getIdleRooms(room.lastActivity + 29 * 60 * 1000).includes(room));
  assert.ok(game.getIdleRooms(room.lastActivity + 31 * 60 * 1000).includes(room));
});

test('views never leak the secret player or host ids', () => {
  const room = makeRoom('team', 2);
  playRound(room, [200, 300]);
  const seen =
    JSON.stringify(game.getHostView(room)) + JSON.stringify(game.getPlayerView(room, room.players[0]));
  assert.ok(!seen.includes(room.hostId));
  for (const player of room.players) assert.ok(!seen.includes(player.id));
});
