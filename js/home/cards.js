document.addEventListener("DOMContentLoaded", () => {
    const form = document.getElementById("create-card-form");
    const rows = document.getElementById("card-rows");
    const status = document.getElementById("card-status");
    if (!form || !rows || !status) return;

    function setStatus(message) {
        status.textContent = message;
    }

    async function renderCards() {
        rows.replaceChildren();
        try {
            const result = await window.eventITAdminApi.get("/api/admin/cards");
            result.cards.forEach(card => {
                const row = document.createElement("tr");
                const nameCell = document.createElement("td");
                const name = document.createElement("input");
                name.value = card.name;
                name.maxLength = 255;
                name.required = true;
                name.setAttribute("aria-label", `${card.name}のカード名`);
                nameCell.append(name);

                const dateCell = document.createElement("td");
                const eventDate = document.createElement("input");
                eventDate.type = "date";
                eventDate.value = card.event_date || "";
                eventDate.setAttribute("aria-label", `${card.name}の開催日`);
                dateCell.append(eventDate);

                const stateCell = document.createElement("td");
                const state = document.createElement("select");
                [["active", "有効"], ["archived", "アーカイブ"]].forEach(([value, label]) => {
                    state.add(new Option(label, value));
                });
                state.value = card.status;
                stateCell.append(state);

                const sessionCell = document.createElement("td");
                sessionCell.textContent = card.active_session_name || "未設定";

                const actions = document.createElement("td");
                const save = document.createElement("button");
                save.type = "button";
                save.className = "admin-text-link";
                save.textContent = "保存";
                save.addEventListener("click", async () => {
                    save.disabled = true;
                    try {
                        await window.eventITAdminApi.send(`/api/admin/cards/${card.id}`, "PUT", {
                            name: name.value.trim(),
                            event_date: eventDate.value || null,
                            status: state.value
                        });
                        setStatus("カード情報を保存しました。");
                        await renderCards();
                    } catch (error) {
                        setStatus(error.message || "カード情報を保存できませんでした。");
                        save.disabled = false;
                    }
                });

                const select = document.createElement("button");
                select.type = "button";
                select.className = "admin-text-link";
                select.textContent = "選択";
                select.addEventListener("click", () => {
                    sessionStorage.setItem("eventit_selected_card_id", String(card.id));
                    window.location.href = "./main.html";
                });

                const remove = document.createElement("button");
                remove.type = "button";
                remove.className = "admin-text-link";
                remove.textContent = "削除不可";
                remove.disabled = true;
                remove.title = "参加・QR・セッション履歴を保護するため、削除は無効です。カードはアーカイブしてください。";
                actions.append(save, document.createTextNode(" / "), select, document.createTextNode(" / "), remove);
                row.append(nameCell, dateCell, stateCell, sessionCell, actions);
                rows.append(row);
            });
            if (!result.cards.length) {
                const row = document.createElement("tr");
                const cell = document.createElement("td");
                cell.colSpan = 5;
                cell.textContent = "カードはまだありません。";
                row.append(cell);
                rows.append(row);
            }
            setStatus(`${result.cards.length}件のカードを表示しています。`);
        } catch (error) {
            setStatus(error.message || "カード一覧を読み込めませんでした。");
        }
    }

    form.addEventListener("submit", async event => {
        event.preventDefault();
        if (!form.reportValidity()) return;
        const submit = form.querySelector("[type='submit']");
        submit.disabled = true;
        try {
            await window.eventITAdminApi.send("/api/admin/cards", "POST", {
                name: form.elements.name.value.trim(),
                event_date: form.elements.event_date.value || null
            });
            form.reset();
            setStatus("カードを作成しました。");
            await renderCards();
        } catch (error) {
            setStatus(error.message || "カードを作成できませんでした。");
        } finally {
            submit.disabled = false;
        }
    });

    renderCards();
});
