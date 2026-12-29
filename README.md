# Reflex Royale

A reaction-time game for the office, played on everyone's own phone.

**Play it here:** _add the live link_

Your phone shows red: "Wait…". After a random delay it turns green: "TAP!". The fastest tap wins. Tapping on red is a false start.

## Why this game

- You understand it in seconds, and it needs no language, trivia or gaming skill.
- A round takes about 20 seconds including the results, so it fits in a coffee break.
- It works in the browser of any phone. There is nothing to install.
- Everyone plays at the same time, so 100 players don't have to wait for turns.

## How to play

**Host (laptop or TV):** open the site, choose "Host a game", pick a mode, and press Start once everyone has joined. Press "Next round" after each round. The host doesn't play.

**Players (phone):** scan the QR code or enter the 4-letter room code, type a name, and wait for the host.

| | Team mode | Tournament mode |
|---|---|---|
| Players | 2–15 | 2 or more, tested with 100 |
| Format | 5 rounds | Knockout until one champion is left |
| Rule | Lowest total time wins | The slower half goes out each round |
| False start or no tap | Counts as 1000 ms | You go out first |

## Tech choices

- **Node.js, Express and Socket.IO:** Socket.IO pushes updates to every screen instantly and reconnects by itself when a phone drops off.
- **No database:** a game lasts minutes, so rooms live in memory and are deleted after 30 idle minutes.
- **Plain HTML, CSS and JavaScript:** loads quickly on phones and has no build step.
- **Render:** free hosting that supports WebSockets.

| File | What it does |
|---|---|
| `game.js` | The rules: rooms, scoring, elimination. No network code. |
| `server.js` | Connections, timers, and sending the state to each screen. |
| `public/host.*`, `public/index.html`, `public/player.js` | The host screen and the phone screen. |
| `scripts/bots.js`, `test/` | Fake players, and tests for the rules. |

## Fairness

Each phone measures its own reaction time, from the moment it turns green to the tap, and sends only the result. A slow connection therefore doesn't cost you time. The trade-off is that someone could modify the page and send fake times, which I think is fine for an office game. Anything under 100 ms counts as a false start, because people can't react that fast.

## Decisions where the rules were open

- **More than half miss in a tournament round:** all of them go out. If everyone misses, the round is replayed.
- **Exact tie at the cutoff:** everyone who tied stays in.
- **Slow taps in team mode:** a tap never costs more than 1000 ms, otherwise not tapping would beat tapping late.
- **Losing connection mid-round:** counts as no tap, and you are back in for the next round if you're still in the game.
- **Rejoining:** a refresh puts you straight back in. A new tab shows a "Rejoin" button instead, so several players can be tested in one browser.
- **Play again:** the host can restart with the same players, so nobody has to scan the code again.

## Known limitations and next steps

- All games live in the memory of one server, so a restart ends them.
- The free host sleeps when idle, so the first visit can take up to a minute to load.
- Phones differ slightly in screen and touch speed, which can matter by a few milliseconds.
- Ideas for later: more mini-games, team against team, a saved leaderboard.

## Run it locally

Needs Node.js 20 or newer.

```
npm install
npm start
npm test
```

Open http://localhost:3000. To join from real phones, open the Wi-Fi address that the server prints instead, so the QR code points to it.

Add 30 fake players to a room, locally or on the live site:

```
npm run bots -- ABCD 30
npm run bots -- ABCD 30 https://your-app.onrender.com
```
