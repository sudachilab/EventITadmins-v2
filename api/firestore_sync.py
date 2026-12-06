import hashlib
import json
import math
from datetime import datetime, timezone

from database import transaction
from eventit_firestore import read_source_collection


PARTICIPANT_FIELDS = (
    "creatorName",
    "Xusername",
    "age",
    "prefecture",
    "authCode",
    "message",
    "privacyAgree",
    "privacyAgreed",
    "createdAt",
    "name",
    "question",
)
CREATOR_AUTH_FIELDS = ("authCode", "creatorName", "expiresAt", "used")
class SyncValidationError(Exception):
    def __init__(self, issues):
        super().__init__("Firestore同期データに確認が必要な項目があります。")
        self.issues = issues


def _record_ref(document_path):
    return hashlib.sha256(document_path.encode("utf-8")).hexdigest()[:16]


def _json_value(value):
    if isinstance(value, datetime):
        return value.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")
    if value is None or isinstance(value, (str, bool, int)):
        return value
    if isinstance(value, float) and math.isfinite(value):
        return value
    if isinstance(value, list):
        return [_json_value(item) for item in value]
    if isinstance(value, dict):
        return {str(key): _json_value(item) for key, item in value.items()}
    raise ValueError("unsupported_firestore_value")


def _mysql_datetime(value):
    if value.tzinfo is None:
        raise ValueError("timestamp_timezone_missing")
    return value.astimezone(timezone.utc).replace(tzinfo=None)


def _validate_required(record, required_fields, string_fields, timestamp_fields=(), bool_fields=()):
    fields = record["fields"]
    issues = []
    nullable_fields = {"Xusername", "prefecture", "message", "question", "age"}
    for field in required_fields:
        if field not in fields:
            issues.append({"record": _record_ref(record["document_path"]), "field": field, "code": "missing_field"})
            continue
        value = fields[field]
        if value is None and field in nullable_fields:
            continue
        if field in string_fields and not isinstance(value, str):
            issues.append({"record": _record_ref(record["document_path"]), "field": field, "code": "invalid_type"})
        elif field in timestamp_fields and (
            not isinstance(value, datetime) or value.tzinfo is None
        ):
            issues.append({"record": _record_ref(record["document_path"]), "field": field, "code": "invalid_type"})
        elif field in bool_fields and not isinstance(value, bool):
            issues.append({"record": _record_ref(record["document_path"]), "field": field, "code": "invalid_type"})
        elif field == "age" and value is not None and (
            isinstance(value, bool) or not isinstance(value, (str, int, float))
        ):
            issues.append({"record": _record_ref(record["document_path"]), "field": field, "code": "invalid_type"})
        elif field in ("Xusername", "prefecture", "message", "question") and not isinstance(value, str):
            issues.append({"record": _record_ref(record["document_path"]), "field": field, "code": "invalid_type"})
    try:
        _json_value(fields)
    except (TypeError, ValueError):
        issues.append({"record": _record_ref(record["document_path"]), "field": None, "code": "unsupported_value"})
    return issues


