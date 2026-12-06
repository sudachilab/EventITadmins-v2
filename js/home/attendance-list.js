document.addEventListener("DOMContentLoaded", () => {
    const cardSelector = document.getElementById("attendance-card-selector");
    const sessionSelector = document.getElementById("attendance-session-selector");
    const rows = document.getElementById("attendance-rows");
    const status = document.getElementById("attendance-status");
    const count = document.getElementById("attendance-count");
    const exportButton = document.getElementById("export-attendance");
    if (!cardSelector || !sessionSelector || !rows || !status) return;

    let records = [];
    const requestedSessionId = new URLSearchParams(location.search).get("session_id");
    const savedCardId = sessionStorage.getItem("eventit_selected_card_id");

    function showEmpty(message) {
        rows.replaceChildren();
        const row = document.createElement("tr");
        const cell = document.createElement("td");
        cell.colSpan = 4;
        cell.textContent = message;
        row.append(cell);
        rows.append(row);
    }

    async function loadAttendance() {
        if (!sessionSelector.value) {
            records = [];
            count.textContent = "0名";
            showEmpty("セッションを選択してください。");
            return;
        }
        status.textContent = "集合情報を読み込んでいます。";
        try {
            const result = await window.eventITAdminApi.get(
                `/api/admin/attendances?session_id=${encodeURIComponent(sessionSelector.value)}`
            );
            records = result.records;
            rows.replaceChildren();
            records.forEach(record => {
                const row = document.createElement("tr");
                const order = document.createElement("td");
                order.textContent = String(record.attendance_order);
                const name = document.createElement("td");
                name.textContent = record.name || "—";
                const registered = document.createElement("td");
                registered.textContent = record.occurred_at
                    ? new Date(record.occurred_at).toLocaleString("ja-JP")
                    : "—";
                const actions = document.createElement("td");
                const detail = document.createElement("a");
                detail.className = "admin-text-link";
                detail.href = `./attendance-detail.html?session_id=${encodeURIComponent(sessionSelector.value)}&participant_id=${encodeURIComponent(record.participant_id)}`;
                detail.textContent = "詳細";
                actions.append(detail);
                row.append(order, name, registered, actions);
                rows.append(row);
            });
            if (!records.length) showEmpty("このセッションの集合登録はありません。");
            count.textContent = `${records.length}名`;
            status.textContent = "集合登録を表示しています。";
        } catch (error) {
            records = [];
            showEmpty("集合情報を読み込めませんでした。");
            status.textContent = error.message || "集合情報を読み込めませんでした。";
        }
    }

    async function loadSessions(cardId, preferredSessionId) {
        sessionStorage.setItem("eventit_selected_card_id", cardId);
        try {
            const result = await window.eventITAdminApi.get(
                `/api/admin/sessions?card_id=${encodeURIComponent(cardId)}`
            );
            sessionSelector.replaceChildren();
            result.sessions.forEach(session =>
                sessionSelector.add(new Option(session.name, session.id))
            );
            if (preferredSessionId && result.sessions.some(session => String(session.id) === preferredSessionId)) {
                sessionSelector.value = preferredSessionId;
            } else {
                const active = result.sessions.find(session => session.is_active);
                sessionSelector.value = String(active ? active.id : result.sessions[0]?.id || "");
            }
            await loadAttendance();
        } catch (error) {
            status.textContent = error.message || "セッションを読み込めませんでした。";
        }
    }

    exportButton.addEventListener("click", () => {
        const escapeCsv = value => `"${String(value ?? "").replace(/"/g, '""')}"`;
        const lines = [
            ["登録順", "氏名", "登録日時"],
            ...records.map(record => [
                record.attendance_order,
                record.name,
                record.occurred_at
            ])
        ];
        const blob = new Blob(["\uFEFF" + lines.map(line => line.map(escapeCsv).join(",")).join("\r\n")], {
            type: "text/csv;charset=utf-8"
        });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = "attendances.csv";
        anchor.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    });

    async function initialize() {
        try {
            const result = await window.eventITAdminApi.get("/api/admin/cards");
            cardSelector.replaceChildren();
            result.cards.forEach(card => cardSelector.add(new Option(card.name, card.id)));
            if (!result.cards.length) {
                cardSelector.add(new Option("カードがありません", ""));
                cardSelector.disabled = true;
                showEmpty("イベントカードがありません。");
                status.textContent = "カード管理からイベントカードを作成してください。";
                return;
            }
            cardSelector.value = result.cards.some(card => String(card.id) === savedCardId)
                ? savedCardId
                : String(result.cards[0].id);
            cardSelector.addEventListener("change", () => loadSessions(cardSelector.value, null));
            sessionSelector.addEventListener("change", loadAttendance);
            await loadSessions(cardSelector.value, requestedSessionId);
        } catch (error) {
            status.textContent = error.message || "カード一覧を読み込めませんでした。";
        }
    }

    initialize();
});
