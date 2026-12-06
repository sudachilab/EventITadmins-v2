document.addEventListener("DOMContentLoaded", async () => {
    const status = document.getElementById("participant-detail-status");
    const participantId = new URLSearchParams(location.search).get("id");
    if (!status) return;
    if (!participantId) {
        status.textContent = "参加者IDがURLにありません。";
        return;
    }

    try {
        const result = await window.eventITAdminApi.get(
            `/api/admin/participants/${encodeURIComponent(participantId)}`
        );
        const participant = result.participant;
        const fields = {
            "participant-title": participant.name || "参加者詳細",
            "participant-creator": participant.creator_name,
            "participant-x": participant.x_username,
            "participant-age": participant.age,
            "participant-prefecture": participant.prefecture,
            "participant-message": participant.message,
            "participant-question": participant.question,
            "participant-synced": participant.synced_at
                ? new Date(participant.synced_at).toLocaleString("ja-JP")
                : "未同期"
        };
        Object.entries(fields).forEach(([id, value]) => {
            document.getElementById(id).textContent =
                value === null || value === undefined || value === "" ? "—" : String(value);
        });

        const cards = document.getElementById("participant-cards");
        cards.replaceChildren();
        result.cards.forEach(card => {
            const item = document.createElement("li");
            item.textContent = `${card.name}${card.checked_in_at ? "（受付済み）" : ""}`;
            cards.append(item);
        });
        if (!result.cards.length) {
            const item = document.createElement("li");
            item.textContent = "イベントカードへの割当はありません。";
            cards.append(item);
        }
        status.textContent = "参加者情報を表示しています。";
    } catch (error) {
        status.textContent = error.message || "参加者情報を読み込めませんでした。";
    }
});
