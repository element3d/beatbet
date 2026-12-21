"""Publishing matches and their predictions to the el Torneo app's server."""

import json
import re
import urllib.error
import urllib.request

# The el Torneo server's base URL is set from the dashboard (settings table); this is the default
DEFAULT_BASE_URL = "http://192.168.18.234:1234"
BASE_URL_SETTING = "eltorneo_base_url"
PREDICTION_PATH = "/api/v1/matches/official_prediction"
SHORT_NAME_MAX = 10

# Short names to use as they are, for teams the rules below shorten badly
SHORT_NAME_OVERRIDES = {
    "Borussia Dortmund": "Dortmund",
    "Borussia Monchengladbach": "Gladbach",
    "Paris Saint Germain": "PSG",
    "Paris Saint-Germain": "PSG",
    "Brighton & Hove Albion": "Brighton",
    "Wolverhampton Wanderers": "Wolves",
    "Nottingham Forest": "Nottingham",
    "Manchester United": "Man Utd",
    "Manchester City": "Man City",
    "Tottenham Hotspur": "Tottenham",
    "Bayern München": "Bayern",
    "Bayern Munich": "Bayern",
}
# Second words that say little about the team: the first word is kept instead
GENERIC_SECOND_WORDS = {"utd", "city", "town", "county", "fc", "club", "ath", "w", "r", "albion", "athletic"}
# Club-type tokens dropped from a name ("FC Porto" -> "Porto")
AFFIXES = {"fc", "cf", "sc", "ac", "afc", "fk", "sk", "cd", "sv", "bk", "if", "club", "clube", "de", "the"}
WORD_SHORTCUTS = {"united": "Utd", "saint": "St", "athletic": "Ath", "wanderers": "W", "rovers": "R"}


# Reserve / youth / women's team markers kept at the end of the short name ("Slovan II")
SQUAD_SUFFIX = re.compile(r"^(II|III|B|U\d{2}|W)$")
YEAR = re.compile(r"^\d{4}$")


def short_name(name: str) -> str:
    """A team name of at most SHORT_NAME_MAX characters, e.g. "Newcastle United" -> "Newcastle"."""
    name = name.strip()
    if name in SHORT_NAME_OVERRIDES:
        return SHORT_NAME_OVERRIDES[name]
    if len(name) <= SHORT_NAME_MAX:
        return name

    words = re.split(r"[\s\-']+", name)
    suffix = words.pop() if len(words) > 1 and SQUAD_SUFFIX.match(words[-1]) else ""
    if suffix:
        base = short_name(" ".join(words))[: SHORT_NAME_MAX - len(suffix) - 1].rstrip(" .")
        return f"{base} {suffix}"
    return _short_words([w for w in words if w and not YEAR.match(w)] or words)


def _short_words(words: list[str]) -> str:
    words = [w for w in words if w.lower().strip(".") not in AFFIXES] or words
    candidate = " ".join(words)
    if len(candidate) <= SHORT_NAME_MAX:
        return candidate

    shortened = [WORD_SHORTCUTS.get(w.lower(), w) for w in words]
    candidate = " ".join(shortened)
    if len(candidate) <= SHORT_NAME_MAX:
        return candidate

    if len(shortened) >= 3:
        # Drop 1-2 letter words ("Al Ahli Doha"), then work from the last two: "Union San Felipe" -> "San Felipe"
        long_words = [w for w in shortened if len(w) > 2] or shortened
        return _short_words(long_words[-2:]) if len(long_words) >= 2 else long_words[0][:SHORT_NAME_MAX]

    if len(shortened) == 2:
        first, second = shortened
        if second.lower() in GENERIC_SECOND_WORDS or len(second) <= 3:
            # "Newcastle United" -> "Newcastle", "Sporting CP" -> "Sporting"
            return first[:SHORT_NAME_MAX]
        # The distinctive second word with the first one's initial, e.g. "R. Madrid"
        candidate = f"{first[0]}. {second}"
        if len(candidate) <= SHORT_NAME_MAX:
            return candidate
        if len(second) <= SHORT_NAME_MAX:
            return second

    return words[0][:SHORT_NAME_MAX]


def base_url(conn) -> str:
    row = conn.execute("SELECT value FROM settings WHERE key = ?", (BASE_URL_SETTING,)).fetchone()
    return row[0] if row else DEFAULT_BASE_URL


def set_base_url(conn, url: str) -> None:
    with conn:
        conn.execute(
            "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
            (BASE_URL_SETTING, url),
        )


def publish(base: str, payload: dict) -> tuple[int, str]:
    """POST the payload to the el Torneo server at base; (HTTP status, response body)."""
    request = urllib.request.Request(
        base.rstrip("/") + PREDICTION_PATH,
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=15) as response:
            return response.status, response.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as error:
        return error.code, error.read().decode("utf-8", "replace")