def _validate_records(participants, creator_auth):
    issues = []
    for record in participants:
        issues.extend(
            _validate_required(
                record,
                PARTICIPANT_FIELDS,
                {"creatorName", "authCode", "name"},
                timestamp_fields={"createdAt"},
                bool_fields={"privacyAgree", "privacyAgreed"},
            )
        )
    for record in creator_auth:
        issues.extend(
            _validate_required(
                record,
                CREATOR_AUTH_FIELDS,
                {"authCode", "creatorName"},
                timestamp_fields={"expiresAt"},
                bool_fields={"used"},
            )
        )

    creator_records_by_code = {}
    for record in creator_auth:
        fields = record["fields"]
        code = fields.get("authCode")
        if isinstance(code, str):
            creator_records_by_code.setdefault(code, []).append(record)

    for code, records in creator_records_by_code.items():
        if len(records) > 1:
            for record in records:
                issues.append(
                    {
                        "record": _record_ref(record["document_path"]),
                        "field": "authCode",
                        "code": "duplicate_creator_auth_code",
                    }
                )

    now = datetime.now(timezone.utc)
    for record in participants:
        fields = record["fields"]
        code = fields.get("authCode")
        matches = creator_records_by_code.get(code, []) if isinstance(code, str) else []
        if len(matches) == 0:
            issues.append(
                {
                    "record": _record_ref(record["document_path"]),
                    "field": "authCode",
                    "code": "creator_auth_not_found",
                }
            )
        elif len(matches) > 1:
            issues.append(
                {
                    "record": _record_ref(record["document_path"]),
                    "field": "authCode",
                    "code": "multiple_creator_auth_matches",
                }
            )
        elif isinstance(matches[0]["fields"].get("expiresAt"), datetime):
            expiry = matches[0]["fields"]["expiresAt"]
            if expiry.tzinfo is None:
                issues.append(
                    {
                        "record": _record_ref(record["document_path"]),
                        "field": "expiresAt",
                        "code": "invalid_type",
                    }
                )
            elif expiry <= now:
                issues.append(
                    {
                        "record": _record_ref(record["document_path"]),
                        "field": "expiresAt",
                        "code": "creator_auth_expired",
                    }
                )

    if issues:
        raise SyncValidationError(issues)
    return creator_records_by_code


def _source_payload(fields):
    return json.dumps(_json_value(fields), ensure_ascii=False, separators=(",", ":"), allow_nan=False)


def sync_participants():
    source_participants = read_source_collection("participants")
    source_creator_auth = read_source_collection("creator_auth")
    _validate_records(source_participants, source_creator_auth)
    synced_at = datetime.now(timezone.utc).replace(tzinfo=None)

    with transaction() as connection:
        with connection.cursor() as cursor:
            for record in source_creator_auth:
                fields = record["fields"]
                cursor.execute(
                    """
                    INSERT INTO creator_auth (auth_code, creator_name, expires_at, used, synced_at)
                    VALUES (%s, %s, %s, %s, %s)
                    ON DUPLICATE KEY UPDATE
                        creator_name = VALUES(creator_name),
                        expires_at = VALUES(expires_at),
                        used = VALUES(used),
                        synced_at = VALUES(synced_at)
                    """,
                    (
                        fields["authCode"],
                        fields["creatorName"],
                        _mysql_datetime(fields["expiresAt"]),
                        int(fields["used"]),
                        synced_at,
                    ),
                )

            for record in source_participants:
                fields = record["fields"]
                cursor.execute(
                    """
                    INSERT INTO participants (
                        source_document_id, source_document_key, creator_name, x_username,
                        age, prefecture, auth_code, message, privacy_agree, privacy_agreed,
                        source_created_at, name, question, source_payload, synced_at
                    )
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                    ON DUPLICATE KEY UPDATE
                        creator_name = VALUES(creator_name),
                        x_username = VALUES(x_username),
                        age = VALUES(age),
                        prefecture = VALUES(prefecture),
                        auth_code = VALUES(auth_code),
                        message = VALUES(message),
                        privacy_agree = VALUES(privacy_agree),
                        privacy_agreed = VALUES(privacy_agreed),
                        source_created_at = VALUES(source_created_at),
                        name = VALUES(name),
                        question = VALUES(question),
                        source_payload = VALUES(source_payload),
                        synced_at = VALUES(synced_at)
                    """,
                    (
                        record["document_id"],
                        hashlib.sha256(record["document_path"].encode("utf-8")).digest(),
                        fields["creatorName"],
                        fields["Xusername"],
                        json.dumps(_json_value(fields["age"]), ensure_ascii=False, allow_nan=False),
                        fields["prefecture"],
                        fields["authCode"],
                        fields["message"],
                        json.dumps(fields["privacyAgree"]),
                        json.dumps(fields["privacyAgreed"]),
                        _mysql_datetime(fields["createdAt"]),
                        fields["name"],
                        fields["question"],
                        _source_payload(fields),
                        synced_at,
                    ),
                )

    return {
        "participants_synced": len(source_participants),
        "creator_auth_synced": len(source_creator_auth),
        "synced_at": synced_at.isoformat() + "Z",
    }
