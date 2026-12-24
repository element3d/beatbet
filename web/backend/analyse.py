"""Bet or not on a prediction: the user's saved filters decide, Claude only checks for red flags.

Rules (the user's): a pick that fits any saved filter is bet, staked by the hit rate of the strongest filter
(or whole colour group) it fits; a pick that fits none of them (the bad page) gets its reverse pick bet,
staked by the bad list's reverse hit rate. Claude then reads the football data
(standings, form, head-to-head, injuries) and only keeps, reduces or cancels the bet on concrete red flags.
"""

import json
import math
import os
import time
from datetime import datetime, timezone

import paths  # noqa: F401  (puts the repo root on sys.path)
from football_api import _get  # also loads .env (ANTHROPIC_API_KEY may live there)

MODEL = "claude-opus-5-5"
LAST_MATCHES = 10
H2H_MATCHES = 8
# Stake by the hit rate (%) of the group or list that decided the bet, highest first
STAKE_BY_HIT_RATE = ((85, 20), (75, 15), (0, 10))
# Fewer past predictions than this in the group: the lowest stake whatever its hit rate
MIN_SAMPLE_FOR_HIGHER_STAKE = 10
STAKES = (0, 10, 15, 20)
# Filter colours that never decide a bet (they still count for the bad page, as on the dashboard)
WATCH_ONLY_COLOURS = {"orange"}

SYSTEM_PROMPT = """You check football bets for red flags. The user's own betting rules have already chosen
the bet and the stake; do not second-guess them. Do not judge the odds, the market, the user's filters or
whether betting is wise. Your only job: look at the football data for concrete problems for THE SIDE THE BET
BACKS, and decide whether to keep, reduce or cancel the bet.

Red flags (only when the data actually shows them):
- key players of the backed side missing (injuries/suspensions), especially several starters or the main
  goalkeeper/striker;
- likely rotation: the backed side played or plays an important cup/European match within ~3 days;
- motivation: the backed side has nothing to play for while the other side fights for title, Europe or
  survival;
- clear form collapse of the backed side (e.g. 4+ defeats in the last 5) or a strong, specific matchup problem
  (e.g. they lost the last several meetings at this venue).

Actions:
- "keep": no concrete red flag. This is the normal answer; missing or thin data is NOT a red flag.
- "reduce": one moderate red flag (the stake goes down one level).
- "cancel": a serious red flag, or several moderate ones.

Write red_flags and notes as short, concrete sentences with the facts you used. Plain text, no markdown."""

RED_FLAG_SCHEMA = {
    "type": "object",
    "properties": {
        "action": {"type": "string", "enum": ["keep", "reduce", "cancel"]},
        "headline": {"type": "string", "description": "One sentence"},
        "red_flags": {"type": "array", "items": {"type": "string"}},
        "notes": {"type": "array", "items": {"type": "string"}, "description": "Facts that support the bet"},
    },
    "required": ["action", "headline", "red_flags", "notes"],
    "additionalProperties": False,
}


class AnalyseError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


def _date(ts):
    return datetime.fromtimestamp(ts, timezone.utc).strftime("%Y-%m-%d")


def _safe(label, fetch):
    """API-Football data for the prompt; a failed request is reported to the model instead of failing."""
    try:
        return fetch()
    except Exception as error:  # noqa: BLE001 (any network / API error just leaves this part out)
        return f"unavailable ({label}: {error})"


def _standings(league_id, season, team_ids):
    response = _get("standings", league=league_id, season=season)["response"]
    if not response:
        return "no standings"
    groups = response[0]["league"]["standings"]
    # The table holding the teams (leagues split into groups or conferences)
    group = next((g for g in groups if any(r["team"]["id"] in team_ids for r in g)), groups[0])
    rows = []
    for r in group:
        row = {
            "rank": r["rank"],
            "team": r["team"]["name"],
            "played": r["all"]["played"],
            "w-d-l": f'{r["all"]["win"]}-{r["all"]["draw"]}-{r["all"]["lose"]}',
            "goals": f'{r["all"]["goals"]["for"]}:{r["all"]["goals"]["against"]}',
            "points": r["points"],
            "form": r.get("form"),
            "description": r.get("description"),
        }
        if r["team"]["id"] in team_ids:
            row["home w-d-l"] = f'{r["home"]["win"]}-{r["home"]["draw"]}-{r["home"]["lose"]}'
            row["away w-d-l"] = f'{r["away"]["win"]}-{r["away"]["draw"]}-{r["away"]["lose"]}'
            row["THIS MATCH"] = True
        rows.append(row)
    return rows


