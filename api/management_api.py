import os
import re
from datetime import date, datetime, timezone
from urllib.parse import quote, urlparse

from database import transaction
from firestore_sync import SyncValidationError, sync_participants
from qr_codes import create_qr_data_url, create_token
from eventit_firestore import FirestoreReadError


class APIError(Exception):
    def __init__(self, status_code, message):
        super().__init__(message)
        self.status_code = status_code


def _json_value(value):
    if isinstance(value, datetime):
        if value.tzinfo is None:
            value = value.replace(tzinfo=timezone.utc)
        return value.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")
    if isinstance(value, date):
        return value.isoformat()
    if isinstance(value, bytes):
        return value.hex()
    return value


def _rows(cursor):
    return [{key: _json_value(value) for key, value in row.items()} for row in cursor.fetchall()]


def _positive_id(value, label):
    if isinstance(value, bool):
        raise APIError(400, f"{label}が正しくありません。") from None
    if isinstance(value, int):
        parsed = value
    elif isinstance(value, str) and re.fullmatch(r"[1-9]\d*", value):
        parsed = int(value)
    else:
        raise APIError(400, f"{label}が正しくありません。") from None
    if parsed < 1:
        raise APIError(400, f"{label}が正しくありません。")
    return parsed


def _required_text(body, key, label, maximum=255):
    value = body.get(key)
    if not isinstance(value, str) or not value.strip() or len(value) > maximum:
        raise APIError(400, f"{label}を入力してください。")
    return value.strip()


def _optional_date(value, label):
    if value in (None, ""):
        return None
    try:
        return date.fromisoformat(value)
    except (TypeError, ValueError):
        raise APIError(400, f"{label}の日付が正しくありません。") from None


def _optional_datetime(value, label, required=False):
    if value in (None, ""):
        if required:
            raise APIError(400, f"{label}を入力してください。")
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except (AttributeError, TypeError, ValueError):
        raise APIError(400, f"{label}の日時が正しくありません。") from None
    if parsed.tzinfo is None:
        raise APIError(400, f"{label}にはタイムゾーンを指定してください。")
    return parsed.astimezone(timezone.utc).replace(tzinfo=None)


def _confirmed(body):
    if body.get("confirm") is not True:
        raise APIError(400, "削除確認が必要です。")


def _card_exists(cursor, card_id, lock=False):
    cursor.execute(
        "SELECT id, active_session_card_id, active_session_id FROM cards WHERE id = %s"
        + (" FOR UPDATE" if lock else ""),
        (card_id,),
    )
    row = cursor.fetchone()
    if not row:
        raise APIError(404, "カードが見つかりません。")
    if (
        (row["active_session_id"] is None) != (row["active_session_card_id"] is None)
        or (row["active_session_id"] is not None and row["active_session_card_id"] != row["id"])
    ):
        raise APIError(409, "有効セッションの関連情報が不整合です。")
    return row


def _session_exists(cursor, session_id, card_id=None, lock=False):
    sql = "SELECT id, card_id, name, starts_at, ends_at, status FROM sessions WHERE id = %s"
    params = [session_id]
    if card_id is not None:
        sql += " AND card_id = %s"
        params.append(card_id)
    if lock:
        sql += " FOR UPDATE"
    cursor.execute(sql, params)
    row = cursor.fetchone()
    if not row:
        raise APIError(404, "セッションが見つかりません。")
    return row


def _participant_select():
    return """
        SELECT id, source_document_id, creator_name, x_username, age, prefecture,
               message, privacy_agree, privacy_agreed, source_created_at,
               name, question, synced_at, created_at, updated_at
        FROM participants
    """


