import json
import os
import urllib.error
import urllib.request
import uuid

# Importing football_api loads .env and provides the OS trust store SSL context
from football_api import SSL_CONTEXT

BASE_URL = "https://api.telegram.org"
# Longest text Telegram accepts together with a photo, in UTF-16 units (an emoji counts as two)
MAX_CAPTION = 1024


def _channel_id():
    """TELEGRAM_CHANNEL_ID as the Bot API expects it: "@username" or a numeric "-100..." id."""
    channel_id = os.environ.get("TELEGRAM_CHANNEL_ID", "").strip()
    if not channel_id:
        raise RuntimeError("Set the TELEGRAM_CHANNEL_ID environment variable")
    if channel_id.startswith(("@", "-")) or channel_id.isdigit():
        return channel_id
    return f"@{channel_id}"


def _call(method, body, content_type):
    """POST to a Bot API method; returns its result."""
    token = os.environ.get("TELEGRAM_BOT_TOKEN")
    if not token:
        raise RuntimeError("Set the TELEGRAM_BOT_TOKEN environment variable")

    request = urllib.request.Request(
        f"{BASE_URL}/bot{token}/{method}",
        data=body,
        headers={"Content-Type": content_type},
    )
    try:
        with urllib.request.urlopen(request, context=SSL_CONTEXT) as response:
            data = json.load(response)
    except urllib.error.HTTPError as error:
        # The Bot API explains failures (bad token, bot not admin, ...) in the response body
        data = json.load(error)
    if not data.get("ok"):
        raise RuntimeError(f"Telegram error: {data.get('description')}")
    return data["result"]


def send_message(text):
    """Post a text message (Telegram HTML) to the channel; returns the sent message."""
    body = json.dumps({"chat_id": _channel_id(), "text": text, "parse_mode": "HTML"}).encode()
    return _call("sendMessage", body, "application/json")


def edit_message(message_id, text):
    """Replace the text (Telegram HTML) of a post without an image; returns the edited message."""
    body = {"chat_id": _channel_id(), "message_id": message_id, "text": text, "parse_mode": "HTML"}
    return _call("editMessageText", json.dumps(body).encode(), "application/json")


def delete_message(message_id):
    """Delete a post of the channel."""
    body = {"chat_id": _channel_id(), "message_id": message_id}
    return _call("deleteMessage", json.dumps(body).encode(), "application/json")


def fits_caption(text):
    return len(text.encode("utf-16-le")) // 2 <= MAX_CAPTION


def _call_with_photo(method, fields, png):
    """Call a Bot API method with form fields and the PNG as the file field "photo"."""
    boundary = uuid.uuid4().hex
    body = b"".join(
        f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"\r\n\r\n{value}\r\n'.encode()
        for name, value in fields.items()
    )
    body += (
        f'--{boundary}\r\nContent-Disposition: form-data; name="photo"; filename="match.png"\r\n'
        f"Content-Type: image/png\r\n\r\n"
    ).encode() + png + f"\r\n--{boundary}--\r\n".encode()
    return _call(method, body, f"multipart/form-data; boundary={boundary}")


def send_photo(png, caption=""):
    """Post a PNG to the channel with the caption (Telegram HTML) above it; returns the sent message."""
    fields = {"chat_id": _channel_id()}
    if caption:
        fields |= {"caption": caption, "show_caption_above_media": "true", "parse_mode": "HTML"}
    return _call_with_photo("sendPhoto", fields, png)


def edit_photo(message_id, png, caption):
    """Replace the image and caption (Telegram HTML) of a photo post; returns the edited message."""
    media = {
        "type": "photo", "media": "attach://photo",
        "caption": caption, "show_caption_above_media": True, "parse_mode": "HTML",
    }
    fields = {"chat_id": _channel_id(), "message_id": message_id, "media": json.dumps(media)}
    return _call_with_photo("editMessageMedia", fields, png)
