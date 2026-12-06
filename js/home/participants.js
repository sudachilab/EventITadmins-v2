document.addEventListener("DOMContentLoaded", () => {
    const selector = document.getElementById("participant-card-selector");
    const rows = document.getElementById("participant-rows");
    const status = document.getElementById("participant-status");
    const query = document.getElementById("participant-query");
    const syncButton = document.getElementById("sync-participants");
    const assignButton = document.getElementById("assign-participants");
    if (!selector || !rows || !status) return;

    const savedCardId = sessionStorage.getItem("eventit_selected_card_id");
    let requestGeneration = 0;
    let searchTimer;

    function showError(error, fallback) {
        const issues = Array.isArray(error.issues) ? error.issues : [];
        status.textContent = issues.length
            ? `${error.message || fallback} ${issues.length}件を確認してください。`
            : error.message || fallback;
    }

    function appendTextCell(row, value) {
        const cell = document.createElement("td");
        cell.textContent = value || "—";
        row.append(cell);
    }

    async function loadParticipants() {
        const generation = ++requestGeneration;
        status.textContent = "参加者を読み込んでいます。";
        rows.replaceChildren();
        try {
            const params = new URLSearchParams();
            if (selector.value) params.set("card_id", selector.value);
            if (query.value.trim()) params.set("q", query.value.trim());
            const result = await window.eventITAdminApi.get(`/api/admin/participants?${params}`);
            if (generation !== requestGeneration) return;
            result.participants.forEach(participant => {
                const row = document.createElement("tr");
                const checkboxCell = document.createElement("td");
                const checkbox = document.createElement("input");
                checkbox.type = "checkbox";
                checkbox.value = participant.id;
                checkbox.disabled = !selector.value || Boolean(participant.card_id);
                checkbox.setAttribute("aria-label", `${participant.name}を割り当て`);
                checkboxCell.append(checkbox);
                row.append(checkboxCell);
                appendTextCell(row, participant.name);
                appendTextCell(row, participant.creator_name);
                appendTextCell(row, participant.prefecture);
                appendTextCell(row, participant.card_id ? "割当済み" : "未割当");
                const actionCell = document.createElement("td");
                const link = document.createElement("a");
                link.className = "admin-text-link";
                link.href = `./participant-detail.html?id=${encodeURIComponent(participant.id)}`;
                link.textContent = "詳細";
                actionCell.append(link);
                row.append(actionCell);
                rows.append(row);
            });
            if (!result.participants.length) {
                const row = document.createElement("tr");
                const cell = document.createElement("td");
                cell.colSpan = 6;
                cell.textContent = "参加者がいません。EventITから同期してください。";
                row.append(cell);
                rows.append(row);
            }
            status.textContent = `${result.participants.length}名の参加者を表示しています。`;
        } catch (error) {
            if (generation === requestGeneration) {
                showError(error, "参加者を読み込めませんでした。");
            }
        }
    }

    if (syncButton) {
        syncButton.addEventListener("click", async () => {
            syncButton.disabled = true;
            status.textContent = "EventITから参加者情報を同期しています。";
            try {
                const result = await window.eventITAdminApi.send(
                    "/api/admin/participants/sync",
                    "POST",
                    {}
                );
                await loadParticipants();
                status.textContent = `${result.participants_synced}名を同期しました。`;
            } catch (error) {
                showError(error, "参加者を同期できませんでした。");
            } finally {
                syncButton.disabled = false;
            }
        });
    }

    assignButton.addEventListener("click", async () => {
        if (!selector.value) {
            status.textContent = "先にイベントカードを作成してください。";
            return;
        }
        const ids = [...rows.querySelectorAll("input[type=checkbox]:checked")]
            .map(input => input.value);
        if (!ids.length) {
            status.textContent = "割り当てる参加者を選択してください。";
            return;
        }
        assignButton.disabled = true;
        try {
            const assigned = await window.eventITAdminApi.send("/api/admin/card-participants", "POST", {
                card_id: selector.value,
                participant_ids: ids
            });
            status.textContent = `${assigned.assigned}名をイベントカードに割り当てました。`;
            await loadParticipants();
        } catch (error) {
            showError(error, "参加者を割り当てできませんでした。");
        } finally {
            assignButton.disabled = false;
        }
    });

    query.addEventListener("input", () => {
        clearTimeout(searchTimer);
        searchTimer = setTimeout(loadParticipants, 200);
    });

    async function initialize() {
        try {
            const result = await window.eventITAdminApi.get("/api/admin/cards");
            if (!result.cards.length) {
                selector.add(new Option("カードがありません", ""));
                selector.disabled = true;
                assignButton.disabled = true;
                await loadParticipants();
                return;
            }
            result.cards.forEach(card => selector.add(new Option(card.name, card.id)));
            selector.value = result.cards.some(card => String(card.id) === savedCardId)
                ? savedCardId
                : String(result.cards[0].id);
            sessionStorage.setItem("eventit_selected_card_id", selector.value);
            selector.addEventListener("change", () => {
                sessionStorage.setItem("eventit_selected_card_id", selector.value);
                loadParticipants();
            });
            await loadParticipants();
        } catch (error) {
            showError(error, "カード一覧を読み込めませんでした。");
        }
    }

    initialize();
});
