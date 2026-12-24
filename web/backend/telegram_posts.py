"""Posts of the Telegram channel made from the dashboard: adding the result once the match is finished,
and posting the channel's statistics after that."""

import threading

import paths  # noqa: F401  (puts the repo root on sys.path)
import telegram
import tracker

# Two refreshes at once must not edit the same post twice
_lock = threading.Lock()
# Telegram's answers when the post was deleted, and when it already looks like the edit
DELETED = ("MESSAGE_ID_INVALID", "message to edit not found", "message to delete not found")
UNCHANGED = "message is not modified"
# Balance in diamonds before the first prediction
START_BALANCE = 0
# settings key: the statistics last posted, so that the same ones are not posted twice
STATS_SETTING = "telegram_stats_posted"


def post_parts(row, code, odds):
    """(fixture, prediction) as the tracker's post and card take them, from a fixtures row."""
    fixture = {
        "fixture_id": row["fixture_id"],
        "timestamp": row["kickoff"],
        "home": {"id": row["home_id"], "name": row["home_name"]},
        "away": {"id": row["away_id"], "name": row["away_name"]},
    }
    label = tracker.pick_label(code, row["home_name"], row["away_name"])
    return fixture, {"code": code, "odds": odds, "label": label}


def pick_result(code, home_goals, away_goals):
    outcome = "1" if home_goals > away_goals else "2" if home_goals < away_goals else "X"
    return "won" if outcome in code else "lost"  # W1, W2, 1X and X2 name the outcomes they win on


def _edit(row, result):
    fixture, prediction = post_parts(row, row["code"], row["odds"])
    score = (row["home_goals"], row["away_goals"])
    text = tracker.format_post(row["league_id"], row["round"], fixture, prediction, row["amount"], result, score)
    if not row["image"]:
        telegram.edit_message(row["message_id"], text)
        return
    card = tracker.make_card(row["league_id"], row["round"], prediction, fixture, row["amount"], result)
    if not card:
        raise RuntimeError("the image could not be made")
    telegram.edit_photo(row["message_id"], card, text)


def statistics(conn):
    """(won, lost, balance in diamonds) of the posts with a result.

    The stake is the post's diamonds: a win adds stake * (odds - 1), a loss takes the stake. A match posted
    again counts once, by its latest post. A post deleted before its result does not count; one deleted
    after it still does, so that deleting a lost pick cannot improve the balance.
    """
    rows = conn.execute(
        "SELECT code, odds, amount, settled FROM telegram_posts WHERE settled IS NOT NULL AND message_id IN "
        "(SELECT MAX(message_id) FROM telegram_posts WHERE NOT deleted OR settled IS NOT NULL GROUP BY fixture_id)"
    ).fetchall()
    won, balance = 0, START_BALANCE
    for row in rows:
        stake = tracker.diamond_count(row["amount"])
        if row["settled"].startswith("won"):
            won += 1
            balance += stake * (row["odds"] - 1)
        else:
            balance -= stake
    return won, len(rows) - won, round(balance, 2) + 0.0  # + 0.0 turns -0.0 into 0.0


def _post_statistics(conn):
    """Post the statistics if they changed since the last such post; a failed one is tried again next time."""
    won, lost, balance = statistics(conn)
    current = f"{won} {lost} {balance:.2f}"
    last = conn.execute("SELECT value FROM settings WHERE key = ?", (STATS_SETTING,)).fetchone()
    if not won + lost or (last and last[0] == current):
        return
    # Telegram has no coloured text, so a circle shows profit or loss
    colour = "🟢" if balance > 0 else "🔴" if balance < 0 else "⚪"
    try:
        telegram.send_message(
            f"📊 <b>Statistics</b>\n\n"
            f"🎯 Predictions: <b>{won + lost}</b>\n"
            f"✅ Won: <b>{won}</b>   ❌ Lost: <b>{lost}</b>\n\n"
            f"<blockquote>💎 Balance: <b>{balance:{'+' if balance else ''}.2f}</b> {colour}</blockquote>"
        )
    except (OSError, RuntimeError) as error:
        print(f"Telegram statistics not posted: {error}", flush=True)
        return
    with conn:
        conn.execute(
            "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
            (STATS_SETTING, current),
        )


def posted_fixtures(conn):
    """Ids of the matches with a post in the channel."""
    return {r[0] for r in conn.execute("SELECT fixture_id FROM telegram_posts WHERE NOT deleted")}


def delete_posts(conn, fixture_id):
    """Delete the match's posts from the channel; returns how many. One already gone there counts too."""
    with _lock:
        ids = [r[0] for r in conn.execute(
            "SELECT message_id FROM telegram_posts WHERE fixture_id = ? AND NOT deleted", (fixture_id,)
        )]
        for message_id in ids:
            try:
                telegram.delete_message(message_id)
            except RuntimeError as error:
                if not any(answer in str(error) for answer in DELETED):
                    raise
            with conn:
                conn.execute("UPDATE telegram_posts SET deleted = 1 WHERE message_id = ?", (message_id,))
    return len(ids)


def update_results(conn):
    """Add score and result to the posts of finished matches, again if the score was corrected since,
    then post the new statistics once for all of them.

    Returns the number of posts edited. A post that fails is logged and tried again next time.
    Only FT: after extra time the stored goals are no longer the 90-minute score the pick is settled on.
    """
    edited = 0
    with _lock:
        rows = conn.execute(
            "SELECT f.*, p.message_id, p.code, p.odds, p.amount, p.image, p.settled FROM telegram_posts p "
            "JOIN fixtures f USING (fixture_id) "
            "WHERE f.status = 'FT' AND f.home_goals IS NOT NULL AND f.away_goals IS NOT NULL AND NOT p.deleted"
        ).fetchall()
        for row in rows:
            result = pick_result(row["code"], row["home_goals"], row["away_goals"])
            settled = f"{result} {row['home_goals']}-{row['away_goals']}"
            if row["settled"] == settled:
                continue
            try:
                _edit(row, result)
                edited += 1
            except (OSError, RuntimeError) as error:
                if any(answer in str(error) for answer in DELETED):
                    with conn:
                        conn.execute("UPDATE telegram_posts SET deleted = 1 WHERE message_id = ?", (row["message_id"],))
                    continue
                if UNCHANGED not in str(error):
                    print(f"Telegram post {row['message_id']} not updated: {error}", flush=True)
                    continue
            with conn:
                conn.execute("UPDATE telegram_posts SET settled = ? WHERE message_id = ?", (settled, row["message_id"]))
        _post_statistics(conn)
    return edited
