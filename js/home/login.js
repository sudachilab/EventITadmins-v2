import { initializeFirebaseAuth, signInAndVerify } from "./firebase-auth.js";
import { appPath } from "./site-path.js";

function setStatus(message, isError = false) {
    const status = document.getElementById("auth-status");
    if (!status) return;
    status.textContent = message;
    status.classList.toggle("is-error", isError);
}

document.addEventListener("DOMContentLoaded", async () => {
    if (window.lucide) {
        window.lucide.createIcons();
    }

    let authReady = false;
    try {
        await initializeFirebaseAuth();
        authReady = true;
    } catch (error) {
        setStatus(error.message || "Firebase認証を初期化できません。", true);
    }

    const button = document.getElementById("google-login-btn");
    if (!button) return;
    button.addEventListener("click", async () => {
        if (!authReady) return;
        button.disabled = true;
        const setupPanel = document.getElementById("owner-registration");
        if (setupPanel) setupPanel.hidden = true;
        setStatus("Google認証を確認しています...");
        try {
            const data = await signInAndVerify();
            if (data.setup_required) {
                const uidField = document.getElementById("owner-registration-uid");
                const emailField = document.getElementById("owner-registration-email");
                if (!setupPanel || !uidField || !emailField) {
                    throw new Error("管理者登録案内を表示できません。");
                }
                uidField.textContent = data.setup.uid;
                emailField.textContent = data.setup.email;
                setupPanel.hidden = false;
                setStatus("Googleログインを確認しました。管理者登録が必要です。", true);
                return;
            }
            setStatus("ログインに成功しました。画面を移動します...");
            window.location.href = data.redirect_url || appPath("html/home/main.html");
        } catch (error) {
            setStatus(error.message || "ログインに失敗しました。", true);
        } finally {
            button.disabled = false;
        }
    });
});
