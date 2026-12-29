# Reflex Royale

Live link: _add link here_

## What it is and why I picked it

Reflex Royale is a reaction game for the office. Everyone joins from their own phone. The screen is red and says "Wait…", then after a random delay it turns green and says "TAP!". The fastest tap wins, and tapping while it's still red is a false start.

I picked it because it takes a few seconds to explain and doesn't depend on language, trivia or being good at games. A round takes about 20 seconds with the results, and it runs in any phone browser. Everyone plays at the same time, so it works for 2 people and also for 100 without anyone waiting for a turn.

## How to play

The host opens the site on a laptop or TV, clicks "Host a game", picks a mode and presses Start when everyone has joined. The host doesn't play, they just press "Next round" when people are ready.

Players scan the QR code or type the 4-letter room code, enter a name and wait for the host.

Team mode is for 2 to 15 players and has 5 rounds. Your score is your total reaction time, so the lowest score wins. A false start or no tap counts as 1000 ms. A very slow tap is also capped at 1000 ms, because otherwise not tapping would be better than tapping late.

## How the tournament works

Tournament mode is a knockout for any number of players. Everyone still in plays each round together. False starts and misses go out first, then the slowest players, until half the group (rounded down) is out. This repeats until one champion is left. Players who are out can keep watching the results on their phone.

A few cases I had to decide on:

If players are tied exactly at the cutoff, they all stay in, since there is no fair way to choose between them. If everyone misses, nobody goes out and the round is replayed. If more than half miss, they all go out, even though that is more than the usual half.

## Tech choices

The server is Node.js with Express and Socket.IO. I used Socket.IO because the server has to push "go" to every phone at once, and it reconnects on its own when a phone drops off the network.

There is no database. A game lasts a few minutes, so rooms are kept in memory and deleted after 30 minutes without activity.

The frontend is plain HTML, CSS and JavaScript. There are only two pages, so a framework and build step seemed like more than I needed, and it keeps the page small on phones.

It's set up for Render because the free plan supports WebSockets.

The rules are in `game.js`, which has no socket code, so they can be tested without a server. `server.js` handles connections and timers.

## Trade-offs and known issues

Each phone measures its own reaction time, from when it turns green to the tap, and sends the result to the server. This way a slow connection doesn't make your time worse. The downside is that someone could edit the page and send a fake time. I think that's fine for an office game, but it wouldn't be for one with prizes. Times under 100 ms count as false starts, because nobody reacts that fast.

Everything is in the memory of one server, so if it restarts, running games are lost. The free host also goes to sleep when nobody uses it, so the first load can take up to a minute.

If you lose connection in the middle of a round, it counts as no tap. In team mode you're back for the next round, but in a tournament it usually knocks you out.

## Running it locally

You need Node.js 20 or newer.

- Run `npm install`, then `npm start`
- Open http://localhost:3000
- To join from a phone on the same wifi, open the wifi address printed in the terminal instead of localhost, so that the QR code works
- Run `npm test` to test the game rules

To try a tournament without 30 phones, host a game and add bots with the room code. Add a URL at the end to use them on the live site.

```
npm run bots -- ABCD 30
npm run bots -- ABCD 30 https://your-app.onrender.com
```

## If I had more time

I'd add a second mini-game, for example tapping a target that moves, using the same rooms and tournament rules. I'd also like a team-against-team mode where departments compete on their average time. The last one is a saved leaderboard, so the office could see its best times across weeks, which would need a small database.