def _fixture_line(item, team_id=None):
    f, t, g = item["fixture"], item["teams"], item["goals"]
    line = {
        "date": f["date"][:10],
        "competition": item["league"]["name"],
        "match": f'{t["home"]["name"]} {g["home"]}-{g["away"]} {t["away"]["name"]}',
        "status": f["status"]["short"],
    }
    if team_id is not None and g["home"] is not None:
        home = t["home"]["id"] == team_id
        mine, theirs = (g["home"], g["away"]) if home else (g["away"], g["home"])
        line["venue"] = "home" if home else "away"
        line["result"] = "W" if mine > theirs else "D" if mine == theirs else "L"
    return line


PLAYED = {"FT", "AET", "PEN"}
YEAR = 365 * 24 * 60 * 60


def _before(items, as_of):
    """Played fixtures that kicked off before as_of, oldest first."""
    return sorted(
        (i for i in items if i["fixture"]["timestamp"] < as_of and i["fixture"]["status"]["short"] in PLAYED),
        key=lambda i: i["fixture"]["timestamp"],
    )


def _last_matches(team_id, season=None, as_of=None):
    if as_of is None:
        items = _get("fixtures", team=team_id, last=LAST_MATCHES)["response"]
    else:
        # The team's season up to the match day, so nothing played since leaks in
        items = _before(_get("fixtures", team=team_id, season=season, **{"from": _date(as_of - YEAR)}, to=_date(as_of))["response"], as_of)[-LAST_MATCHES:][::-1]
    return [_fixture_line(i, team_id) for i in items]


def _head_to_head(home_id, away_id, as_of=None):
    if as_of is None:
        items = _get("fixtures/headtohead", h2h=f"{home_id}-{away_id}", last=H2H_MATCHES)["response"]
    else:
        items = _before(_get("fixtures/headtohead", h2h=f"{home_id}-{away_id}", last=H2H_MATCHES + 10)["response"], as_of)
        items = items[-H2H_MATCHES:][::-1]
    return [_fixture_line(i) for i in items] or "no previous meetings"


def _table_before(league_id, season, team_ids, as_of):
    """The league table rebuilt from the season's results before as_of (API standings are as of today)."""
    items = _before(_get("fixtures", league=league_id, season=season, **{"from": _date(as_of - YEAR)}, to=_date(as_of))["response"], as_of)
    teams = {}

    def team(t):
        return teams.setdefault(t["id"], {"name": t["name"], "all": [0, 0, 0], "home": [0, 0, 0], "away": [0, 0, 0], "gf": 0, "ga": 0, "form": ""})

    for i in items:
        h, a = i["teams"]["home"], i["teams"]["away"]
        gh, ga = i["goals"]["home"], i["goals"]["away"]
        if gh is None or ga is None:
            continue
        for t, venue, mine, theirs in ((h, "home", gh, ga), (a, "away", ga, gh)):
            row = team(t)
            k = 0 if mine > theirs else 1 if mine == theirs else 2
            row["all"][k] += 1
            row[venue][k] += 1
            row["gf"] += mine
            row["ga"] += theirs
            row["form"] = ("WDL"[k] + row["form"])[:5]
    ranked = sorted(teams.items(), key=lambda kv: (-(3 * kv[1]["all"][0] + kv[1]["all"][1]), -(kv[1]["gf"] - kv[1]["ga"]), -kv[1]["gf"]))
    rows = []
    for rank, (tid, t) in enumerate(ranked, 1):
        row = {
            "rank": rank,
            "team": t["name"],
            "played": sum(t["all"]),
            "w-d-l": "-".join(map(str, t["all"])),
            "goals": f'{t["gf"]}:{t["ga"]}',
            "points": 3 * t["all"][0] + t["all"][1],
            "form": t["form"],
        }
        if tid in team_ids:
            row["home w-d-l"] = "-".join(map(str, t["home"]))
            row["away w-d-l"] = "-".join(map(str, t["away"]))
            row["THIS MATCH"] = True
        rows.append(row)
    return rows or "no results yet"


