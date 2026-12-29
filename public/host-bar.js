// for a host who plays along: the form that creates the room, and the bar above the game.
// the big screen has its own page, host.html. the socket itself is in player.js
byId('host').addEventListener('click', () => {
  showProblem('');
  showScreen('host-setup');
});
byId('back').addEventListener('click', () => showScreen('home'));

function updateHostForm() {
  const playing = byId('playing').checked;
  byId('host-name-field').hidden = !playing;
  byId('host-name').required = playing;
  byId('host-hint').textContent = playing
    ? 'You play on this device and start the rounds from here.'
    : 'This device becomes the big screen, for a laptop or TV.';
}
byId('playing').addEventListener('change', updateHostForm);
updateHostForm(); // some browsers remember the checkbox after a refresh

byId('host-form').addEventListener('submit', (event) => {
  event.preventDefault();
  if (byId('playing').checked) socket.emit('host-and-play', byId('host-name').value);
  else location.href = '/host.html';
});

function renderHostBar(room) {
  const inLobby = room.phase === 'lobby';
  byId('host-bar').hidden = false;
  byId('bar-code').textContent = room.code;
  const count = room.players.length;
  byId('bar-count').textContent = `${count} ${count === 1 ? 'player' : 'players'}`;
  byId('bar-modes').hidden = !inLobby;
  byId('start').hidden = !inLobby;
  byId('next').hidden = room.phase !== 'results';
  byId('again').hidden = room.phase !== 'finished';
  showProblem('');

  for (const button of document.querySelectorAll('[data-mode]')) {
    button.setAttribute('aria-pressed', button.dataset.mode === room.mode);
  }
}

function showInvite(open) {
  byId('invite-panel').hidden = !open;
  byId('invite').setAttribute('aria-expanded', open);
}

byId('invite').addEventListener('click', () => {
  const code = byId('bar-code').textContent;
  byId('qr').src = '/qr/' + code;
  byId('join-link').href = '/?room=' + code;
  byId('join-link').textContent = `${location.host}/?room=${code}`;
  showInvite(byId('invite-panel').hidden);
});

byId('start').addEventListener('click', () => {
  showInvite(false);
  socket.emit('start-game');
});
byId('next').addEventListener('click', () => {
  showInvite(false);
  socket.emit('next-round');
});
byId('again').addEventListener('click', () => socket.emit('play-again'));

byId('close-room').addEventListener('click', () => {
  if (!confirm('Close this room? The game ends for everyone.')) return;
  socket.emit('leave'); // the server answers with room-closed
});

for (const button of document.querySelectorAll('[data-mode]')) {
  button.addEventListener('click', () => socket.emit('set-mode', button.dataset.mode));
}
