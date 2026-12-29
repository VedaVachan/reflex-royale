const socket = io();
const STORAGE_KEY = 'reflex-host';

// also runs after every reconnect, not just on page load
socket.on('connect', () => {
  byId('banner').hidden = true;
  const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
  if (saved) socket.emit('rejoin-host', saved.code, saved.hostId);
  else socket.emit('create-room');
});

socket.on('disconnect', (reason) => {
  // the server only kicks us when the same room gets opened in another tab
  const replaced = reason === 'io server disconnect';
  byId('banner').textContent = replaced
    ? 'This room is open in another tab.'
    : 'Connection lost. Reconnecting…';
  byId('banner').hidden = false;
});

socket.on('room-created', (room) => {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(room));
});

socket.on('room-closed', () => {
  localStorage.removeItem(STORAGE_KEY);
  socket.emit('create-room');
});

socket.on('state', render);

socket.on('problem', (message) => {
  byId('problem').textContent = message;
});

byId('start').addEventListener('click', () => socket.emit('start-game'));
byId('next').addEventListener('click', () => socket.emit('next-round'));
byId('again').addEventListener('click', () => socket.emit('play-again'));

byId('new-room').addEventListener('click', () => {
  if (confirm('Close this room and open a new one? Everyone will have to join again.')) {
    socket.emit('create-room');
  }
});

for (const button of document.querySelectorAll('[data-mode]')) {
  button.addEventListener('click', () => socket.emit('set-mode', button.dataset.mode));
}

function render(state) {
  document.body.classList.toggle('red', state.phase === 'waiting');
  document.body.classList.toggle('green', state.phase === 'go');

  if (state.phase === 'lobby') renderLobby(state);
  else if (state.phase === 'waiting' || state.phase === 'go') renderRound(state);
  else renderResults(state);
}

function renderLobby(state) {
  showScreen('lobby');
  byId('code').textContent = state.code;
  byId('join-address').textContent = location.host;
  byId('qr').src = '/qr/' + state.code;
  byId('problem').textContent = '';

  for (const button of document.querySelectorAll('[data-mode]')) {
    button.setAttribute('aria-pressed', button.dataset.mode === state.mode);
  }

  const count = state.players.length;
  byId('player-count').textContent =
    count === 0 ? 'Waiting for players…' : `${count} ${count === 1 ? 'player' : 'players'}`;

  byId('players').replaceChildren(
    ...state.players.map((player) => {
      const nameTag = document.createElement('li');
      nameTag.textContent = player.connected ? player.name : `${player.name} (offline)`;
      nameTag.classList.toggle('offline', !player.connected);
      return nameTag;
    })
  );
}

function renderRound(state) {
  showScreen('round');
  byId('round-title').textContent = roundTitle(state);
  byId('round-word').textContent = state.phase === 'go' ? 'TAP!' : 'Wait…';
  byId('round-progress').textContent = `${state.tappedCount} of ${state.aliveCount} done`;
}

function renderResults(state) {
  showScreen('results');
  const finished = state.phase === 'finished';
  byId('next').hidden = finished;
  byId('again').hidden = !finished;
  byId('last-round').hidden = !finished;
  byId('results-round').textContent = finished ? 'Final result' : roundTitle(state);
  byId('results-title').textContent = getResultsTitle(state);

  if (finished) {
    showStandings(byId('results-list'), state);
    showResults(byId('last-round-list'), state);
  } else {
    showResults(byId('results-list'), state);
  }
}

function getResultsTitle(state) {
  if (state.phase === 'finished') {
    const winners = winnerNames(state);
    if (state.mode === 'tournament') return `${winners} is the champion!`;
    return winners.includes(' & ') ? `${winners} share the win!` : `${winners} wins!`;
  }

  const fastest = state.results[0];
  if (state.mode === 'team') {
    return fastest.status === 'ok' ? `${fastest.name} was fastest` : 'Nobody got a time';
  }
  const outCount = state.results.filter((roundResult) => roundResult.eliminated).length;
  if (outCount === 0) return 'Nobody is out. Play it again!';
  return `${outCount} out, ${state.aliveCount} still in`;
}
