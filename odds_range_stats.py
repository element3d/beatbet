"""How picks in an odds range did over a league's finished matches, by Soccerway's 1xBet odds.

For each finished match the candidate picks are W1, W2, 1X and X2 whose 1xBet odds are in
[--min, --max] (inclusive). When both 1X and X2 are in the range the double chance is skipped.

Run with the web backend's venv (it has Playwright):
    web/backend/.venv/Scripts/python.exe odds_range_stats.py
    web/backend/.venv/Scripts/python.exe odds_range_stats.py --league denmark/3rd-division --min 1.47 --max 1.65
"""
import argparse
import os
import sys
import threading

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "web", "backend"))

from soccerway import BASE_URL, ONE_X_BET_ID, ODDS_TABLE_TIMEOUT_MS, PAGE_TIMEOUT_MS, OddsBrowser, _get  # noqa: E402

FINISHED = "3"  # Soccerway's AB status of a finished match
WORKERS = 2


def finished_matches(path):
    """Finished matches on the league's results page: id, round, teams, score and 1X2 odds page link."""
    html = _get(f"{BASE_URL}/{path}/results/")
    matches = {}
    for record in html.split("~AA÷")[1:]:
        record = record.split("~", 1)[0]
        f = dict(part.split("÷", 1) for part in ("AA÷" + record).split("¬") if "÷" in part)
        if f.get("AB") != FINISHED or not f.get("AG") or not f.get("AH"):
            continue
        if not all(f.get(k) for k in ("WU", "WV", "PX", "PY")):
            continue
        matches[f["AA"]] = {
            "id": f["AA"],
            "round": f.get("ER", ""),
            "kickoff": int(f["AD"]),
            "home": f["AE"],
            "away": f["AF"],
            "home_goals": int(f["AG"]),
            "away_goals": int(f["AH"]),
            "url": f"{BASE_URL}/match/{f['WU']}-{f['PX']}/{f['WV']}-{f['PY']}/odds/{{market}}/full-time/?mid={f['AA']}",
        }
    return sorted(matches.values(), key=lambda m: m["kickoff"])


def read_row(page, url, columns):
    """1xBet's odds on one Soccerway odds page as a list of `columns` floats, or None."""
    page.goto(url, wait_until="domcontentloaded", timeout=PAGE_TIMEOUT_MS)
    try:
        page.wait_for_selector(".ui-table__row", timeout=ODDS_TABLE_TIMEOUT_MS)
    except Exception:
        return None
    row = page.query_selector(f'.ui-table__row:has([data-analytics-bookmaker-id="{ONE_X_BET_ID}"])')
    if row is None:
        return None
    try:
        values = [float(c.inner_text().strip()) for c in row.query_selector_all(".oddsCell__odd")]
    except ValueError:
        return None
    return values if len(values) == columns else None


def read_odds(browser, match):
    """{"W1", "W2", "1X", "X2"} 1xBet odds of the match (missing markets left out)."""
    if browser._page is None:
        browser._start()
    page = browser._page
    odds = {}
    x12 = read_row(page, match["url"].format(market="1x2-odds"), 3)
    if x12:
        odds["W1"], odds["W2"] = x12[0], x12[2]
    dc = read_row(page, match["url"].format(market="double-chance"), 3)  # 1X, 12, X2
    if dc:
        odds["1X"], odds["X2"] = dc[0], dc[2]
    return odds


def pick_won(code, home, away):
    return {"W1": home > away, "W2": away > home, "1X": home >= away, "X2": away >= home}[code]


def picks_in_range(odds, low, high):
    """(picks in the range, whether the double chance was skipped as both 1X and X2 were in it)."""
    inside = {code: value for code, value in odds.items() if low <= value <= high}
    skipped = "1X" in inside and "X2" in inside
    if skipped:
        inside.pop("1X")
        inside.pop("X2")
    return inside, skipped


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--league", default="denmark/3rd-division", help="Soccerway league path")
    parser.add_argument("--min", type=float, default=1.47, dest="low")
    parser.add_argument("--max", type=float, default=1.65, dest="high")
    args = parser.parse_args()

    matches = finished_matches(args.league)
    print(f"{args.league}: {len(matches)} finished matches, reading 1xBet odds...", flush=True)

    queue = list(matches)
    lock = threading.Lock()
    done = [0]

    def work():
        with OddsBrowser() as browser:
            while True:
                with lock:
                    if not queue:
                        return
                    match = queue.pop(0)
                try:
                    match["odds"] = read_odds(browser, match)
                except Exception as error:
                    match["odds"] = {}
                    match["error"] = str(error)
                with lock:
                    done[0] += 1
                    print(f"  {done[0]}/{len(matches)}", end="\r", flush=True)

    threads = [threading.Thread(target=work, daemon=True) for _ in range(min(WORKERS, len(matches)))]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    print()

    won = lost = 0
    profit = 0.0
    by_code = {}
    no_odds = []
    skipped = []
    print(f"\nPicks with 1xBet odds in [{args.low:.2f}, {args.high:.2f}]:")
    for m in matches:
        if not m["odds"]:
            no_odds.append(m)
            continue
        picks, dc_skipped = picks_in_range(m["odds"], args.low, args.high)
        if dc_skipped:
            skipped.append(m)
        for code, value in picks.items():
            ok = pick_won(code, m["home_goals"], m["away_goals"])
            won += ok
            lost += not ok
            profit += value - 1 if ok else -1
            stats = by_code.setdefault(code, [0, 0])
            stats[0 if ok else 1] += 1
            print(
                f"  {m['round']:<9} {m['home']} {m['home_goals']}-{m['away_goals']} {m['away']}: "
                f"{code} @ {value:.2f} {'WON' if ok else 'lost'}"
            )

    total = won + lost
    print(f"\nWon {won}, lost {lost}" + (f" · hit rate {won / total * 100:.1f}%" if total else ""))
    if total:
        print(f"Flat 1u profit {profit:+.2f}u ({profit / total * 100:+.1f}% per bet)")
    for code in ("W1", "W2", "1X", "X2"):
        if code in by_code:
            w, l = by_code[code]
            print(f"  {code}: won {w}, lost {l}")
    if skipped:
        print(f"\nDouble chance skipped (both 1X and X2 in range) in {len(skipped)} matches:")
        for m in skipped:
            print(
                f"  {m['round']:<9} {m['home']} {m['home_goals']}-{m['away_goals']} {m['away']}: "
                f"1X {m['odds']['1X']:.2f} / X2 {m['odds']['X2']:.2f}"
            )
    if no_odds:
        print(f"\nNo 1xBet odds for {len(no_odds)} matches:")
        for m in no_odds:
            print(f"  {m['round']} {m['home']} - {m['away']}" + (f" ({m['error']})" if m.get("error") else ""))


if __name__ == "__main__":
    main()
