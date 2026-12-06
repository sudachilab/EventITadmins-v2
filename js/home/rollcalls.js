document.addEventListener("DOMContentLoaded", () => {
    const cardSelector = document.getElementById("rollcall-card-selector");
    const sessionSelector = document.getElementById("rollcall-session-selector");
    const rows = document.getElementById("rollcall-rows");
    const status = document.getElementById("rollcall-status");
    const count = document.getElementById("rollcall-count");
    if (!cardSelector || !sessionSelector || !rows || !status) return;

    const requestedSessionId = new URLSearchParams(location.search).get("session_id");
    const savedCardId = sessionStorage.getItem("eventit_selected_card_id");

    async function loadRollcalls() {
        rows.replaceChildren();
        if (!sessionSelector.value) {
            count.textContent = "点呼済み 0名";
            status.textContent = "セッションを選択してください。";
            return;
        }
        status.textContent = "点呼状況を読み込んでいます。";
        try {
            const result = await window.eventITAdminApi.get(
                `/api/admin/rollcalls?session_id=${encodeURIComponent(sessionSelector.value)}`
            );
            let checkedCount = 0;
            result.participants.forEach(participant => {
                if (participant.is_checked) checkedCount++;
                const row = document.createElement("tr");
                const name = document.createElement("td");
                name.textContent = participant.name || "—";
                const attendance = document.createElement("td");
                attendance.textContent = participant.registered_at
                    ? new Date(participant.registered_at).toLocaleString("ja-JP")
                    : "集合未登録";
                const checked = document.createElement("td");
                checked.textContent = participant.checked_at
                    ? new Date(participant.checked_at).toLocaleString("ja-JP")
                    : "—";
                const state = document.createElement("td");
                state.textContent = participant.is_checked ? "点呼済み" : "未点呼";
                row.append(name, attendance, checked, state);
                rows.append(row);
            });
            if (!result.participants.length) {
                const row = document.createElement("tr");
                const cell = document.createElement("td");
                cell.colSpan = 4;
                cell.textContent = "このイベントカードに参加者が割り当てられていません。";
                row.append(cell);
                rows.append(row);
            }
            count.textContent = `点呼済み ${checkedCount}名 / ${result.participants.length}名`;
            status.textContent = "点呼状況を表示しています。点呼登録はQRコードのURLアクセスで行います。";
        } catch (error) {
            status.textContent = error.message || "点呼状況を読み込めませんでした。";
        }
    }

    async function loadSessions(cardId, preferredSessionId) {
        sessionStorage.setItem("eventit_selected_card_id", cardId);
        try {
            const result = await window.eventITAdminApi.get(
                `/api/admin/sessions?card_id=${encodeURIComponent(cardId)}`
            );
            sessionSelector.replaceChildren();
            result.sessions.forEach(session => sessionSelector.add(new Option(session.name, session.id)));
            if (preferredSessionId && result.sessions.some(session => String(session.id) === preferredSessionId)) {
                sessionSelector.value = preferredSessionId;
            } else {
                const active = result.sessions.find(session => session.is_active);
                sessionSelector.value = String(active ? active.id : result.sessions[0]?.id || "");
            }
            await loadRollcalls();
        } catch (error) {
            status.textContent = error.message || "セッションを読み込めませんでした。";
        }
    }

    async function initialize() {
        try {
            const result = await window.eventITAdminApi.get("/api/admin/cards");
            result.cards.forEach(card => cardSelector.add(new Option(card.name, card.id)));
            if (!result.cards.length) {
                cardSelector.add(new Option("カードがありません", ""));
                cardSelector.disabled = true;
                status.textContent = "イベントカードがありません。";
                return;
            }
            cardSelector.value = result.cards.some(card => String(card.id) === savedCardId)
                ? savedCardId
                : String(result.cards[0].id);
            cardSelector.addEventListener("change", () => loadSessions(cardSelector.value, null));
            sessionSelector.addEventListener("change", loadRollcalls);
            await loadSessions(cardSelector.value, requestedSessionId);
        } catch (error) {
            status.textContent = error.message || "カード一覧を読み込めませんでした。";
        }
    }

    initialize();
});
