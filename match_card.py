"""Image of one match for a channel post: league, round, both teams, date and the pick on cards/background.png."""

import hashlib
import io
import json
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont, ImageOps

# Importing football_api provides the OS trust store SSL context
from football_api import SSL_CONTEXT
from team_names import short_name

CARDS = Path(__file__).resolve().parent / "cards"
LOGO_CACHE = CARDS / "logos"
SIZE = (1280, 640)
ARMENIA = timezone(timedelta(hours=4))
MONTHS = ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")

WHITE = (255, 255, 255)
GREY = (170, 160, 178)
GREEN = (92, 190, 120)
PILL = (66, 62, 82)
# (box, edge, text) of the pick: outlined while it is open, filled once the match is over
PICK_COLOURS = {
    None: (PILL, GREEN, GREEN),
    "won": ((34, 150, 80), (120, 225, 155), WHITE),
    "lost": ((190, 45, 62), (245, 130, 140), WHITE),
}

CENTER = SIZE[0] // 2
HOME_X, AWAY_X = 256, SIZE[0] - 256
TEAM_WIDTH = 440
TEAM_NAME_MAX = 11
GEM_SIZE = 50
LOGO_BOX = 240
# API-Football's logos are only 150 px: used when there is no better badge, enlarged as little as possible
SMALL_LOGO_BOX = 180
SMALL_LOGO = "https://media.api-sports.io/football/teams/{}.png"
# What API-Football serves for a team without a logo: a grey "image not available" picture
NO_LOGO_MD5 = "68ac0d5773da5ee81444ade70d89533d"
# TheSportsDB (free public key) has 512 px badges and knows API-Football's team ids
BADGE_SEARCH = "https://www.thesportsdb.com/api/v1/json/123/searchteams.php?t="


def _font(size, weight=700):
    font = ImageFont.truetype(str(CARDS / "fonts" / "Roboto.ttf"), size)
    font.set_variation_by_axes([weight if axis["name"] in (b"Weight", "Weight") else axis["default"]
                                for axis in font.get_variation_axes()])
    return font


def _text(draw, x, y, text, size, colour, max_width, min_size=26):
    """Text centred on (x, y): shrunk to fit max_width, then cut with an ellipsis."""
    while size > min_size and draw.textlength(text, font=_font(size)) > max_width:
        size -= 2
    font = _font(size)
    if draw.textlength(text, font=font) > max_width:
        while text and draw.textlength(text + "…", font=font) > max_width:
            text = text[:-1].rstrip()
        text += "…"
    draw.text((x, y), text, font=font, fill=colour, anchor="mm")


class NoLogoError(Exception):
    """A team has no logo in either source."""


def _get(url):
    request = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(request, context=SSL_CONTEXT, timeout=15) as response:
        return response.read()


def _save_image(url, path):
    data = _get(url)
    Image.open(io.BytesIO(data)).verify()
    LOGO_CACHE.mkdir(exist_ok=True)
    path.write_bytes(data)


def _save_badge(team_id, name, path):
    """Save the team's large badge; False if there is none. Matched by id only: a name can be another club's."""
    try:
        teams = json.loads(_get(BADGE_SEARCH + urllib.parse.quote(name))).get("teams") or []
        badge = next((t["strBadge"] for t in teams if str(t.get("idAPIfootball")) == str(team_id) and t.get("strBadge")), None)
        if badge:
            _save_image(badge, path)
        return bool(badge)
    except (OSError, ValueError, SyntaxError):
        # Unreachable, rate limited or a broken answer: the small logo will do, the next card tries again
        return False


def _team_logo(team_id, name):
    """The team's logo without transparent margins, sized for the card. Downloaded once into cards/logos."""
    path, box = LOGO_CACHE / f"team-{team_id}-large.png", LOGO_BOX
    if not path.exists() and not _save_badge(team_id, name, path):
        path, box = LOGO_CACHE / f"team-{team_id}-small.png", SMALL_LOGO_BOX
        if not path.exists():
            _save_image(SMALL_LOGO.format(team_id), path)
        if hashlib.md5(path.read_bytes()).hexdigest() == NO_LOGO_MD5:
            raise NoLogoError(f"no logo for {name} ({team_id})")
    image = Image.open(path).convert("RGBA")
    image = image.crop(image.getchannel("A").getbbox())
    return ImageOps.contain(image, (box, box), Image.LANCZOS)


