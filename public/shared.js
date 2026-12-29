function byId(id) {
  return document.getElementById(id);
}

function showScreen(id) {
  for (const screen of document.querySelectorAll('.screen')) {
    screen.hidden = screen.id !== id;
  }
}

function ordinal(number) {
  const lastTwo = number % 100;
  if (lastTwo >= 11 && lastTwo <= 13) return number + 'th';
  return number + ({ 1: 'st', 2: 'nd', 3: 'rd' }[number % 10] || 'th');
}

function tapText(roundResult) {
  if (roundResult.status === 'ok') return roundResult.ms + ' ms';
  return roundResult.status === 'false-start' ? 'Too early' : 'No tap';
}

// textContent and not innerHTML, because players pick their own names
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

function showResults(list, state, myName) {
  list.replaceChildren();
  for (const roundResult of state.results) {
    let note = `total ${roundResult.total}`;
    if (state.mode === 'tournament') note = roundResult.eliminated ? 'OUT' : 'through';
    addRow(list, {
      place: roundResult.place || '–',
      name: roundResult.name,
      value: tapText(roundResult),
      note,
      highlight: roundResult.name === myName,
      faded: roundResult.eliminated,
    });
  }
}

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

function winnerNames(state) {
  return state.standings
    .filter((row) => row.place === 1)
    .map((row) => row.name)
    .join(' & ');
}