def _dashboard(cursor, card_id):
    _card_exists(cursor, card_id)
    cursor.execute(
        """
        SELECT COUNT(*) AS participant_count,
               SUM(cp.checked_in_at IS NOT NULL) AS checked_in_count
        FROM card_participants cp
        WHERE cp.card_id = %s
        """,
        (card_id,),
    )
    totals = cursor.fetchone()
    cursor.execute(
        """
        SELECT s.id, s.name, s.starts_at, s.ends_at, s.status,
               COUNT(DISTINCT a.participant_id) AS attendance_count,
               COUNT(DISTINCT r.participant_id) AS rollcall_count
        FROM sessions s
        LEFT JOIN attendances a ON a.session_id = s.id
        LEFT JOIN rollcalls r ON r.session_id = s.id
        WHERE s.card_id = %s
        GROUP BY s.id, s.name, s.starts_at, s.ends_at, s.status
        ORDER BY s.starts_at, s.id
        """,
        (card_id,),
    )
    return {
        "card_id": card_id,
        "participant_count": totals["participant_count"] or 0,
        "checked_in_count": totals["checked_in_count"] or 0,
        "sessions": _rows(cursor),
    }


def _list_cards(cursor):
    cursor.execute(
        """
        SELECT c.id, c.name, c.event_date, c.status, c.active_session_id,
               s.name AS active_session_name, c.created_at, c.updated_at
        FROM cards c
        LEFT JOIN sessions s
          ON s.id = c.active_session_id
         AND s.card_id = c.id
         AND c.active_session_card_id = c.id
        ORDER BY c.event_date DESC, c.id DESC
        """
    )
    return _rows(cursor)


def _list_participants(cursor, card_id=None, query=None):
    if card_id is not None:
        sql = """
            SELECT p.id, p.source_document_id, p.creator_name, p.x_username, p.age,
                   p.prefecture, p.message, p.privacy_agree, p.privacy_agreed,
                   p.source_created_at, p.name, p.question, p.synced_at,
                   cp.card_id, cp.checked_in_at
            FROM participants p
            LEFT JOIN card_participants cp
              ON cp.participant_id = p.id AND cp.card_id = %s
        """
        params = [card_id]
    else:
        sql = """
            SELECT p.id, p.source_document_id, p.creator_name, p.x_username, p.age,
                   p.prefecture, p.message, p.privacy_agree, p.privacy_agreed,
                   p.source_created_at, p.name, p.question, p.synced_at,
                   NULL AS card_id, NULL AS checked_in_at
            FROM participants p
        """
        params = []
    if query:
        sql += " WHERE p.name LIKE %s OR p.creator_name LIKE %s"
        params.extend([f"%{query}%", f"%{query}%"])
    sql += " ORDER BY p.name, p.id"
    cursor.execute(sql, params)
    return _rows(cursor)


def _list_sessions(cursor, card_id):
    _card_exists(cursor, card_id)
    cursor.execute(
        """
        SELECT s.id, s.card_id, s.name, s.starts_at, s.ends_at, s.status,
               s.attendance_sequence, s.created_at, s.updated_at,
               (c.active_session_id = s.id AND c.active_session_card_id = c.id) AS is_active,
               (SELECT COUNT(*) FROM attendances a WHERE a.session_id = s.id) AS attendance_count
        FROM sessions s JOIN cards c ON c.id = s.card_id
        WHERE s.card_id = %s
        ORDER BY s.starts_at, s.id
        """,
        (card_id,),
    )
    return _rows(cursor)


def _list_card_participants(cursor, card_id):
    _card_exists(cursor, card_id)
    cursor.execute(
        """
        SELECT cp.id AS card_participant_id, cp.card_id, cp.participant_id,
               cp.checked_in_at, p.name, p.creator_name, p.x_username,
               p.prefecture, p.age
        FROM card_participants cp
        JOIN participants p ON p.id = cp.participant_id
        WHERE cp.card_id = %s
        ORDER BY p.name, p.id
        """,
        (card_id,),
    )
    return _rows(cursor)


def _list_attendance(cursor, session_id, table):
    if table not in ("attendances", "rollcalls"):
        raise APIError(400, "一覧の種類が正しくありません。")
    session = _session_exists(cursor, session_id)
    if table == "attendances":
        occurred_column = "registered_at"
        selected_order = "a.attendance_order"
        order_column = "attendance_order"
    else:
        occurred_column = "checked_at"
        selected_order = "NULL"
        order_column = "checked_at"
    cursor.execute(
        f"""
        SELECT p.id AS participant_id, p.name, p.creator_name,
               a.{occurred_column} AS occurred_at, {selected_order} AS attendance_order
        FROM {table} a
        JOIN participants p ON p.id = a.participant_id
        WHERE a.session_id = %s
        ORDER BY a.{order_column}, p.id
        """,
        (session_id,),
    )
    return {"session": _json_value(session["name"]), "records": _rows(cursor)}


