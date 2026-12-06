document.addEventListener("DOMContentLoaded", () => {
    const params = new URLSearchParams(location.search);
    const sessionId = params.get("id");
    const status = document.getElementById("session-detail-status");
    const deleteButton = document.getElementById("delete-session");
    if (!status || !deleteButton) return;

    function formatDate(value) {
        if (!value) return "未設定";
        const date = new Date(value);
        return Number.isNaN(date.getTime()) ? "日時不明" : date.toLocaleString("ja-JP");
    }

    async function initialize() {
        if (!sessionId) {
            status.textContent = "セッションIDがURLにありません。";
            deleteButton.disabled = true;
            return;
        }
        try {
            const result = await window.eventITAdminApi.get(
                `/api/admin/sessions/${encodeURIComponent(sessionId)}`
            );
            const session = result.session;
            const cardsResult = await window.eventITAdminApi.get("/api/admin/cards");
            const card = cardsResult.cards.find(item => item.id === session.card_id);
            const [attendanceResult, rollcallResult] = await Promise.all([
                window.eventITAdminApi.get(`/api/admin/attendances?session_id=${encodeURIComponent(sessionId)}`),
                window.eventITAdminApi.get(`/api/admin/rollcalls?session_id=${encodeURIComponent(sessionId)}`)
            ]);
            const cardId = session.card_id;
            const editUrl = `./session-create.html?mode=edit&session_id=${encodeURIComponent(sessionId)}`;

            document.getElementById("session-title").textContent = session.name;
            document.getElementById("session-card-name").textContent = card ? card.name : "—";
            document.getElementById("session-name").textContent = session.name;
            document.getElementById("session-time").textContent =
                `${formatDate(session.starts_at)} – ${formatDate(session.ends_at)}`;
            document.getElementById("session-state").textContent =
                `${session.status}${card && card.active_session_id === session.id ? " ・イベント内で有効" : ""}`;
            document.getElementById("session-attendance-count").textContent =
                `${attendanceResult.records.length}名`;
            document.getElementById("session-rollcall-count").textContent =
                `${rollcallResult.participants.filter(item => item.is_checked).length}名`;
            document.getElementById("edit-session-link").href = editUrl;
            document.getElementById("attendance-link").href =
                `./sixyugou.html?session_id=${encodeURIComponent(sessionId)}`;
            document.getElementById("rollcall-link").href =
                `./rollcall.html?session_id=${encodeURIComponent(sessionId)}`;
            document.getElementById("session-list-link").href =
                `./session-list.html?card_id=${encodeURIComponent(cardId)}`;
            deleteButton.dataset.cardId = cardId;
            status.textContent = "セッション情報を表示しています。";
        } catch (error) {
            status.textContent = error.message || "セッション情報を読み込めませんでした。";
            deleteButton.disabled = true;
        }
    }

    deleteButton.addEventListener("click", async () => {
        if (!sessionId || !window.confirm("このセッションと関連するQR・集合・点呼データを削除します。続行しますか？")) {
            return;
        }
        deleteButton.disabled = true;
        try {
            await window.eventITAdminApi.send(
                `/api/admin/sessions/${encodeURIComponent(sessionId)}`,
                "DELETE",
                { confirm: true }
            );
            window.location.href = `./session-list.html?card_id=${encodeURIComponent(deleteButton.dataset.cardId)}`;
        } catch (error) {
            status.textContent = error.message || "セッションを削除できませんでした。";
            deleteButton.disabled = false;
        }
    });

    initialize();
});
