// The phone screen: join, wait, tap, see results.
// The server sends the state after every change. The only thing this page works
// out by itself is the reaction time, so network lag can't affect it.

const socket = io();
const STORAGE_KEY = 'reflex-player'; // { code, playerId, name }

let state = null; // latest state from the server

// The tap screen is always in one of these:
//   'off'   not showing, or we already tapped
//   'red'   a tap now is a false start
//   'green' a tap now is measured
let light = 'off';
let round = 0;
let greenAt = 0; // performance.now() when this phone turned green

// ---------- Remembering who we are ----------

// sessionStorage belongs to this tab: after a refresh we rejoin straight away.
// localStorage belongs to the phone: in a new tab we offer a "Rejoin" button.
// (Rejoining automatically there would stop you testing with several tabs.)

function saveMe(me) {
  sessionStorage.setItem(STORAGE_KEY, JSON.stringify(me));
  localStorage.setItem(STORAGE_KEY, JSON.stringify(me));
}

function loadMe(storage) {
  return JSON.parse(storage.getItem(STORAGE_KEY));
}

function forgetMe() {
  // Another tab may have saved a different player, so leave that one alone.
  const mine = loadMe(sessionStorage) || loadMe(localStorage);
  const saved = loadMe(localStorage);
  if (saved && saved.playerId === mine.playerId) localStorage.removeItem(STORAGE_KEY);
  sessionStorage.removeItem(STORAGE_KEY);
}

// ---------- Connecting ----------

// Runs on page load and again after every automatic reconnect.
socket.on('connect', () => {
  byId('banner').hidden = true;
  const me = loadMe(sessionStorage);
  if (me) socket.emit('rejoin', me.code, me.playerId);
});

socket.on('disconnect', (reason) => {
  // The server only disconnects us when this player was opened in another tab.
  const replaced = reason === 'io server disconnect';
  byId('banner').textContent = replaced
    ? 'You are playing in another tab.'
    : 'Connection lost. Reconnecting…';
  byId('banner').hidden = false;
});

socket.on('joined', saveMe);

socket.on('room-closed', () => {
  forgetMe();
  showHome('That game is over. Ask the host for a new code.');
});

socket.on('problem', (message) => {
  byId('problem').textContent = message;
});

// ---------- Home screen ----------

function showHome(problem) {
  setLight('off');
  state = null;
  byId('rejoin').hidden = true;
  byId('problem').textContent = problem;
  showScreen('home');
}

byId('join-form').addEventListener('submit', (event) => {
  event.preventDefault();
  byId('problem').textContent = '';
  socket.emit('join', byId('room').value, byId('name').value);
});

function leave() {
  socket.emit('leave');
  forgetMe();
  showHome('');
}
byId('leave').addEventListener('click', leave);
byId('leave-results').addEventListener('click', leave);

function setUpHome() {
  const codeInLink = (new URLSearchParams(location.search).get('room') || '').toUpperCase();
  byId('room').value = codeInLink.slice(0, 4);
  if (codeInLink) byId('name').focus();

  const saved = loadMe(localStorage);
  if (saved && (!codeInLink || codeInLink === saved.code)) {
    byId('rejoin').textContent = `Rejoin ${saved.code} as ${saved.name}`;
    byId('rejoin').hidden = false;
    byId('rejoin').addEventListener('click', () => {
      socket.emit('rejoin', saved.code, saved.playerId);
    });
  }
}
setUpHome();

// ---------- The round ----------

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
    showMessage('Spectating', `Round ${round} is being played. Watch the big screen!`);
    return;
  }
  setLight('red');
  showTapScreen('Wait…', 'Tap when it turns green');
});

socket.on('go', () => {
  // Skip this if we already false-started, are a spectator, or just rejoined.
  if (light !== 'red') return;

  // The browser calls this right before it draws the next frame, so the clock
  // starts when green reaches the screen and not when the message arrived.
  requestAnimationFrame(() => {
    if (light !== 'red') return;
    setLight('green');
    showTapScreen('TAP!', '');
    greenAt = performance.now();
    if (navigator.vibrate) navigator.vibrate(100);
  });
});

byId('tap').addEventListener('pointerdown', () => {
  const now = performance.now();

  if (light === 'red') {
    setLight('off');
    showTapScreen('Too early!', 'That was still red');
    socket.emit('tap', round, 0); // 0 ms means false start
  } else if (light === 'green') {
    const ms = Math.round(now - greenAt);
    setLight('off');
    showTapScreen(`${ms} ms`, 'Waiting for the others…');
    socket.emit('tap', round, ms);
  }
});

// Stop a long press from opening the browser's menu.
byId('tap').addEventListener('contextmenu', (event) => event.preventDefault());

// ---------- Drawing the state ----------

function showMessage(title, text) {
  byId('message-name').textContent = state.name;
  byId('message-title').textContent = title;
  byId('message-text').textContent = text;
  byId('leave').hidden = state.phase !== 'lobby';
  showScreen('message');
}

socket.on('state', (newState) => {
  state = newState;
  setLight('off');

  if (state.phase === 'lobby') {
    showMessage("You're in!", `Room ${state.code}. Waiting for the host to start.`);
  } else if (state.phase === 'results' || state.phase === 'finished') {
    renderResults();
  } else if (state.alive) {
    // We only get here by reconnecting in the middle of a round.
    showMessage("You're back!", 'You missed this round. The next one starts soon.');
  } else {
    showMessage('Spectating', 'A round is being played. Watch the big screen!');
  }
});

function renderResults() {
  const finished = state.phase === 'finished';
  const [title, text] = finished ? getFinalText() : getRoundText();
  byId('results-round').textContent = finished ? 'Final result' : roundTitle(state);
  byId('results-title').textContent = title;
  byId('results-text').textContent = text;
  byId('leave-results').hidden = !finished;

  const list = byId('results-list');
  if (finished) showStandings(list, state, state.name);
  else showResults(list, state, state.name);
  showScreen('results');
  window.scrollTo(0, 0);
}

// Each of these returns [big title, smaller text].

function getRoundText() {
  const mine = state.results.find((result) => result.name === state.name);
  if (!mine) return ['Spectating', `${state.aliveCount} players still in`];

  let text = tapText(mine);
  if (mine.place) text += `, ${ordinal(mine.place)} of ${state.results.length}`;

  if (state.mode === 'team') return [text, `Your total is ${mine.total} ms`];
  if (mine.eliminated) return [text, 'Eliminated, now spectating'];

  const nobodyOut = state.results.every((result) => !result.eliminated);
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
