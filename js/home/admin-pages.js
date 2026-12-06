document.addEventListener("DOMContentLoaded", () => {
    const form = document.querySelector("[data-session-form]");
    if (!form) return;

    const params = new URLSearchParams(location.search);
    const sessionId = params.get("session_id") || params.get("id");
    const isEdit = params.get("mode") === "edit" || Boolean(sessionId);
    const status = document.getElementById("session-form-status");
    const feedback = document.querySelector("[data-form-feedback]");
    const heading = document.querySelector("[data-session-heading]");
    const modeLabel = document.querySelector("[data-session-mode-label]");
    const submit = form.querySelector("[type='submit']");
    const selectedCard = form.elements.namedItem("eventName");
    const sessionName = form.elements.namedItem("sessionName");
    const startAt = form.elements.namedItem("startAt");
    const endAt = form.elements.namedItem("endAt");
    const state = form.elements.namedItem("status");
    let defaultSessionDurationMinutes = 60;

    if (isEdit) {
        document.title = "セッション編集 | EventITadmins";
        if (heading) heading.textContent = "セッション編集";
        if (modeLabel) modeLabel.textContent = "編集";
        if (submit) submit.textContent = "変更を保存";
    }

    function showStatus(message, isError = false) {
        if (!status) return;
        status.textContent = message;
        status.classList.toggle("admin-notice-warning", isError);
    }

    function toLocalInput(value) {
        if (!value) return "";
        const date = new Date(value);
        if (Number.isNaN(date.getTime())) return "";
        const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
        return local.toISOString().slice(0, 16);
    }

    function toIso(value) {
        return value ? new Date(value).toISOString() : null;
    }

    function applyDefaultEndAt() {
        if (!startAt.value || endAt.value) return;
        const start = new Date(startAt.value);
        if (Number.isNaN(start.getTime())) return;
        start.setMinutes(start.getMinutes() + defaultSessionDurationMinutes);
        endAt.value = toLocalInput(start.toISOString());
    }

    startAt.addEventListener("change", applyDefaultEndAt);

    async function initialize() {
        try {
            const [cardsResult, sessionResult, settingsResult] = await Promise.all([
                window.eventITAdminApi.get("/api/admin/cards"),
                isEdit
                    ? window.eventITAdminApi.get(`/api/admin/sessions/${encodeURIComponent(sessionId)}`)
                    : Promise.resolve(null),
                isEdit
                    ? Promise.resolve(null)
                    : window.eventITAdminApi.get("/api/admin/settings")
            ]);
            const session = sessionResult && sessionResult.session;
            const cardId = session
                ? String(session.card_id)
                : params.get("card_id") || sessionStorage.getItem("eventit_selected_card_id");
            const card = cardsResult.cards.find(item => String(item.id) === cardId);
            if (!card) throw new Error("対象イベントカードが見つかりません。");
            selectedCard.value = card.name;

            if (session) {
                sessionName.value = session.name;
                startAt.value = toLocalInput(session.starts_at);
                endAt.value = toLocalInput(session.ends_at);
                state.value = session.status;
            } else {
                sessionName.value = settingsResult.settings.default_session_name;
                defaultSessionDurationMinutes = settingsResult.settings.default_session_duration_minutes;
            }
            form.dataset.cardId = card.id;
            showStatus(isEdit ? "セッション情報を編集できます。" : "セッション情報を入力してください。");
        } catch (error) {
            if (submit) submit.disabled = true;
            showStatus(error.message || "セッション情報を読み込めませんでした。", true);
        }
    }

    form.addEventListener("submit", async event => {
        event.preventDefault();
        if (!form.reportValidity()) return;
        if (feedback) feedback.hidden = true;
        if (submit) submit.disabled = true;
        showStatus("保存しています。");
        const payload = {
            card_id: form.dataset.cardId,
            name: sessionName.value.trim(),
            starts_at: toIso(startAt.value),
            ends_at: toIso(endAt.value),
            status: state.value
        };
        try {
            const result = await window.eventITAdminApi.send(
                isEdit
                    ? `/api/admin/sessions/${encodeURIComponent(sessionId)}`
                    : "/api/admin/sessions",
                isEdit ? "PUT" : "POST",
                payload
            );
            window.location.href = `./session-detail.html?id=${encodeURIComponent(result.id)}&card_id=${encodeURIComponent(result.card_id)}`;
        } catch (error) {
            showStatus(error.message || "セッションを保存できませんでした。", true);
            if (submit) submit.disabled = false;
        }
    });

    initialize();
});
