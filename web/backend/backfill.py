"""Add a past date range's fixtures and the Soccerway odds their predictions need.

    py -3 backfill.py 2026-09-01 2026-09-30

One API-Football request per tracked league (fixtures already stored are updated, none deleted),
then Soccerway's 1xBet odds of the range's single last matches whose round is complete in the data
files (the ones a prediction can be rebuilt for). Matches before sync.SOCCERWAY_ONLY_BEFORE get no
prediction without those odds.
"""
import argparse
import sys
import time
from datetime import date, datetime, timedelta, timezone

import paths  # noqa: F401  (puts the repo root on sys.path)
from db import UPSERT_FIXTURE, UPSERT_LEAGUE, connect
from football_api import get_season_fixture_items
from leagues import league_name, league_season
from main import _match_items, _phase
from retry import with_retry
from round_stats import list_league_ids
from soccerway import fetch_soccerway_odds
from sync import _fixture_row, _log


def store_fixtures(conn, league_id, first, last):
    season = league_season(league_id)
    items = with_retry(get_season_fixture_items, league_id, season, first, last)
    now = int(time.time())
    rows = [row for row in (_fixture_row(item, league_id, now) for item in items) if row]
    info = items[0]["league"] if items else {}
    with conn:
        if not conn.execute("SELECT 1 FROM leagues WHERE league_id = ?", (league_id,)).fetchone():
            conn.execute(UPSERT_LEAGUE, {
                "league_id": league_id, "name": league_name(league_id), "country": info.get("country"),
                "logo": info.get("logo"), "flag": info.get("flag"), "season": season, "synced_at": now,
            })
        conn.executemany(UPSERT_FIXTURE, rows)
    return len(rows)


def main():
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("first", help="first UTC date (YYYY-MM-DD)")
    parser.add_argument("last", help="last UTC date (YYYY-MM-DD), inclusive")
    parser.add_argument("--odds-only", action="store_true", help="skip the fixtures, only read Soccerway odds")
    args = parser.parse_args()

    if not args.odds_only:
        conn = connect()
        try:
            for league_id in list_league_ids():
                try:
                    count = store_fixtures(conn, league_id, args.first, args.last)
                    _log(f"{league_name(league_id)} ({league_id}): {count} fixtures")
                except Exception as error:
                    _log(f"{league_name(league_id)} ({league_id}): {error}")
        finally:
            conn.close()

    start = int(datetime.combine(date.fromisoformat(args.first), datetime.min.time(), timezone.utc).timestamp())
    end = int(datetime.combine(date.fromisoformat(args.last) + timedelta(days=1), datetime.min.time(),
                               timezone.utc).timestamp()) - 1
    jobs = [
        (row, False)
        for row, status, _ in _match_items(start, end)
        if _phase(row["status"]) == "finished"
        and status is not None and status["state"] != "no_data" and status["remaining"] == 0
    ]
    _log(f"Soccerway odds: {len(jobs)} complete-round last matches to check")
    read, errors = fetch_soccerway_odds(jobs, connect)
    for error in errors:
        _log(error)
    _log(f"Soccerway odds: {read} read, {len(errors)} failed")


if __name__ == "__main__":
    main()