def _injuries(fixture_id):
    items = _get("injuries", fixture=fixture_id)["response"]
    return [
        {"team": i["team"]["name"], "player": i["player"]["name"], "type": i["player"].get("type"), "reason": i["player"].get("reason")}
        for i in items
    ] or "none reported"


def _api_prediction(fixture_id):
    items = _get("predictions", fixture=fixture_id)["response"]
    if not items:
        return "none"
    p = items[0]
    return {"predictions": p.get("predictions"), "comparison": p.get("comparison")}


def _whole(v):
    """A % as the history page's sliders see it: 54.9 -> 54."""
    return math.floor(v + 1e-9)


def _odds_bucket(odds):
    return min(100, max(0, _whole(100 / odds))) if odds > 0 else 0


def fits_filter(item, f):
    """The history page's fits(): the pattern is checked and every slider passes (same rounding)."""
    default_pct = item.get("default_pattern_pct") or 0
    return (
        bool(f["patterns"].get(item["strength"]))
        and default_pct >= f["minDefaultPct"]
        and _whole(default_pct) <= f["maxDefaultPct"]
        and item["probability"] >= f["minProbability"]
        and _whole(item["probability"]) <= f["maxProbability"]
        and f["minBookmaker"] <= _odds_bucket(item["odds"]) <= f["maxBookmaker"]
    )


def _group_key(s, strength):
    """The good page's checkbox a filter falls under for a pattern: its colour (default) or weaker."""
    return "weaker" if strength == "weaker" else (s.get("color") or "emerald")


def _fits_group(item, filters):
    return bool(filters) and all(fits_filter(item, f) for f in filters)


def _hit(items, reverse=False):
    """Count and hit rate (%) of finished predictions, or of their reverse picks."""
    if reverse:
        items = [i for i in items if (i.get("reverse") or {}).get("odds")]
    won = sum(1 for i in items if (i["result"] == "lost") == reverse)
    return len(items), (won / len(items) * 100 if items else 0.0)


def _stake(n, hit):
    if n < MIN_SAMPLE_FOR_HIGHER_STAKE:
        return 10
    return next(stake for floor, stake in STAKE_BY_HIT_RATE if hit >= floor)


COLOUR_NAMES = {"emerald": "green", "sky": "blue", "violet": "violet", "pink": "pink", "orange": "orange", "lime": "lime"}


def _describe(s):
    f = s["filters"]
    pats = "+".join(k for k in ("default", "weaker") if f["patterns"].get(k))
    # Weaker-only filters show a yellow dot; the colour only paints the default pattern's dot
    colour = "yellow" if not f["patterns"].get("default") else COLOUR_NAMES.get(s.get("color") or "emerald", s.get("color"))
    return (
        f'{colour} filter ({pats}: default {f["minDefaultPct"]:g}-{f["maxDefaultPct"]:g}%, '
        f'prob. {f["minProbability"]:g}-{f["maxProbability"]:g}%, odds {f["minBookmaker"]:g}-{f["maxBookmaker"]:g}%)'
    )