def _rollcall_status(cursor, session_id):
    session = _session_exists(cursor, session_id)
    cursor.execute(
        """
        SELECT cp.participant_id, p.name, p.creator_name,
               a.registered_at, r.checked_at,
               (r.id IS NOT NULL) AS is_checked
        FROM card_participants cp
        JOIN participants p ON p.id = cp.participant_id
        LEFT JOIN attendances a
          ON a.card_id = cp.card_id AND a.participant_id = cp.participant_id
         AND a.session_id = %s
        LEFT JOIN rollcalls r
          ON r.card_id = cp.card_id AND r.participant_id = cp.participant_id
         AND r.session_id = %s
        WHERE cp.card_id = %s
        ORDER BY p.name, p.id
        """,
        (session_id, session_id, session["card_id"]),
    )
    return {"session": session["name"], "participants": _rows(cursor)}


def handle_admin_request(method, path, query, body):
    if method == "POST" and path == "/api/admin/participants/sync":
        try:
            return 200, sync_participants()
        except SyncValidationError as error:
            return 422, {
                "message": "Firestoreデータに確認が必要な項目があります。",
                "issues": error.issues,
            }
        except (FirestoreReadError, RuntimeError, ValueError):
            raise APIError(503, "EventIT Firestoreの読み取りに失敗しました。") from None

    with transaction() as connection:
        with connection.cursor() as cursor:
            if method == "GET" and path == "/api/admin/cards":
                return 200, {"cards": _list_cards(cursor)}

            if method == "POST" and path == "/api/admin/cards":
                name = _required_text(body, "name", "カード名")
                event_date = _optional_date(body.get("event_date"), "イベント日")
                status = body.get("status", "active")
                if status not in ("active", "archived"):
                    raise APIError(400, "カード状態が正しくありません。")
                cursor.execute(
                    "INSERT INTO cards (name, event_date, status) VALUES (%s, %s, %s)",
                    (name, event_date, status),
                )
                return 201, {"id": cursor.lastrowid}

            match = re.fullmatch(r"/api/admin/cards/(\d+)", path)
            if match:
                card_id = _positive_id(match.group(1), "カードID")
                if method == "GET":
                    _card_exists(cursor, card_id)
                    cursor.execute(
                        """
                        SELECT c.id, c.name, c.event_date, c.status, c.active_session_id,
                               s.name AS active_session_name, c.created_at, c.updated_at
                        FROM cards c
                        LEFT JOIN sessions s
                          ON s.id = c.active_session_id
                         AND s.card_id = c.id
                         AND c.active_session_card_id = c.id
                        WHERE c.id = %s
                        """,
                        (card_id,),
                    )
                    return 200, {"card": _rows(cursor)[0]}
                if method in ("PUT", "PATCH"):
                    _card_exists(cursor, card_id, lock=True)
                    name = _required_text(body, "name", "カード名")
                    event_date = _optional_date(body.get("event_date"), "イベント日")
                    status = body.get("status", "active")
                    if status not in ("active", "archived"):
                        raise APIError(400, "カード状態が正しくありません。")
                    cursor.execute(
                        "UPDATE cards SET name = %s, event_date = %s, status = %s WHERE id = %s",
                        (name, event_date, status, card_id),
                    )
                    return 200, {"id": card_id}
                if method == "DELETE":
                    _confirmed(body)
                    _card_exists(cursor, card_id, lock=True)
                    cursor.execute(
                        "UPDATE cards SET active_session_card_id = NULL, active_session_id = NULL WHERE id = %s",
                        (card_id,),
                    )
                    cursor.execute("DELETE FROM cards WHERE id = %s", (card_id,))
                    return 200, {"deleted": True}

            match = re.fullmatch(r"/api/admin/cards/(\d+)/active-session", path)
            if match and method == "POST":
                card_id = _positive_id(match.group(1), "カードID")
                card = _card_exists(cursor, card_id, lock=True)
                session_value = body.get("session_id")
                if session_value is None:
                    cursor.execute(
                        "UPDATE cards SET active_session_card_id = NULL, active_session_id = NULL WHERE id = %s",
                        (card_id,),
                    )
                    return 200, {"card_id": card_id, "active_session_id": None}
                session_id = _positive_id(session_value, "セッションID")
                _session_exists(cursor, session_id, card_id, lock=True)
                cursor.execute(
                    "UPDATE cards SET active_session_card_id = %s, active_session_id = %s WHERE id = %s",
                    (card["id"], session_id, card_id),
                )
                return 200, {"card_id": card_id, "active_session_id": session_id}

            if method == "GET" and path == "/api/admin/dashboard":
                card_id = _positive_id(query.get("card_id"), "カードID")
                return 200, _dashboard(cursor, card_id)

            if method == "GET" and path == "/api/admin/participants":
                card_value = query.get("card_id")
                card_id = _positive_id(card_value, "カードID") if card_value else None
                if card_id is not None:
                    _card_exists(cursor, card_id)
                return 200, {"participants": _list_participants(cursor, card_id, query.get("q", "").strip())}

            match = re.fullmatch(r"/api/admin/participants/(\d+)", path)
            if match and method == "GET":
                participant_id = _positive_id(match.group(1), "参加者ID")
                cursor.execute(_participant_select() + " WHERE id = %s", (participant_id,))
                participant_rows = _rows(cursor)
                if not participant_rows:
                    raise APIError(404, "参加者が見つかりません。")
                cursor.execute(
                    """
                    SELECT c.id, c.name, cp.checked_in_at
                    FROM card_participants cp JOIN cards c ON c.id = cp.card_id
                    WHERE cp.participant_id = %s ORDER BY c.event_date DESC, c.id DESC
                    """,
                    (participant_id,),
                )
                return 200, {"participant": participant_rows[0], "cards": _rows(cursor)}

            if method == "POST" and path == "/api/admin/card-participants":
                card_id = _positive_id(body.get("card_id"), "カードID")
                _card_exists(cursor, card_id, lock=True)
                participant_ids = body.get("participant_ids")
                if not isinstance(participant_ids, list) or not participant_ids:
                    raise APIError(400, "参加者を選択してください。")
                parsed_ids = sorted({_positive_id(value, "参加者ID") for value in participant_ids})
                placeholders = ",".join(["%s"] * len(parsed_ids))
                cursor.execute(
                    f"SELECT id FROM participants WHERE id IN ({placeholders})",
                    parsed_ids,
                )
                existing_ids = {row["id"] for row in cursor.fetchall()}
                if existing_ids != set(parsed_ids):
                    raise APIError(404, "参加者が見つかりません。")
                cursor.executemany(
                    "INSERT IGNORE INTO card_participants (card_id, participant_id) VALUES (%s, %s)",
                    [(card_id, participant_id) for participant_id in parsed_ids],
                )
                return 200, {"assigned": cursor.rowcount}

            if method == "GET" and path == "/api/admin/card-participants":
                card_id = _positive_id(query.get("card_id"), "カードID")
                return 200, {"participants": _list_card_participants(cursor, card_id)}

            match = re.fullmatch(r"/api/admin/card-participants/(\d+)", path)
            if match and method == "DELETE":
                association_id = _positive_id(match.group(1), "関連ID")
                _confirmed(body)
                cursor.execute("DELETE FROM card_participants WHERE id = %s", (association_id,))
                if cursor.rowcount == 0:
                    raise APIError(404, "カード参加者の関連が見つかりません。")
                return 200, {"deleted": True}

            if method == "GET" and path == "/api/admin/sessions":
                card_id = _positive_id(query.get("card_id"), "カードID")
                return 200, {"sessions": _list_sessions(cursor, card_id)}

            if method == "POST" and path == "/api/admin/sessions":
                card_id = _positive_id(body.get("card_id"), "カードID")
                _card_exists(cursor, card_id, lock=True)
                name = _required_text(body, "name", "セッション名")
                starts_at = _optional_datetime(body.get("starts_at"), "開始日時")
                ends_at = _optional_datetime(body.get("ends_at"), "終了日時")
                if starts_at and ends_at and ends_at < starts_at:
                    raise APIError(400, "終了日時は開始日時以降にしてください。")
                status = body.get("status", "scheduled")
                if status not in ("scheduled", "active", "completed"):
                    raise APIError(400, "セッション状態が正しくありません。")
                cursor.execute(
                    "INSERT INTO sessions (card_id, name, starts_at, ends_at, status) VALUES (%s, %s, %s, %s, %s)",
                    (card_id, name, starts_at, ends_at, status),
                )
                return 201, {"id": cursor.lastrowid, "card_id": card_id}

            match = re.fullmatch(r"/api/admin/sessions/(\d+)", path)
            if match:
                session_id = _positive_id(match.group(1), "セッションID")
                if method == "GET":
                    session = _session_exists(cursor, session_id)
                    return 200, {"session": {key: _json_value(value) for key, value in session.items()}}
                if method in ("PUT", "PATCH"):
                    session = _session_exists(cursor, session_id, lock=True)
                    name = _required_text(body, "name", "セッション名")
                    starts_at = _optional_datetime(body.get("starts_at"), "開始日時")
                    ends_at = _optional_datetime(body.get("ends_at"), "終了日時")
                    if starts_at and ends_at and ends_at < starts_at:
                        raise APIError(400, "終了日時は開始日時以降にしてください。")
                    status = body.get("status", "scheduled")
                    if status not in ("scheduled", "active", "completed"):
                        raise APIError(400, "セッション状態が正しくありません。")
                    cursor.execute(
                        "UPDATE sessions SET name = %s, starts_at = %s, ends_at = %s, status = %s WHERE id = %s",
                        (name, starts_at, ends_at, status, session_id),
                    )
                    return 200, {"id": session_id, "card_id": session["card_id"]}
                if method == "DELETE":
                    _confirmed(body)
                    session = _session_exists(cursor, session_id, lock=True)
                    cursor.execute(
                        """
                        UPDATE cards SET active_session_card_id = NULL, active_session_id = NULL
                        WHERE id = %s AND active_session_id = %s
                        """,
                        (session["card_id"], session_id),
                    )
                    cursor.execute("DELETE FROM sessions WHERE id = %s", (session_id,))
                    return 200, {"deleted": True}

            if method == "GET" and path == "/api/admin/attendances":
                session_id = _positive_id(query.get("session_id"), "セッションID")
                return 200, _list_attendance(cursor, session_id, "attendances")

            if method == "GET" and path == "/api/admin/attendance-detail":
                session_id = _positive_id(query.get("session_id"), "セッションID")
                participant_id = _positive_id(query.get("participant_id"), "参加者ID")
                session = _session_exists(cursor, session_id)
                cursor.execute(
                    """
                    SELECT a.participant_id, a.card_id, a.session_id, a.attendance_order,
                           a.registered_at, p.name, p.creator_name, c.name AS card_name,
                           s.name AS session_name
                    FROM attendances a
                    JOIN participants p ON p.id = a.participant_id
                    JOIN cards c ON c.id = a.card_id
                    JOIN sessions s ON s.id = a.session_id
                    WHERE a.session_id = %s AND a.participant_id = %s
                    """,
                    (session_id, participant_id),
                )
                attendance = cursor.fetchone()
                if not attendance or attendance["card_id"] != session["card_id"]:
                    raise APIError(404, "集合情報が見つかりません。")
                return 200, {"attendance": {key: _json_value(value) for key, value in attendance.items()}}

            if method == "GET" and path == "/api/admin/rollcalls":
                session_id = _positive_id(query.get("session_id"), "セッションID")
                return 200, _rollcall_status(cursor, session_id)

            if method == "GET" and path == "/api/admin/qrs":
                card_id = _positive_id(query.get("card_id"), "カードID")
                session_id = _positive_id(query.get("session_id"), "セッションID")
                _session_exists(cursor, session_id, card_id)
                cursor.execute(
                    """
                    SELECT q.id, q.card_id, q.participant_id, q.session_id, q.expires_at,
                           q.is_active, q.issued_at, p.name
                    FROM qrs q JOIN participants p ON p.id = q.participant_id
                    WHERE q.card_id = %s AND q.session_id = %s
                    ORDER BY p.name, p.id
                    """,
                    (card_id, session_id),
                )
                return 200, {"qrs": _rows(cursor)}

            if method == "POST" and path == "/api/admin/qrs/issue":
                card_id = _positive_id(body.get("card_id"), "カードID")
                participant_id = _positive_id(body.get("participant_id"), "参加者ID")
                session_id = _positive_id(body.get("session_id"), "セッションID")
                card = _card_exists(cursor, card_id, lock=True)
                if card["active_session_id"] != session_id:
                    raise APIError(409, "イベントで有効なセッションを選択してください。")
                session = _session_exists(cursor, session_id, card_id, lock=True)
                if not session["ends_at"]:
                    raise APIError(409, "セッション終了日時がないためQRを発行できません。")
                expires_at = session["ends_at"]
                if expires_at.tzinfo is not None:
                    expires_at = expires_at.astimezone(timezone.utc).replace(tzinfo=None)
                now = datetime.now(timezone.utc).replace(tzinfo=None)
                if expires_at <= now:
                    raise APIError(409, "終了済みセッションにはQRを発行できません。")
                cursor.execute(
                    "SELECT id FROM card_participants WHERE card_id = %s AND participant_id = %s FOR UPDATE",
                    (card_id, participant_id),
                )
                if not cursor.fetchone():
                    raise APIError(409, "参加者をこのカードに割り当ててください。")

                token, digest = create_token()
                base_url = os.environ.get("PUBLIC_BASE_URL", "").rstrip("/")
                parsed_base = urlparse(base_url)
                if (
                    not parsed_base.netloc
                    or parsed_base.scheme not in ("http", "https")
                    or parsed_base.username
                    or parsed_base.password
                    or parsed_base.query
                    or parsed_base.fragment
                    or parsed_base.path
                ):
                    raise APIError(503, "公開URLが設定されていません。")
                if parsed_base.scheme != "https" and parsed_base.hostname not in ("localhost", "127.0.0.1"):
                    raise APIError(503, "公開URLにはHTTPSが必要です。")
                public_url = f"{base_url}/html/home/qr-entry.html?token={quote(token, safe='')}"

                cursor.execute(
                    """
                    SELECT id FROM qrs
                    WHERE card_id = %s AND participant_id = %s AND session_id = %s
                    FOR UPDATE
                    """,
                    (card_id, participant_id, session_id),
                )
                existing_qr = cursor.fetchone()
                if existing_qr:
                    qr_id = existing_qr["id"]
                    cursor.execute(
                        """
                        UPDATE qrs SET token_hash = %s, expires_at = %s, is_active = 1, issued_at = %s
                        WHERE id = %s
                        """,
                        (digest, expires_at, now, qr_id),
                    )
                else:
                    cursor.execute(
                        """
                        INSERT INTO qrs (
                            card_id, participant_id, session_id, token_hash, expires_at, is_active, issued_at
                        ) VALUES (%s, %s, %s, %s, %s, 1, %s)
                        """,
                        (card_id, participant_id, session_id, digest, expires_at, now),
                    )
                    qr_id = cursor.lastrowid
                return 201, {
                    "id": qr_id,
                    "url": public_url,
                    "image": create_qr_data_url(public_url),
                    "expires_at": _json_value(expires_at),
                }

            match = re.fullmatch(r"/api/admin/qrs/(\d+)/revoke", path)
            if match and method == "POST":
                qr_id = _positive_id(match.group(1), "QR ID")
                cursor.execute("SELECT id FROM qrs WHERE id = %s FOR UPDATE", (qr_id,))
                if not cursor.fetchone():
                    raise APIError(404, "QRコードが見つかりません。")
                cursor.execute("UPDATE qrs SET is_active = 0 WHERE id = %s", (qr_id,))
                return 200, {"revoked": True}

        raise APIError(404, "APIが見つかりません。")
