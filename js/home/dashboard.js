document.addEventListener("DOMContentLoaded", () => {
    const selector = document.getElementById("dashboard-card-selector");
    const status = document.getElementById("dashboard-status");
    if (!selector || !status) return;

    const savedCardId = sessionStorage.getItem("eventit_selected_card_id");

    function setStatus(message) {
        status.textContent = message;
    }

    function setCount(valueId, totalId, count, total, progressId) {
        document.getElementById(valueId).textContent = count;
        document.getElementById(totalId).textContent = `/ ${total}名`;
        const ratio = total ? Math.min(100, count / total * 100) : 0;
        const progress = document.getElementById(progressId);
        progress.style.width = `${ratio}%`;
        progress.parentElement.setAttribute("aria-label", `${count}名 / ${total}名`);
    }

    async function loadDashboard(cardId) {
        sessionStorage.setItem("eventit_selected_card_id", cardId);
        setStatus("イベント状況を読み込んでいます。");
        try {
            const [cardsResult, dashboard] = await Promise.all([
                window.eventITAdminApi.get("/api/admin/cards"),
                window.eventITAdminApi.get(`/api/admin/dashboard?card_id=${encodeURIComponent(cardId)}`)
            ]);
            const card = cardsResult.cards.find(item => String(item.id) === String(cardId));
            const total = dashboard.participant_count;
            const activeSession = dashboard.sessions.find(session => session.id === card.active_session_id);
            document.getElementById("dashboard-card-name").textContent = card.name;
            document.getElementById("dashboard-card-detail").textContent = [
                card.event_date || "開催日未設定",
                activeSession ? `有効セッション: ${activeSession.name}` : "有効セッション未設定"
            ].join(" ・ ");
            setCount("dashboard-reception-count", "dashboard-participant-total",
                dashboard.checked_in_count, total, "dashboard-reception-progress");
            setCount("dashboard-attendance-count", "dashboard-attendance-total",
                activeSession ? activeSession.attendance_count : 0, total, "dashboard-attendance-progress");
            setCount("dashboard-rollcall-count", "dashboard-rollcall-total",
                activeSession ? activeSession.rollcall_count : 0, total, "dashboard-rollcall-progress");
            setStatus("管理データを表示しています。");
        } catch (error) {
            setStatus(error.message || "管理データを読み込めませんでした。");
        }
    }

    async function initialize() {
        try {
            const result = await window.eventITAdminApi.get("/api/admin/cards");
            selector.replaceChildren();
            if (!result.cards.length) {
                selector.add(new Option("カードがありません", ""));
                selector.disabled = true;
                setStatus("カード管理からイベントカードを作成してください。");
                return;
            }

            result.cards.forEach(card => selector.add(new Option(card.name, card.id)));
            const savedExists = result.cards.some(card => String(card.id) === savedCardId);
            selector.value = savedExists ? savedCardId : String(result.cards[0].id);
            selector.addEventListener("change", () => loadDashboard(selector.value));
            await loadDashboard(selector.value);
        } catch (error) {
            selector.replaceChildren(new Option("カードを取得できません", ""));
            selector.disabled = true;
            setStatus(error.message || "カード一覧を読み込めませんでした。");
        }
    }

    initialize();
});
