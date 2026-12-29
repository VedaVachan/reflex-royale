# Reflex Royale

A quick reaction game for the office, played on your phone.

Live link: https://reflex-royale-u398.onrender.com

## The game

Your phone turns red and says "Wait…". After a few seconds it turns green and says "TAP!". The fastest tap wins. If you tap while it's still red, that's a false start.

I picked this idea because anyone can understand it in a few seconds. You don't need to be good at games, and there is nothing to install. Everyone plays at the same time, so it works with 2 people or with 100.

## How to play

**If you're hosting**, click "Host a game" first. There are two ways to do it:

- **Host and play from your phone.** Leave "I'm playing too" on and enter your name. You play like everyone else, with a small bar on top to invite people, pick a mode and start the rounds. If you go out in a tournament, you keep the bar.
- **Use a big screen**, like a laptop or TV. Turn "I'm playing too" off. This screen shows the QR code and the results, and doesn't play.

Then:

1. Pick a mode and wait for everyone to join.
2. Press Start.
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

- **Python with FastAPI** for the server. I chose Python because the game rules are easy to read in it, and FastAPI can handle many open connections at once.
- **Socket.IO** sends "go" to all phones at once, and reconnects a phone if it drops off. The server uses python-socketio, and the pages use the normal Socket.IO browser script.
- **Plain HTML, CSS and JavaScript** for the pages. There are only two, so I didn't need a framework.
- **No database.** Games are short, so they're kept in memory and deleted after 30 minutes without activity.
- **Render** for hosting, because the free plan supports WebSockets.

The game rules are in `game.py`, and the connections and timers are in `server.py`.

The server has to run as a single process (one uvicorn worker). The rooms are in memory, so with more workers, players in the same room could end up in different processes.

## Known issues

- Each phone measures its own reaction time, so slow wifi doesn't hurt your score. But someone could edit the page and send a fake time. I think that's fine for an office game.
- If the server restarts, running games are lost.
- The free server sleeps when nobody is using it, so the first load can take up to a minute.
- If you lose connection during a round, it counts as no tap.
- The browser could mix old saved files with new ones after an update, so now the server tells it to check for a new version every time.

## Run it yourself

You need Python 3.11 or newer.

```
python -m venv .venv
.venv\Scripts\activate
pip install -r requirements.txt
uvicorn server:app --reload --port 3000
```

On Mac or Linux, the second line is `source .venv/bin/activate`.

Then open http://localhost:3000. To join from your phone, start it with `python server.py` instead and use the wifi address shown in the terminal.

You can also add fake players to a room. The bots and tests need a few extra packages, so run `pip install -r requirements-dev.txt` first. This adds 30 bots to room ABCD:

```
python scripts/bots.py ABCD 30
```

To use bots on the live site, add its URL at the end.

## Running the tests

The tests also need the packages from `requirements-dev.txt`, and a browser for Playwright:

```
playwright install chromium
pytest
```

`tests/test_game.py` checks the rules. `tests/test_server.py` starts the real server and plays short rounds against it. `tests/test_browser.py` opens the host pages in a real browser, on a desktop and two phone sizes.

## Deploying it

These are the settings for Render:

- Runtime: Python 3
- Build command: `pip install -r requirements.txt`
- Start command: `uvicorn server:app --host 0.0.0.0 --port $PORT`
- Environment variable: `PYTHON_VERSION` set to `3.12`

## If I had more time

I'd add a second mini-game, like tapping a moving target. I'd also like a mode where teams play against each other, and a leaderboard that saves the best times.
