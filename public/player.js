const socket = io();
const STORAGE_KEY = 'reflex-player';

let state = null;

let light = 'off'; // 'red', 'green', or 'off' once we've tapped
let round = 0;
let greenAt = 0;

// sessionStorage is per tab, so a refresh rejoins straight away. localStorage is shared,
// so a new tab only offers a rejoin button (otherwise you can't test with several tabs)
function loadMe(storage) {
  return JSON.parse(storage.getItem(STORAGE_KEY));
}

function forgetMe() {
  // another tab might have saved a different player, don't wipe that one
  const mine = loadMe(sessionStorage) || loadMe(localStorage);
  const saved = loadMe(localStorage);
  if (saved && saved.playerId === mine.playerId) localStorage.removeItem(STORAGE_KEY);
  sessionStorage.removeItem(STORAGE_KEY);
}

// also runs after every reconnect, not just on page load
socket.on('connect', () => {
  byId('banner').hidden = true;
  const me = loadMe(sessionStorage);
  if (me) socket.emit('rejoin', me.code, me.playerId);
});

socket.on('disconnect', (reason) => {
  // the server only kicks us when the same player gets opened in another tab
  const replaced = reason === 'io server disconnect';
  byId('banner').textContent = replaced
    ? 'You are playing in another tab.'
    : 'Connection lost. Reconnecting…';
  byId('banner').hidden = false;
});

socket.on('joined', (me) => {
  sessionStorage.setItem(STORAGE_KEY, JSON.stringify(me));
  localStorage.setItem(STORAGE_KEY, JSON.stringify(me));
});

socket.on('room-closed', () => {
  const wasHost = state && state.isHost;
  forgetMe();
  showHome(wasHost ? '' : 'That game is over. Ask the host for a new code.');
});

// the join form, the host form and the host bar each have a line for problems
function showProblem(message) {
  for (const line of document.querySelectorAll('.problem')) line.textContent = message;
}
socket.on('problem', showProblem);

// only sent to a host who plays along
socket.on('host-state', renderHostBar);

function showHome(problem) {
  setLight('off');
  state = null;
  byId('host-bar').hidden = true;
  showInvite(false);
  byId('rejoin').hidden = true;
  showProblem(problem);
  showScreen('home');
}

byId('join-form').addEventListener('submit', (event) => {
  event.preventDefault();
  showProblem('');
  socket.emit('join', byId('room').value, byId('name').value);
});

function leave() {
  socket.emit('leave');
  forgetMe();
  showHome('');
}
byId('leave').addEventListener('click', leave);
byId('leave-results').addEventListener('click', leave);

const codeInLink = (new URLSearchParams(location.search).get('room') || '').toUpperCase();
byId('room').value = codeInLink.slice(0, 4);
if (codeInLink) byId('name').focus();

const savedMe = loadMe(localStorage);
if (savedMe && (!codeInLink || codeInLink === savedMe.code)) {
  byId('rejoin').textContent = `Rejoin ${savedMe.code} as ${savedMe.name}`;
  byId('rejoin').hidden = false;
  byId('rejoin').addEventListener('click', () => {
    socket.emit('rejoin', savedMe.code, savedMe.playerId);
  });
}

function setLight(newLight) {
  light = newLight;
  document.body.classList.toggle('red', light === 'red');
  document.body.classList.toggle('green', light === 'green');
}

function showTapScreen(word, text) {
  byId('tap-word').textContent = word;
  byId('tap-text').textContent = text;
  showScreen('tap');
}

socket.on('ready', (newRound) => {
  if (!state) return;
  round = newRound;
  if (!state.alive) {
    showMessage('Spectating', `Round ${round} is being played. The results will show up here.`);
    return;
  }
  setLight('red');
  showTapScreen('Wait…', 'Tap when it turns green');
});

socket.on('go', () => {
  // already false-started, spectating, or just rejoined
  if (light !== 'red') return;

  // the phone times itself from when green shows up on its own screen,
  // so a slow connection doesn't make anyone's time worse
  requestAnimationFrame(() => {
    if (light !== 'red') return;
    setLight('green');
    showTapScreen('TAP!', '');
    greenAt = performance.now();
    if (navigator.vibrate) navigator.vibrate(100);
  });
});

function onTap() {
  const now = performance.now();

  if (light === 'red') {
    setLight('off');
    showTapScreen('Too early!', 'That was still red');
    socket.emit('tap', round, 0); // 0 counts as a false start
  } else if (light === 'green') {
    const ms = Math.round(now - greenAt);
    setLight('off');
    showTapScreen(`${ms} ms`, 'Waiting for the others…');
    socket.emit('tap', round, ms);
  }
}
byId('tap').addEventListener('pointerdown', onTap);

// a long press would open the browser menu
byId('tap').addEventListener('contextmenu', (event) => event.preventDefault());

function showMessage(title, text) {
  byId('message-name').textContent = state.name;
  byId('message-title').textContent = title;
  byId('message-text').textContent = text;
  // the host has a close button in the host bar instead
  byId('leave').hidden = state.isHost || state.phase !== 'lobby';
  showScreen('message');
}

socket.on('state', (newState) => {
  state = newState;
  setLight('off');

  if (state.phase === 'lobby') {
    const text = state.isHost
      ? 'Press Start when everyone has joined.'
      : `Room ${state.code}. Waiting for the host to start.`;
    showMessage("You're in!", text);
  } else if (state.phase === 'results' || state.phase === 'finished') {
    renderResults();
  } else if (state.alive) {
    // only happens when reconnecting in the middle of a round
    showMessage("You're back!", 'You missed this round. The next one starts soon.');
  } else {
    showMessage('Spectating', 'A round is being played. The results will show up here.');
  }
});

function renderResults() {
  const finished = state.phase === 'finished';
  const [title, text] = finished ? getFinalText() : getRoundText();
  byId('results-round').textContent = finished ? 'Final result' : roundTitle(state);
  byId('results-title').textContent = title;
  byId('results-text').textContent = text;
  byId('leave-results').hidden = state.isHost || !finished;

  const list = byId('results-list');
  if (finished) showStandings(list, state, state.name);
  else showResults(list, state, state.name);
  showScreen('results');
  window.scrollTo(0, 0);
}

function getRoundText() {
  const mine = state.results.find((roundResult) => roundResult.name === state.name);
  if (!mine) return ['Spectating', `${state.aliveCount} players still in`];

  let text = tapText(mine);
  if (mine.place) text += `, ${ordinal(mine.place)} of ${state.results.length}`;

  if (state.mode === 'team') return [text, `Your total is ${mine.total} ms`];
  if (mine.eliminated) return [text, 'Eliminated, now spectating'];

  const nobodyOut = state.results.every((roundResult) => !roundResult.eliminated);
  if (nobodyOut) return [text, 'Nobody is out. This round is played again!'];
  return [text, `You're through! ${state.aliveCount} players left`];
}

function getFinalText() {
  const mine = state.standings.find((row) => row.name === state.name);
  const winners = winnerNames(state);
  if (mine.place === 1) {
    return [state.mode === 'team' ? 'You win!' : 'You are the champion!', `Well played, ${state.name}`];
  }
  return [
    `You came ${ordinal(mine.place)} of ${state.standings.length}`,
    state.mode === 'team' ? `Winner: ${winners}` : `Champion: ${winners}`,
  ];
}
