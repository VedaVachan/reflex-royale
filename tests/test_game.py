import json
import random
import re

import game


def make_room(mode, player_count):
    room = game.create_room()
    game.set_mode(room, mode)
    for i in range(1, player_count + 1):
        game.add_player(room, f'P{i}')
    return room


# times are in player order: 0 is a false start, None is no tap
def play_round(room, times):
    alive_players = game.get_alive_players(room)
    game.start_round(room)
    game.go_green(room)
    for player, ms in zip(alive_players, times, strict=True):
        if ms is not None:
            game.record_tap(room, player, room.round, ms)
    game.end_round(room)


def alive_names(room):
    return [player.name for player in game.get_alive_players(room)]


def test_room_codes_are_4_letters_without_o_or_i():
    for _ in range(200):
        assert re.fullmatch('[A-HJ-NP-Z]{4}', game.create_room().code)


def test_names_are_trimmed_limited_to_16_characters_and_unique():
    room = game.create_room()
    assert game.add_player(room, '  Sam ')[0].name == 'Sam'
    assert game.add_player(room, 'sam')[0].name == 'sam 2'
    assert game.add_player(room, 'Sam')[0].name == 'Sam 3'
    assert game.add_player(room, 'A' * 30)[0].name == 'A' * 16
    assert game.add_player(room, 'A' * 30)[0].name == 'A' * 14 + ' 2'
    assert game.add_player(room, '   ')[1]


def test_nobody_can_join_after_the_game_has_started():
    room = make_room('team', 2)
    game.start_round(room)
    assert game.add_player(room, 'Late')[1]


def test_team_mode_needs_2_to_15_players_tournament_has_no_upper_limit():
    assert game.get_start_error(make_room('team', 1))
    assert game.get_start_error(make_room('team', 15)) is None
    assert game.get_start_error(make_room('team', 16))
    assert game.get_start_error(make_room('tournament', 100)) is None


def test_team_mode_5_rounds_lowest_total_wins_penalties_are_1000_ms():
    room = make_room('team', 4)
    for round_number in range(1, 6):
        play_round(room, [200, 300, 0, None])
        assert room.phase == ('results' if round_number < 5 else 'finished')
    standings = game.get_host_view(room)['standings']
    assert [row['total'] for row in standings] == [1000, 1500, 5000, 5000]
    assert [row['place'] for row in standings] == [1, 2, 3, 3]


def test_team_mode_a_very_slow_tap_never_costs_more_than_no_tap():
    room = make_room('team', 2)
    play_round(room, [2500, 200])
    assert room.players[0].total == 1000


def test_tapping_on_red_or_under_100_ms_is_a_false_start():
    room = make_room('team', 3)
    early, guess, fine = room.players
    game.start_round(room)
    game.record_tap(room, early, 1, 250)  # still red, so the 250 is ignored
    game.go_green(room)
    game.record_tap(room, guess, 1, 99)
    game.record_tap(room, fine, 1, 100)
    statuses = [player.tap['status'] for player in (early, guess, fine)]
    assert statuses == ['false-start', 'false-start', 'ok']


def test_only_the_first_tap_counts_and_taps_from_an_old_round_are_ignored():
    room = make_room('team', 2)
    player = room.players[0]
    game.start_round(room)
    game.go_green(room)
    assert game.record_tap(room, player, 0, 200) is False
    assert game.record_tap(room, player, 1, 300) is True
    assert game.record_tap(room, player, 1, 150) is False
    assert player.tap['ms'] == 300


def test_junk_from_the_browser_is_ignored():
    room = make_room('team', 2)
    player = room.players[0]
    game.start_round(room)
    game.go_green(room)
    for ms in (None, '200', True, [], {}, float('nan'), float('inf')):
        assert game.record_tap(room, player, 1, ms) is False
    assert game.record_tap(room, player, True, 200) is False
    assert game.record_tap(room, player, 1, 200.5) is True
    assert player.tap['ms'] == 201


def test_tournament_the_slower_half_goes_out_rounded_down():
    room = make_room('tournament', 5)
    play_round(room, [500, 200, 400, 300, 250])
    assert alive_names(room) == ['P2', 'P4', 'P5']


def test_tournament_false_starts_and_misses_go_out_before_slow_players():
    room = make_room('tournament', 6)
    play_round(room, [0, None, 200, 300, 400, 500])
    assert alive_names(room) == ['P3', 'P4', 'P5']


def test_tournament_every_miss_goes_out_even_if_that_is_more_than_half():
    room = make_room('tournament', 4)
    play_round(room, [0, None, 0, 900])
    assert alive_names(room) == ['P4']
    assert room.phase == 'finished'


def test_tournament_everyone_tied_at_the_cutoff_stays_in():
    room = make_room('tournament', 4)
    play_round(room, [200, 300, 300, 400])
    assert alive_names(room) == ['P1', 'P2', 'P3']


def test_tournament_a_final_that_ends_in_a_tie_is_replayed():
    room = make_room('tournament', 2)
    play_round(room, [250, 250])
    assert room.phase == 'results'
    assert len(alive_names(room)) == 2
    play_round(room, [250, 251])
    assert game.get_host_view(room)['standings'][0]['name'] == 'P1'


def test_tournament_if_everyone_false_starts_or_misses_nobody_goes_out():
    room = make_room('tournament', 4)
    play_round(room, [0, 0, None, 0])
    assert room.phase == 'results'
    assert len(alive_names(room)) == 4


def test_tournament_any_size_ends_with_exactly_one_champion():
    for size in range(2, 101):
        room = make_room('tournament', size)
        while room.phase != 'finished':
            assert room.round < 500, 'the tournament never ended'
            # only 30 possible times, so ties and false starts happen a lot
            play_round(room, [random.randrange(30) * 10 + 80 for _ in alive_names(room)])
        assert len(alive_names(room)) == 1
        standings = game.get_host_view(room)['standings']
        assert sum(row['place'] == 1 for row in standings) == 1


def test_disconnecting_mid_round_counts_as_no_tap_and_does_not_hold_up_the_round():
    room = make_room('team', 2)
    stays, leaves = room.players
    game.start_round(room)
    game.go_green(room)
    game.record_tap(room, stays, 1, 200)
    assert not game.has_everyone_tapped(room)
    game.disconnect_player(room, leaves)
    assert game.has_everyone_tapped(room)
    game.end_round(room)
    assert leaves.total == 1000


def test_rooms_are_idle_after_30_minutes():
    room = game.create_room()
    assert room not in game.get_idle_rooms(room.last_activity + 29 * 60 * 1000)
    assert room in game.get_idle_rooms(room.last_activity + 31 * 60 * 1000)


def test_views_never_leak_the_secret_player_or_host_ids():
    room = make_room('team', 2)
    play_round(room, [200, 300])
    seen = json.dumps([game.get_host_view(room), game.get_player_view(room, room.players[0])])
    assert room.host_id not in seen
    for player in room.players:
        assert player.id not in seen
