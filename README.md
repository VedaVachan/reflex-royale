# Reflex Royale

A quick reaction game for the office, played on your phone.

Live link: _add link here_

## The game

Your phone turns red and says "Wait…". After a few seconds it turns green and says "TAP!". The fastest tap wins. If you tap while it's still red, that's a false start.

I picked this idea because anyone can understand it in a few seconds. You don't need to be good at games, and there is nothing to install. Everyone plays at the same time, so it works with 2 people or with 100.

## How to play

**If you're hosting** (on a laptop or TV):

1. Click "Host a game" and pick a mode.
2. Wait for everyone to join, then press Start.
3. Press "Next round" when people are ready.

**If you're playing** (on your phone):

1. Scan the QR code, or type in the room code.
2. Enter your name and wait for the host to start.
3. Tap when the screen turns green.

## The two modes

**Team mode** is for 2 to 15 players. You play 5 rounds and your reaction times are added up. The lowest total wins. A false start or no tap adds 1000 ms, and that is also the most a slow tap can cost you.

**Tournament mode** is for bigger groups. Each round, about half the players go out: first anyone who missed or tapped too early, then the slowest. It goes on until one champion is left. If you're out, you can still follow the results on your phone.

Some special cases:

- If players tie right at the cutoff, they all stay in.
- If everyone misses, nobody goes out and the round is played again.
- If more than half miss, all of them go out.

## How I built it

- **Node.js and Express** run the server.
- **Socket.IO** sends "go" to all phones at once, and reconnects a phone if it drops off.
- **Plain HTML, CSS and JavaScript** for the pages. There are only two, so I didn't need a framework.
- **No database.** Games are short, so they're kept in memory and deleted after 30 minutes without activity.
- **Render** for hosting, because the free plan supports WebSockets.

The game rules are in `game.js`, and the connections and timers are in `server.js`.

## Known issues

- Each phone measures its own reaction time, so slow wifi doesn't hurt your score. But someone could edit the page and send a fake time. I think that's fine for an office game.
- If the server restarts, running games are lost.
- The free server sleeps when nobody is using it, so the first load can take up to a minute.
- If you lose connection during a round, it counts as no tap.

## Run it yourself

You need Node.js 20 or newer.

```
npm install
npm start
```

Then open http://localhost:3000. To join from your phone, use the wifi address shown in the terminal instead.

You can also add fake players to a room. This adds 30 bots to room ABCD:

```
npm run bots -- ABCD 30
```

To use bots on the live site, add its URL at the end. To test the game rules, run `npm test`.

## If I had more time

I'd add a second mini-game, like tapping a moving target. I'd also like a mode where teams play against each other, and a leaderboard that saves the best times.
