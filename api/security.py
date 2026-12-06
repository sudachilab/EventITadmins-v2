import os


DEFAULT_GOOGLE_CLIENT_ID = "548975867692-f7h3775laaudnrqdo8isgi5ljnd9o2df.apps.googleusercontent.com"


class AuthenticationError(Exception):
    def __init__(self, status_code, message):
        super().__init__(message)
        self.status_code = status_code


def verify_google_id_token(token):
    if not isinstance(token, str) or not token.strip():
        raise AuthenticationError(401, "認証が必要です。")
    client_id = os.environ.get("GOOGLE_CLIENT_ID", DEFAULT_GOOGLE_CLIENT_ID)
    if not client_id:
        raise AuthenticationError(503, "認証設定がありません。")

    try:
        from google.auth.exceptions import GoogleAuthError
        from google.auth.transport.requests import Request
        from google.oauth2 import id_token
        from requests.exceptions import RequestException
    except ImportError:
        raise AuthenticationError(503, "認証ライブラリが利用できません。") from None

    try:
        payload = id_token.verify_oauth2_token(token, Request(), audience=client_id)
    except (GoogleAuthError, RequestException, ValueError):
        raise AuthenticationError(401, "認証情報が無効または期限切れです。") from None

    email = payload.get("email")
    if not email or not payload.get("sub") or payload.get("email_verified") is not True:
        raise AuthenticationError(401, "確認済みのGoogleアカウントが必要です。")
    return payload


def verify_admin_bearer(header_value):
    if not header_value or not header_value.startswith("Bearer "):
        raise AuthenticationError(401, "認証が必要です。")

    payload = verify_google_id_token(header_value[7:].strip())
    email = payload["email"]

    allowed_emails = {
        value.strip().casefold()
        for value in os.environ.get("ADMIN_EMAILS", "").split(",")
        if value.strip()
    }
    if not allowed_emails:
        raise AuthenticationError(503, "管理者許可リストが設定されていません。")
    if email.casefold() not in allowed_emails:
        raise AuthenticationError(403, "この操作を行う権限がありません。")

    return {
        "sub": payload["sub"],
        "email": email,
        "name": payload.get("name", ""),
    }
