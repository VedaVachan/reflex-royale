import os
import threading
import time

import pytest
import uvicorn

import server


@pytest.fixture(scope='session')
def url():
    # set GAME_URL to run the browser tests against the live site
    if 'GAME_URL' in os.environ:
        yield os.environ['GAME_URL'].rstrip('/')
        return
    config = uvicorn.Config(server.app, port=0, log_level='warning')
    uvicorn_server = uvicorn.Server(config)
    thread = threading.Thread(target=uvicorn_server.run, daemon=True)
    thread.start()
    while not uvicorn_server.started:
        assert thread.is_alive(), 'the server did not start'
        time.sleep(0.01)
    port = uvicorn_server.servers[0].sockets[0].getsockname()[1]
    yield f'http://127.0.0.1:{port}'
    uvicorn_server.should_exit = True
    thread.join(timeout=5)