def decide(prediction, saved, history):
    """The user's rule: the bet (or None) with its stake and why.

    A pick fitting any saved filter is bet; the strongest thing it fits (a single filter, or a whole colour
    group as on the good page) sets the stake by its hit rate. A pick fitting none (the bad page) gets its
    reverse pick bet, staked by the bad list's reverse hit rate."""
    item = {k: prediction[k] for k in ("strength", "default_pattern_pct", "probability", "odds")}
    if not saved:
        return None, "No saved filters yet: save some on the history page."
    candidates = []
    # Watch-only colours never decide a bet
    betting = [s for s in saved if (s.get("color") or "emerald") not in WATCH_ONLY_COLOURS]
    fits = [s for s in betting if fits_filter(item, s["filters"])]
    # The filters that can apply to this pick at all: those for its pattern (yellow ones are weak-only)
    own_pattern = [s for s in betting if s["filters"]["patterns"].get(item["strength"])]
    for s in fits:
        n, hit = _hit([h for h in history if fits_filter(h, s["filters"])])
        candidates.append((_stake(n, hit), hit, n, _describe(s)))
    groups = {}
    for s in betting:
        for strength in ("default", "weaker"):
            if s["filters"]["patterns"].get(strength):
                groups.setdefault(_group_key(s, strength), {}).setdefault(strength, []).append(s["filters"])
    for key, by_strength in groups.items():
        own = by_strength.get(item["strength"], [])
        if len(own) > 1 and _fits_group(item, own):
            # Past predictions in the whole group: the good page with only this colour checked
            n, hit = _hit([h for h in history if _fits_group(h, by_strength.get(h["strength"], []))])
            candidates.append((_stake(n, hit), hit, n, f"every {'yellow' if key == 'weaker' else COLOUR_NAMES.get(key, key)} filter (good page)"))
    if candidates:
        # The strongest by stake, then hit rate (84% of 32 beats 100% of 4, which allows only the lowest stake)
        candidates.sort(reverse=True)
        stake, hit, n, label = candidates[0]
        return {
            "verdict": "bet",
            "bet_code": prediction["code"],
            "bet_label": prediction["label"],
            "bet_odds": prediction["odds"],
            "stake": stake,
            "hit": hit,
            "rule": f"Fits {len(fits)} of your {len(own_pattern)} {item['strength']}-pattern filters. Strongest: {label}, which won {hit:.0f}% of {n} past predictions",
        }, None
    if any(fits_filter(item, s["filters"]) for s in saved):
        return None, f"Fits only {'/'.join(sorted(WATCH_ONLY_COLOURS))} filters, which are watch-only: not on the bad page either."
    reverse = prediction.get("reverse") or {}
    if not reverse.get("odds"):
        return None, "Fits none of your saved filters (bad page), but 1xBet has no odds for the reverse pick."
    bad = [h for h in history if not any(fits_filter(h, s["filters"]) for s in saved)]
    n, hit = _hit(bad, reverse=True)
    return {
        "verdict": "bet_opposite",
        "bet_code": reverse["code"],
        "bet_label": reverse["label"],
        "bet_odds": reverse["odds"],
        "stake": _stake(n, hit),
        "hit": hit,
        "rule": f"Fits none of your saved filters (bad page): reverse picks there won {hit:.0f}% of {n}",
    }, None


def build_context(row, bet, as_of=None):
    """The football data Claude checks; as_of (the kick-off) for a started match: only what was known before."""
    home_id, away_id = row["home_id"], row["away_id"]
    backtest = as_of is not None
    context = {
        "match": {
            "league": f'{row["league_name"]} ({row["country"]})',
            "round": row["round"],
            "kickoff_utc": datetime.fromtimestamp(row["kickoff"], timezone.utc).strftime("%Y-%m-%d %H:%M"),
            "home": row["home_name"],
            "away": row["away_name"],
        },
        "bet": {"code": bet["bet_code"], "backs": bet["bet_label"], "odds": bet["bet_odds"], "stake_usd": bet["stake"]},
        "standings": _safe(
            "standings",
            (lambda: _table_before(row["league_id"], row["season"], {home_id, away_id}, as_of))
            if backtest
            else (lambda: _standings(row["league_id"], row["season"], {home_id, away_id})),
        ),
        "home_last_matches": _safe("home form", lambda: _last_matches(home_id, row["season"], as_of)),
        "away_last_matches": _safe("away form", lambda: _last_matches(away_id, row["season"], as_of)),
        "head_to_head": _safe("h2h", lambda: _head_to_head(home_id, away_id, as_of)),
        "injuries_and_suspensions": _safe("injuries", lambda: _injuries(row["fixture_id"])),
    }
    if not backtest:
        # API-Football may update its prediction after the match, so a backtest goes without it
        context["api_football_prediction"] = _safe("api prediction", lambda: _api_prediction(row["fixture_id"]))
    return context


