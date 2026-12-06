document.addEventListener("DOMContentLoaded", () => {
    const selector = document.getElementById("session-card-selector");
    const rows = document.getElementById("session-rows");
    const status = document.getElementById("session-list-status");
    const count = document.getElementById("session-count");
    const createLink = document.getElementById("create-session-link");
    if (!selector || !rows || !status) return;

    const params = new URLSearchParams(location.search);
    const requestedCardId = params.get("card_id") || sessionStorage.getItem("eventit_selected_card_id");

    function formatDate(value) {
        if (!value) return "未設定";
        const date = new Date(value);
        return Number.isNaN(date.getTime()) ? "日時不明" : date.toLocaleString("ja-JP");
    }

    function element(tag, text, className) {
        const node = document.createElement(tag);
        node.textContent = text;
        if (className) node.className = className;
        return node;
    }

    async function renderSessions(cardId) {
        status.textContent = "セッションを読み込んでいます。";
        rows.replaceChildren();
        try {
            const result = await window.eventITAdminApi.get(
                `/api/admin/sessions?card_id=${encodeURIComponent(cardId)}`
            );
            count.textContent = `${result.sessions.length}件`;
            result.sessions.forEach(session => {
                const row = document.createElement("tr");
                const dates = `${formatDate(session.starts_at)} – ${formatDate(session.ends_at)}`;
                const state = session.is_active ? "イベント内で有効" : {
                    scheduled: "開催予定",
                    active: "開催中",
                    completed: "終了"
                }[session.status] || session.status;
                const actions = document.createElement("td");
                const detail = document.createElement("a");
                detail.className = "admin-text-link";
                detail.href = `./session-detail.html?id=${encodeURIComponent(session.id)}&card_id=${encodeURIComponent(cardId)}`;
                detail.textContent = "詳細";
                actions.append(detail);

                if (!session.is_active) {
                    const activate = document.createElement("button");
                    activate.className = "admin-text-link";
                    activate.type = "button";
                    activate.textContent = "有効化";
                    activate.addEventListener("click", async () => {
                        activate.disabled = true;
                        try {
                            await window.eventITAdminApi.send(
                                `/api/admin/cards/${encodeURIComponent(cardId)}/active-session`,
                                "POST",
                                { session_id: session.id }
                            );
                            await renderSessions(cardId);
                        } catch (error) {
                            status.textContent = error.message || "セッションを有効化できませんでした。";
                            activate.disabled = false;
                        }
                    });
                    actions.append(document.createTextNode(" / "), activate);
                }

                [
                    session.name,
                    dates,
                    state,
                    `${session.attendance_count}名`,
                ].forEach(value => row.append(element("td", value)));
                row.append(actions);
                rows.append(row);
            });
            if (!result.sessions.length) {
                const row = document.createElement("tr");
                const cell = element("td", "セッションがありません。");
                cell.colSpan = 5;
                row.append(cell);
                rows.append(row);
            }
            status.textContent = "登録済みのセッションを表示しています。";
        } catch (error) {
            status.textContent = error.message || "セッションを読み込めませんでした。";
        }
    }

    async function initialize() {
        try {
            const result = await window.eventITAdminApi.get("/api/admin/cards");
            selector.replaceChildren();
            if (!result.cards.length) {
                selector.add(new Option("カードがありません", ""));
                selector.disabled = true;
                createLink?.setAttribute("aria-disabled", "true");
                status.textContent = "カード管理からイベントカードを作成してください。";
                return;
            }
            result.cards.forEach(card => selector.add(new Option(card.name, card.id)));
            selector.value = result.cards.some(card => String(card.id) === requestedCardId)
                ? requestedCardId
                : String(result.cards[0].id);
            sessionStorage.setItem("eventit_selected_card_id", selector.value);
            createLink.href = `./session-create.html?card_id=${encodeURIComponent(selector.value)}`;
            selector.addEventListener("change", async () => {
                sessionStorage.setItem("eventit_selected_card_id", selector.value);
                createLink.href = `./session-create.html?card_id=${encodeURIComponent(selector.value)}`;
                await renderSessions(selector.value);
            });
            await renderSessions(selector.value);
        } catch (error) {
            selector.disabled = true;
            status.textContent = error.message || "カード一覧を読み込めませんでした。";
        }
    }

    initialize();
});
