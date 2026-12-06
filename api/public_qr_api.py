import re
import uuid
from datetime import datetime, timezone

from database import transaction
from management_api import APIError
from qr_codes import token_hash


_TOKEN_PATTERN = re.compile(r"[A-Za-z0-9_-]{40,64}")


def _validate_token(value):
    if not isinstance(value, str) or not _TOKEN_PATTERN.fullmatch(value):
        raise APIError(404, "QRコードが見つかりません。")
    return value


def _validate_request_id(value):
    try:
        return str(uuid.UUID(value))
    except (AttributeError, TypeError, ValueError):
        raise APIError(400, "リクエストIDが正しくありません。") from None


def _load_qr(cursor, token, lock=False):
    cursor.execute(
        """
        SELECT id, card_id, participant_id, session_id, expires_at, is_active
        FROM qrs WHERE token_hash = %s
        """ + (" FOR UPDATE" if lock else ""),
        (token_hash(token),),
    )
    qr = cursor.fetchone()
    if not qr:
        raise APIError(404, "QRコードが見つかりません。")
    if not qr["is_active"]:
        raise APIError(410, "このQRコードは無効です。")

    cursor.execute(
        "SELECT id, name, active_session_card_id, active_session_id FROM cards WHERE id = %s"
        + (" FOR UPDATE" if lock else ""),
        (qr["card_id"],),
    )
    card = cursor.fetchone()
    if not card:
        raise APIError(410, "対象イベントが見つかりません。")

    cursor.execute(
        "SELECT id, name, ends_at FROM sessions WHERE id = %s AND card_id = %s" + (" FOR UPDATE" if lock else ""),
        (qr["session_id"], qr["card_id"]),
    )
    session = cursor.fetchone()
    if not session:
        raise APIError(410, "対象セッションが見つかりません。")

    cursor.execute(
        "SELECT p.id, p.name, p.creator_name, cp.checked_in_at FROM participants p "
        "JOIN card_participants cp ON cp.participant_id = p.id "
        "WHERE cp.card_id = %s AND cp.participant_id = %s" + (" FOR UPDATE" if lock else ""),
        (qr["card_id"], qr["participant_id"]),
    )
    participant = cursor.fetchone()
    if not participant:
        raise APIError(410, "対象参加者が見つかりません。")

    now = datetime.now(timezone.utc).replace(tzinfo=None)
    if (
        session["ends_at"] is None
        or qr["expires_at"] <= now
        or qr["expires_at"] > session["ends_at"]
        or session["ends_at"] <= now
    ):
        raise APIError(410, "このQRコードは有効期限切れです。")
    if (
        card["active_session_card_id"] != card["id"]
        or card["active_session_id"] != qr["session_id"]
    ):
        raise APIError(409, "このQRコードのセッションは現在有効ではありません。")

    cursor.execute(
        "SELECT id FROM attendances WHERE session_id = %s AND participant_id = %s",
        (qr["session_id"], qr["participant_id"]),
    )
    has_attendance = cursor.fetchone() is not None
    cursor.execute(
        "SELECT id FROM rollcalls WHERE session_id = %s AND participant_id = %s",
        (qr["session_id"], qr["participant_id"]),
    )
    has_rollcall = cursor.fetchone() is not None

    if not participant["checked_in_at"]:
        next_step = "reception"
    elif not has_attendance:
        next_step = "attendance"
    elif not has_rollcall:
        next_step = "rollcall"
    else:
        next_step = "complete"

    return {
        "qr": qr,
        "card": card,
        "session": session,
        "participant": participant,
        "next_step": next_step,
    }


def preview_qr(token):
    token = _validate_token(token)
    with transaction() as connection:
        with connection.cursor() as cursor:
            data = _load_qr(cursor, token)
            return {
                "participant": {
                    "name": data["participant"]["name"],
                    "creator_name": data["participant"]["creator_name"],
                },
                "card": {"id": data["card"]["id"], "name": data["card"]["name"]},
                "session": {"id": data["session"]["id"], "name": data["session"]["name"]},
                "next_step": data["next_step"],
            }


def process_qr(token, request_id):
    token = _validate_token(token)
    request_id = _validate_request_id(request_id)
    with transaction() as connection:
        with connection.cursor() as cursor:
            data = _load_qr(cursor, token, lock=True)
            qr = data["qr"]
            card = data["card"]
            participant = data["participant"]
            session = data["session"]

            cursor.execute(
                """
                SELECT 'reception' AS step FROM card_participants
                WHERE reception_request_id = %s AND card_id = %s AND participant_id = %s
                UNION ALL
                SELECT 'attendance' AS step FROM attendances
                WHERE request_id = %s AND card_id = %s AND participant_id = %s AND session_id = %s
                UNION ALL
                SELECT 'rollcall' AS step FROM rollcalls
                WHERE request_id = %s AND card_id = %s AND participant_id = %s AND session_id = %s
                LIMIT 1
                """,
                (
                    request_id, qr["card_id"], qr["participant_id"],
                    request_id, qr["card_id"], qr["participant_id"], qr["session_id"],
                    request_id, qr["card_id"], qr["participant_id"], qr["session_id"],
                ),
            )
            previous = cursor.fetchone()
            if previous:
                return {"step": previous["step"], "already_processed": True}

            now = datetime.now(timezone.utc).replace(tzinfo=None)
            if not participant["checked_in_at"]:
                cursor.execute(
                    """
                    UPDATE card_participants
                    SET checked_in_at = %s, reception_request_id = %s
                    WHERE card_id = %s AND participant_id = %s AND checked_in_at IS NULL
                    """,
                    (now, request_id, qr["card_id"], qr["participant_id"]),
                )
                if cursor.rowcount == 1:
                    return {"step": "reception", "already_processed": False}

            cursor.execute(
                "SELECT id FROM attendances WHERE session_id = %s AND participant_id = %s",
                (qr["session_id"], qr["participant_id"]),
            )
            if not cursor.fetchone():
                cursor.execute(
                    "UPDATE sessions SET attendance_sequence = attendance_sequence + 1 WHERE id = %s",
                    (qr["session_id"],),
                )
                cursor.execute(
                    "SELECT attendance_sequence FROM sessions WHERE id = %s",
                    (qr["session_id"],),
                )
                sequence = cursor.fetchone()["attendance_sequence"]
                cursor.execute(
                    """
                    INSERT INTO attendances (
                        card_id, participant_id, session_id, attendance_order, registered_at, request_id
                    ) VALUES (%s, %s, %s, %s, %s, %s)
                    """,
                    (
                        qr["card_id"],
                        qr["participant_id"],
                        qr["session_id"],
                        sequence,
                        now,
                        request_id,
                    ),
                )
                return {
                    "step": "attendance",
                    "already_processed": False,
                    "attendance_order": sequence,
                }

            cursor.execute(
                "SELECT id FROM rollcalls WHERE session_id = %s AND participant_id = %s",
                (qr["session_id"], qr["participant_id"]),
            )
            if not cursor.fetchone():
                cursor.execute(
                    """
                    INSERT INTO rollcalls (card_id, participant_id, session_id, checked_at, request_id)
                    VALUES (%s, %s, %s, %s, %s)
                    """,
                    (qr["card_id"], qr["participant_id"], qr["session_id"], now, request_id),
                )
                return {"step": "rollcall", "already_processed": False}

            return {"step": "complete", "already_processed": True}