def _pill(card, x, y, width, height, fill, edge):
    """The box behind the pick, drawn at 4x and scaled down for smooth edges."""
    big = Image.new("RGBA", (width * 4, height * 4))
    ImageDraw.Draw(big).rounded_rectangle(
        (0, 0, width * 4 - 1, height * 4 - 1), radius=height * 2, fill=fill, outline=edge, width=14
    )
    card.alpha_composite(big.resize((width, height), Image.LANCZOS), (x - width // 2, y - height // 2))


def _gem(size):
    """A cut blue diamond, drawn at 8x and scaled down for smooth edges."""
    k = size * 8 / 100
    big = Image.new("RGBA", (size * 8, size * 8))
    draw = ImageDraw.Draw(big)
    # Points on a 100 x 100 grid: the flat top, the widest line (girdle) and the bottom tip
    top = [(24, 14), (50, 14), (76, 14)]
    girdle = [(4, 40), (33, 40), (67, 40), (96, 40)]
    tip = (50, 92)
    facets = [
        ((top[0], girdle[0], girdle[1]), (120, 205, 250)),
        ((top[0], top[1], girdle[1]), (190, 236, 255)),
        ((top[1], girdle[1], girdle[2]), (228, 249, 255)),
        ((top[1], top[2], girdle[2]), (160, 222, 252)),
        ((top[2], girdle[2], girdle[3]), (84, 178, 240)),
        ((girdle[0], girdle[1], tip), (64, 164, 236)),
        ((girdle[1], girdle[2], tip), (132, 210, 250)),
        ((girdle[2], girdle[3], tip), (36, 124, 208)),
    ]
    for points, colour in facets:
        draw.polygon([(x * k, y * k) for x, y in points], fill=colour)
    return big.resize((size, size), Image.LANCZOS)


def _pick(card, draw, x, y, pick, diamonds, result):
    """The pick in its box, followed by its diamonds."""
    fill, edge, colour = PICK_COLOURS[result]
    font, gap = _font(56), 14
    text_width = round(draw.textlength(pick, font=font))
    gems_width = diamonds * GEM_SIZE + max(diamonds - 1, 0) * 6
    width = text_width + (gap + gems_width if diamonds else 0)
    _pill(card, x, y, max(250, width + 76), 108, fill, edge)
    left = x - width // 2
    draw.text((left, y), pick, font=font, fill=colour, anchor="lm")
    for i in range(diamonds):
        card.alpha_composite(_gem(GEM_SIZE), (left + text_width + gap + i * (GEM_SIZE + 6), y - GEM_SIZE // 2))


def match_card(league, round_number, kickoff, pick, home, away, diamonds=0, result=None):
    """The card as PNG bytes. kickoff is a unix timestamp, shown as its date in Armenia. pick is a code like "1X" or "W2";
    home and away are {"id", "name"} of API-Football; diamonds is how many to draw next to the pick;
    result is "won" or "lost" once the match is over.

    Raises NoLogoError when a team has no logo.
    """
    card = ImageOps.fit(Image.open(CARDS / "background.png").convert("RGBA"), SIZE, Image.LANCZOS)
    draw = ImageDraw.Draw(card)
    when = datetime.fromtimestamp(kickoff, ARMENIA)

    _text(draw, CENTER, 82, league, 62, WHITE, 1100)
    _text(draw, CENTER, 138, f"Round {round_number}", 36, GREY, 600)
    _text(draw, CENTER, 268, f"{when.day} {MONTHS[when.month - 1]}", 54, WHITE, 300)
    _pick(card, draw, CENTER, 366, pick, diamonds, result)

    for x, team, side in ((HOME_X, home, "Home"), (AWAY_X, away, "Away")):
        image = _team_logo(team["id"], team["name"])
        card.alpha_composite(image, (x - image.width // 2, 318 - image.height // 2))
        _text(draw, x, 500, short_name(team["name"], TEAM_NAME_MAX), 52, WHITE, TEAM_WIDTH)
        _text(draw, x, 558, side, 36, GREY, TEAM_WIDTH)

    out = io.BytesIO()
    card.convert("RGB").save(out, "PNG")
    return out.getvalue()
