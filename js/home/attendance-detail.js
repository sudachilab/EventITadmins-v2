document.addEventListener("DOMContentLoaded", async () => {
    const params = new URLSearchParams(location.search);
    const sessionId = params.get("session_id");
    const participantId = params.get("participant_id");
    const status = document.getElementById("attendance-detail-status");
    if (!status) return;
    if (!sessionId || !participantId) {
        status.textContent = "集合情報の識別子がURLにありません。";
        return;
    }

    try {
        const query = new URLSearchParams({ session_id: sessionId, participant_id: participantId });
        const result = await window.eventITAdminApi.get(`/api/admin/attendance-detail?${query}`);
        const attendance = result.attendance;
        const values = {
            "attendance-participant-id": attendance.participant_id,
            "attendance-participant-name": attendance.name,
            "attendance-card-name": attendance.card_name,
            "attendance-session-name": attendance.session_name,
            "attendance-registered-at": attendance.registered_at
                ? new Date(attendance.registered_at).toLocaleString("ja-JP")
                : "—",
            "attendance-order": `${attendance.attendance_order}番目`
        };
        Object.entries(values).forEach(([id, value]) => {
            document.getElementById(id).textContent = String(value ?? "—");
        });
        document.getElementById("attendance-back-link").href =
            `./sixyugou.html?session_id=${encodeURIComponent(sessionId)}`;
        document.getElementById("attendance-rollcall-link").href =
            `./rollcall.html?session_id=${encodeURIComponent(sessionId)}`;
        status.textContent = "集合情報を表示しています。";
    } catch (error) {
        status.textContent = error.message || "集合情報を読み込めませんでした。";
    }
});
