document.addEventListener("DOMContentLoaded", () => {
    const cardSelector = document.getElementById("qr-card-selector");
    const sessionSelector = document.getElementById("qr-session-selector");
    const rows = document.getElementById("qr-participant-rows");
    const status = document.getElementById("qr-list-status");
    const search = document.getElementById("participant-search");
    if (!cardSelector || !sessionSelector || !rows || !status) return;

    let participants = [];
    let qrsByParticipant = new Map();
    const requestedCardId = sessionStorage.getItem("eventit_selected_card_id");

    function cell(text, className) {
        const node = document.createElement("td");
        node.className = className || "qr-table-cell";
        node.textContent = text || "—";
        return node;
    }

    async function loadParticipants() {
        const cardId = cardSelector.value;
        const sessionId = sessionSelector.value;
        rows.replaceChildren();
        if (!cardId || !sessionId) {
            status.textContent = "カードに割り当て済みの有効セッションがありません。セッション管理から設定してください。";
            return;
        }

        status.textContent = "参加者を読み込んでいます。";
        try {
            const [participantResult, qrResult] = await Promise.all([
                window.eventITAdminApi.get(`/api/admin/card-participants?card_id=${encodeURIComponent(cardId)}`),
                window.eventITAdminApi.get(
                    `/api/admin/qrs?card_id=${encodeURIComponent(cardId)}&session_id=${encodeURIComponent(sessionId)}`
                )
            ]);
            participants = participantResult.participants;
            qrsByParticipant = new Map(qrResult.qrs.map(qr => [String(qr.participant_id), qr]));
            renderRows();
            status.textContent = `${participants.length}名の参加者を表示しています。`;
        } catch (error) {
            status.textContent = error.message || "参加者を読み込めませんでした。";
        }
    }

    function renderRows() {
        const query = search.value.trim().toLocaleLowerCase("ja");
        rows.replaceChildren();
        const filtered = participants.filter(participant =>
            `${participant.name || ""} ${participant.creator_name || ""} ${participant.x_username || ""}`
                .toLocaleLowerCase("ja").includes(query)
        );
        if (!filtered.length) {
            const row = document.createElement("tr");
            const empty = cell("該当する参加者がいません。");
            empty.colSpan = 4;
            row.append(empty);
            rows.append(row);
            return;
        }

        filtered.forEach(participant => {
            const qr = qrsByParticipant.get(String(participant.participant_id));
            const isUsable = qr && qr.is_active && new Date(qr.expires_at) > new Date();
            const row = document.createElement("tr");
            row.className = "qr-data-row";
            row.append(cell(participant.name, "qr-table-cell qr-name-cell"));
            row.append(cell(participant.x_username));
            row.append(cell(
                isUsable ? `発行済み（期限 ${new Date(qr.expires_at).toLocaleString("ja-JP")}）`
                    : qr ? "無効または期限切れ" : "未発行",
                "qr-table-cell qr-status-cell"
            ));

            const actions = document.createElement("td");
            actions.className = "qr-table-cell qr-row-actions";
            const issue = document.createElement("button");
            issue.type = "button";
            issue.className = "qr-button qr-button-primary";
            issue.textContent = qr && qr.is_active ? "再発行" : "QR発行";
            issue.addEventListener("click", async () => {
                issue.disabled = true;
                status.textContent = `${participant.name}さんのQRを発行しています。`;
                try {
                    const result = await window.eventITAdminApi.send("/api/admin/qrs/issue", "POST", {
                        card_id: cardSelector.value,
                        participant_id: participant.participant_id,
                        session_id: sessionSelector.value
                    });
                    sessionStorage.setItem("eventit_last_issued_qr", JSON.stringify({
                        ...result,
                        participant_name: participant.name,
                        card_name: cardSelector.options[cardSelector.selectedIndex].text,
                        session_name: sessionSelector.options[sessionSelector.selectedIndex].text
                    }));
                    window.location.href = "./qrhixyouzi.html";
                } catch (error) {
                    status.textContent = error.message || "QRを発行できませんでした。";
                    issue.disabled = false;
                }
            });
            actions.append(issue);
            if (qr && qr.is_active) {
                const revoke = document.createElement("button");
                revoke.type = "button";
                revoke.className = "qr-button qr-button-danger";
                revoke.textContent = "無効化";
                revoke.addEventListener("click", async () => {
                    if (!window.confirm(`${participant.name}さんのQRを無効化しますか？`)) return;
                    revoke.disabled = true;
                    try {
                        await window.eventITAdminApi.send(`/api/admin/qrs/${encodeURIComponent(qr.id)}/revoke`, "POST", {});
                        await loadParticipants();
                    } catch (error) {
                        status.textContent = error.message || "QRを無効化できませんでした。";
                        revoke.disabled = false;
                    }
                });
                actions.append(revoke);
            }
            row.append(actions);
            rows.append(row);
        });
    }

    async function loadCard(cardId) {
        sessionStorage.setItem("eventit_selected_card_id", cardId);
        sessionSelector.replaceChildren();
        rows.replaceChildren();
        try {
            const result = await window.eventITAdminApi.get(
                `/api/admin/sessions?card_id=${encodeURIComponent(cardId)}`
            );
            const active = result.sessions.filter(session => session.is_active);
            if (!active.length) {
                sessionSelector.add(new Option("有効セッションなし", ""));
                sessionSelector.disabled = true;
                await loadParticipants();
                return;
            }
            sessionSelector.disabled = false;
            active.forEach(session => sessionSelector.add(new Option(session.name, session.id)));
            await loadParticipants();
        } catch (error) {
            status.textContent = error.message || "セッションを読み込めませんでした。";
        }
    }

    async function initialize() {
        try {
            const result = await window.eventITAdminApi.get("/api/admin/cards");
            if (!result.cards.length) {
                cardSelector.add(new Option("カードがありません", ""));
                cardSelector.disabled = true;
                status.textContent = "カード管理からイベントカードを作成してください。";
                return;
            }
            result.cards.forEach(card => cardSelector.add(new Option(card.name, card.id)));
            cardSelector.value = result.cards.some(card => String(card.id) === requestedCardId)
                ? requestedCardId
                : String(result.cards[0].id);
            cardSelector.addEventListener("change", () => loadCard(cardSelector.value));
            sessionSelector.addEventListener("change", loadParticipants);
            search.addEventListener("input", renderRows);
            await loadCard(cardSelector.value);
        } catch (error) {
            status.textContent = error.message || "カード一覧を読み込めませんでした。";
        }
    }

    initialize();
});
