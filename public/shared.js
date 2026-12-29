// Small helpers used by both the host page and the player page.

function byId(id) {
  return document.getElementById(id);
}

// Shows one <section class="screen"> and hides the others.
function showScreen(id) {
  for (const screen of document.querySelectorAll('.screen')) {
    screen.hidden = screen.id !== id;
  }
}

// 1 -> "1st", 12 -> "12th", 23 -> "23rd"
function ordinal(number) {
  const lastTwo = number % 100;
  if (lastTwo >= 11 && lastTwo <= 13) return number + 'th';
  return number + ({ 1: 'st', 2: 'nd', 3: 'rd' }[number % 10] || 'th');
}

function tapText(result) {
  if (result.status === 'ok') return result.ms + ' ms';
  return result.status === 'false-start' ? 'Too early' : 'No tap';
}

// Adds one row to a results list. textContent (not innerHTML) keeps names safe.
function addRow(list, { place, name, value, note, highlight, faded }) {
  const row = document.createElement('li');
  if (highlight) row.classList.add('me');
  if (faded) row.classList.add('out');

  const cells = { place, name, value, note };
  for (const [className, text] of Object.entries(cells)) {
    const cell = document.createElement('span');
    cell.className = className;
    cell.textContent = text;
    row.append(cell);
  }
  list.append(row);
}

// Ranked results of one round.
function showResults(list, state, myName) {
  list.replaceChildren();
  for (const result of state.results) {
    let note = `total ${result.total}`;
    if (state.mode === 'tournament') note = result.eliminated ? 'OUT' : 'through';
    addRow(list, {
      place: result.place || '–',
      name: result.name,
      value: tapText(result),
      note,
      highlight: result.name === myName,
      faded: result.eliminated,
    });
  }
}

// Final leaderboard.
function showStandings(list, state, myName) {
  list.replaceChildren();
  for (const row of state.standings) {
    let value = `${row.total} ms`;
    if (state.mode === 'tournament') {
      value = row.eliminatedInRound ? `out in round ${row.eliminatedInRound}` : 'Champion';
    }
    addRow(list, {
      place: row.place,
      name: row.name,
      value,
      note: '',
      highlight: row.name === myName,
    });
  }
}

function roundTitle(state) {
  return state.mode === 'team'
    ? `Round ${state.round} of ${state.totalRounds}`
    : `Round ${state.round}`;
}

// "Asha" or, if several people share first place, "Asha & Ben"
function winnerNames(state) {
  return state.standings
    .filter((row) => row.place === 1)
    .map((row) => row.name)
    .join(' & ');
}