def ask_claude(context):
    """Claude's red-flag check of the context, as a dict matching RED_FLAG_SCHEMA."""
    if not (os.environ.get("ANTHROPIC_API_KEY") or os.environ.get("ANTHROPIC_AUTH_TOKEN") or _has_profile()):
        raise AnalyseError(
            503, "No Claude API credentials: run `ant auth login`, or set ANTHROPIC_API_KEY in the repo's .env, then restart the server"
        )
    # Imported here, not at the top: it takes 10+ seconds and would slow every server start
    import anthropic

    client = anthropic.Anthropic()
    try:
        response = client.beta.messages.create(
            model=MODEL,
            max_tokens=16000,
            betas=["server-side-fallback-2026-07-01"],
            fallbacks="default",
            output_config={"effort": "medium", "format": {"type": "json_schema", "schema": RED_FLAG_SCHEMA}},
            system=SYSTEM_PROMPT,
            messages=[{
                "role": "user",
                "content": "Check this bet for red flags.\n\n" + json.dumps(context, ensure_ascii=False, indent=1),
            }],
        )
    except anthropic.AuthenticationError:
        raise AnalyseError(401, "Claude API credentials were rejected: run `ant auth login` again or check ANTHROPIC_API_KEY")
    except anthropic.RateLimitError:
        raise AnalyseError(429, "Claude API rate limit reached, try again in a minute")
    except anthropic.APIStatusError as error:
        raise AnalyseError(502, f"Claude API error {error.status_code}: {error.message}")
    except anthropic.APIConnectionError as error:
        raise AnalyseError(502, f"Could not reach the Claude API: {error}")

    if response.stop_reason == "refusal":
        raise AnalyseError(502, "Claude declined to check this match")
    if response.stop_reason == "max_tokens":
        raise AnalyseError(502, "Claude's answer was cut off, try again")
    text = next((b.text for b in response.content if b.type == "text"), None)
    if not text:
        raise AnalyseError(502, "Claude returned no answer")
    return json.loads(text), response.model


def _has_profile():
    """An `ant auth login` profile on disk (the SDK reads it when no key is set)."""
    base = os.environ.get("ANTHROPIC_CONFIG_DIR") or os.path.join(os.path.expanduser("~"), ".config", "anthropic")
    return os.path.isdir(base)


CONFIDENCE = {0: "none", 10: "low", 15: "medium", 20: "strong"}


def analyse(row, prediction, history, saved=(), as_of=None):
    """The verdict in the shape the dashboard shows: the filters' bet, kept, reduced or cancelled by Claude."""
    bet, reason = decide(prediction, list(saved), history)
    if not saved and as_of is not None:
        reason = "Backtest: none of your saved filters existed yet when this match kicked off."
    result = {"fixture_id": row["fixture_id"], "created_at": int(time.time()), "backtest": as_of is not None}
    if not bet:
        # The filters say no bet: nothing for Claude to check
        return {**result, "model": "filters only", "verdict": {
            "verdict": "skip", "stake": 0, "confidence": "none", "bet_code": "", "bet_odds": None,
            "win_chance": 0, "headline": f"No bet: {reason}", "reasons": [reason], "risks": [],
        }}
    context = build_context(row, bet, as_of)
    check, model = ask_claude(context)
    stake = bet["stake"]
    if check["action"] == "cancel":
        stake = 0
    elif check["action"] == "reduce":
        stake = max(10, STAKES[STAKES.index(stake) - 1])
    if stake == 0:
        headline = f"Cancelled by red flags: {check['headline']}"
    else:
        headline = f"{'Bet the opposite' if bet['verdict'] == 'bet_opposite' else 'Bet'} {bet['bet_code']} @ {bet['bet_odds']:.2f} · ${stake}"
        headline += f" (reduced from ${bet['stake']})" if stake < bet["stake"] else ""
        headline += f". {check['headline']}"
    return {**result, "model": model, "context": context, "red_flag_check": check["action"], "verdict": {
        "verdict": bet["verdict"] if stake else "skip",
        "stake": stake,
        "confidence": CONFIDENCE[stake],
        "bet_code": bet["bet_code"] if stake else "",
        "bet_odds": bet["bet_odds"] if stake else None,
        # The deciding group's (or the bad list reverse picks') past hit rate
        "win_chance": round(bet["hit"], 1),
        "headline": headline,
        "reasons": [bet["rule"], *check["notes"]],
        "risks": check["red_flags"],
    }}
