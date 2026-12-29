"""Opens the pages in a real browser. This caught an empty host page once."""
import re

import pytest
from playwright.sync_api import expect, sync_playwright

ROOM_CODE = re.compile('^[A-Z]{4}$')


@pytest.fixture(scope='module')
def playwright():
    with sync_playwright() as playwright:
        yield playwright


@pytest.fixture(params=['Desktop Chrome', 'Pixel 7', 'iPhone 13'])
def page(playwright, request):
    device = dict(playwright.devices[request.param])
    device.pop('default_browser_type')  # the iPhone one says webkit, chromium is enough here
    browser = playwright.chromium.launch()
    page = browser.new_page(**device)
    page.set_default_timeout(15000)
    errors = []
    page.on('pageerror', errors.append)
    yield page
    browser.close()
    assert errors == []


def test_the_big_screen_shows_a_room_code(page, url):
    page.goto(url, timeout=90000)  # the free server can take a minute to wake up
    page.click('#host')
    page.uncheck('#playing')
    page.click('#host-form .primary')
    expect(page.locator('#code')).to_have_text(ROOM_CODE)
    expect(page.locator('#qr')).to_be_visible()


def test_a_host_who_plays_along_gets_the_host_bar(page, url):
    page.goto(url, timeout=90000)
    page.click('#host')
    page.fill('#host-name', 'Hana')
    page.click('#host-form .primary')
    expect(page.locator('#bar-code')).to_have_text(ROOM_CODE)
    expect(page.locator('#message-title')).to_have_text("You're in!")

    page.reload()
    expect(page.locator('#bar-code')).to_have_text(ROOM_CODE)
    expect(page.locator('#start')).to_be_visible()
