"""Publishing matches and their predictions to the el Torneo app's server."""

import json
import urllib.error
import urllib.request

# The el Torneo server's base URL is set from the dashboard (settings table); this is the default
DEFAULT_BASE_URL = "http://192.168.18.234:1234"
BASE_URL_SETTING = "eltorneo_base_url"
PREDICTION_PATH = "/api/v1/matches/official_prediction"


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
