import base64
import hashlib
import io
import secrets


def create_token():
    token = secrets.token_urlsafe(32)
    return token, hashlib.sha256(token.encode("ascii")).digest()


def token_hash(token):
    return hashlib.sha256(token.encode("ascii")).digest()


def create_qr_data_url(url):
    import qrcode

    image = qrcode.make(url)
    output = io.BytesIO()
    image.save(output, format="PNG")
    encoded = base64.b64encode(output.getvalue()).decode("ascii")
    return "data:image/png;base64," + encoded
