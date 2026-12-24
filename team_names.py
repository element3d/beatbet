"""Short team names, for the el Torneo app and the channel's match images."""

import re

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


def short_name(name: str, limit: int = SHORT_NAME_MAX) -> str:
    """A team name of at most limit characters, e.g. "Newcastle United" -> "Newcastle"."""
    name = name.strip()
    if name in SHORT_NAME_OVERRIDES:
        return SHORT_NAME_OVERRIDES[name]
    if len(name) <= limit:
        return name

    words = re.split(r"[\s\-']+", name)
    suffix = words.pop() if len(words) > 1 and SQUAD_SUFFIX.match(words[-1]) else ""
    if suffix:
        base = short_name(" ".join(words), limit)[: limit - len(suffix) - 1].rstrip(" .")
        return f"{base} {suffix}"
    return _short_words([w for w in words if w and not YEAR.match(w)] or words, limit)


def _short_words(words: list[str], limit: int) -> str:
    words = [w for w in words if w.lower().strip(".") not in AFFIXES] or words
    candidate = " ".join(words)
    if len(candidate) <= limit:
        return candidate

    shortened = [WORD_SHORTCUTS.get(w.lower(), w) for w in words]
    candidate = " ".join(shortened)
    if len(candidate) <= limit:
        return candidate

    if len(shortened) >= 3:
        # Drop 1-2 letter words ("Al Ahli Doha"), then work from the last two: "Union San Felipe" -> "San Felipe"
        long_words = [w for w in shortened if len(w) > 2] or shortened
        return _short_words(long_words[-2:], limit) if len(long_words) >= 2 else long_words[0][:limit]

    if len(shortened) == 2:
        first, second = shortened
        if second.lower() in GENERIC_SECOND_WORDS or len(second) <= 3:
            # "Newcastle United" -> "Newcastle", "Sporting CP" -> "Sporting"
            return first[:limit]
        # The distinctive second word with the first one's initial, e.g. "R. Madrid"
        candidate = f"{first[0]}. {second}"
        if len(candidate) <= limit:
            return candidate
        if len(second) <= limit:
            return second

    return words[0][:limit]
