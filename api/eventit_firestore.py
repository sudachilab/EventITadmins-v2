import os
from threading import Lock


PROJECT_ID = "eventit-b170f"
COLLECTIONS = ("participants", "creator_auth")
_app = None
_app_lock = Lock()


class FirestoreReadError(Exception):
    pass


def get_client():
    configured_project = os.environ.get("EVENTIT_FIRESTORE_PROJECT_ID", PROJECT_ID)
    if configured_project != PROJECT_ID:
        raise RuntimeError("EventIT Firestoreのプロジェクト設定が許可されていません。")

    global _app
    with _app_lock:
        if _app is None:
            import firebase_admin
            from firebase_admin import credentials, firestore

            try:
                _app = firebase_admin.get_app("eventit-source")
            except ValueError:
                _app = firebase_admin.initialize_app(
                    credentials.ApplicationDefault(),
                    options={"projectId": PROJECT_ID},
                    name="eventit-source",
                )
            return firestore.client(_app)

    from firebase_admin import firestore

    return firestore.client(_app)


def read_source_collection(collection_name):
    if collection_name not in COLLECTIONS:
        raise ValueError("許可されていないFirestoreコレクションです。")

    try:
        from firebase_admin.exceptions import FirebaseError
        from google.api_core.exceptions import GoogleAPICallError
        from google.auth.exceptions import GoogleAuthError
    except ImportError:
        raise FirestoreReadError("EventIT Firestoreの読み取りに失敗しました。") from None
    try:
        client = get_client()
        return [
            {
                "document_id": document.id,
                "document_path": document.reference.path,
                "fields": document.to_dict() or {},
            }
            for document in client.collection(collection_name).stream()
        ]
    except (FirebaseError, GoogleAPICallError, GoogleAuthError):
        raise FirestoreReadError("EventIT Firestoreの読み取りに失敗しました。") from None
