from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import json
import os
import re
from urllib.parse import parse_qs, urlsplit

import pymysql

from management_api import APIError, handle_admin_request
from public_qr_api import preview_qr, process_qr
from security import AuthenticationError, verify_admin_bearer, verify_google_id_token


PROJECT_ROOT = Path("/app/project")
INDEX_REL_PATH = "html/home/index.html"
QR_ROUTE = re.compile(r"^/api/public/qr/([^/]+)$")
MAX_BODY_SIZE = 65536

os.chdir(PROJECT_ROOT)


def upsert_google_account(user_info):
    connection = pymysql.connect(
        host=os.environ.get("DB_HOST", "db"),
        port=int(os.environ.get("DB_PORT", "3306")),
        user=os.environ.get("DB_USER", "root"),
        password=os.environ.get("DB_PASSWORD", ""),
        database=os.environ.get("DB_NAME", "eventit_admins"),
        charset="utf8mb4",
        autocommit=True,
    )
    try:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                INSERT INTO google_accounts (google_sub, email, name, picture)
                VALUES (%s, %s, %s, %s)
                ON DUPLICATE KEY UPDATE
                    email = VALUES(email),
                    name = VALUES(name),
                    picture = VALUES(picture)
                """,
                (
                    user_info.get("sub"),
                    user_info.get("email"),
                    user_info.get("name"),
                    user_info.get("picture"),
                ),
            )
    finally:
        connection.close()


class AppHandler(SimpleHTTPRequestHandler):
    def log_message(self, format_string, *args):
        path = urlsplit(self.path).path
        if path.startswith("/api/public/qr/"):
            path = "/api/public/qr/[redacted]"
        super().log_message("%s %s", self.command, path)

    def _send_json(self, status_code, body):
        raw = json.dumps(body, ensure_ascii=False).encode("utf-8")
        self.send_response(status_code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(raw)

    def _read_json(self):
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            raise APIError(400, "リクエスト形式が正しくありません。") from None
        if length < 0 or length > MAX_BODY_SIZE:
            raise APIError(413, "リクエストサイズが上限を超えています。")
        raw = self.rfile.read(length)
        if not raw:
            return {}
        try:
            body = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            raise APIError(400, "JSON形式が正しくありません。") from None
        if not isinstance(body, dict):
            raise APIError(400, "リクエスト形式が正しくありません。")
        return body

    def _send_api_error(self, error):
        self._send_json(error.status_code, {"message": str(error)})

    def _handle_admin(self, method, path, query, body):
        try:
            verify_admin_bearer(self.headers.get("Authorization"))
            status, response = handle_admin_request(method, path, query, body)
            self._send_json(status, response)
        except (AuthenticationError, APIError) as error:
            self._send_api_error(error)
        except pymysql.MySQLError:
            self._send_json(503, {"message": "データベースを利用できません。"})

    def do_GET(self):
        parsed = urlsplit(self.path)
        if parsed.path in ("", "/"):
            target = PROJECT_ROOT / INDEX_REL_PATH
            if target.is_file():
                data = target.read_bytes()
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(data)))
                self.send_header("Referrer-Policy", "no-referrer")
                self.end_headers()
                self.wfile.write(data)
                return

        match = QR_ROUTE.fullmatch(parsed.path)
        if match:
            try:
                self._send_json(200, preview_qr(match.group(1)))
            except APIError as error:
                self._send_api_error(error)
            except pymysql.MySQLError:
                self._send_json(503, {"message": "データベースを利用できません。"})
            return

        if parsed.path.startswith("/api/admin/"):
            query = {
                key: values[-1]
                for key, values in parse_qs(parsed.query, keep_blank_values=True).items()
            }
            self._handle_admin("GET", parsed.path, query, {})
            return

        return super().do_GET()

    def do_POST(self):
        parsed = urlsplit(self.path)
        try:
            body = self._read_json()
        except APIError as error:
            self._send_api_error(error)
            return

        if parsed.path == "/api/auth/google":
            credential = body.get("credential")
            try:
                user_info = verify_google_id_token(credential)
                upsert_google_account(user_info)
            except AuthenticationError as error:
                self._send_api_error(error)
            except pymysql.MySQLError:
                self._send_json(503, {"message": "アカウント情報を保存できません。"})
            else:
                self._send_json(
                    200,
                    {
                        "status": "ok",
                        "user": {
                            "email": user_info.get("email"),
                            "name": user_info.get("name"),
                        },
                    },
                )
            return

        match = QR_ROUTE.fullmatch(parsed.path)
        if match:
            try:
                self._send_json(200, process_qr(match.group(1), body.get("request_id")))
            except APIError as error:
                self._send_api_error(error)
            except pymysql.MySQLError:
                self._send_json(503, {"message": "登録処理を完了できません。"})
            return

        if parsed.path.startswith("/api/admin/"):
            self._handle_admin("POST", parsed.path, {}, body)
            return
        self._send_json(404, {"message": "APIが見つかりません。"})

    def _handle_admin_method(self, method):
        parsed = urlsplit(self.path)
        try:
            body = self._read_json() if method in ("PUT", "PATCH", "DELETE") else {}
        except APIError as error:
            self._send_api_error(error)
            return
        self._handle_admin(method, parsed.path, {}, body)

    def do_PUT(self):
        self._handle_admin_method("PUT")

    def do_PATCH(self):
        self._handle_admin_method("PATCH")

    def do_DELETE(self):
        self._handle_admin_method("DELETE")


if __name__ == "__main__":
    server = ThreadingHTTPServer(("0.0.0.0", 8000), AppHandler)
    server.serve_forever()
