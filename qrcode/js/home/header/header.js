
import { animate } from "https://cdn.jsdelivr.net/npm/motion@12/+esm";
document.addEventListener("DOMContentLoaded", () => {

    // Lucideアイコン初期化
    if (window.lucide) {
        lucide.createIcons();
    }

    // ==============================
    // スマホ用メニュー
    // ==============================

    const mobileToggle =
        document.getElementById("mobile-toggle");

    const mobileMenu =
        document.querySelector(".mobile-menu");

    function closeMobileMenu() {
        if (!mobileMenu || !mobileToggle) return;

        mobileMenu.hidden = true;
        mobileToggle.setAttribute("aria-expanded", "false");
        mobileToggle.setAttribute("aria-label", "メニューを開く");
    }

    if (mobileToggle && mobileMenu) {

        mobileToggle.addEventListener("click", () => {

            // PC画面では開かない
            if (window.innerWidth > 768) return;

            const isOpen = mobileMenu.hidden;

            mobileMenu.hidden = !isOpen;

            mobileToggle.setAttribute(
                "aria-expanded",
                String(isOpen)
            );

            mobileToggle.setAttribute(
                "aria-label",
                isOpen ? "メニューを閉じる" : "メニューを開く"
            );
        });

        // PC画面に切り替わったら閉じる
        const desktopQuery =
            window.matchMedia("(min-width: 769px)");

        desktopQuery.addEventListener("change", (event) => {
            if (event.matches) {
                closeMobileMenu();
            }
        });
    }

    // ==============================
    // PC用ユーザーメニュー
    // ==============================

    const userButton =
        document.getElementById("user-button");

    const userMenu =
        document.getElementById("user-menu");

    function closeUserMenu() {
        if (!userMenu || !userButton) return;

        userMenu.hidden = true;
        userButton.setAttribute("aria-expanded", "false");
    }

    if (userButton && userMenu) {

        userButton.addEventListener("click", () => {

            const isOpen = userMenu.hidden;

            userMenu.hidden = !isOpen;

            userButton.setAttribute(
                "aria-expanded",
                String(isOpen)
            );
        });

        // メニュー外クリックで閉じる
        document.addEventListener("click", (event) => {
            if (!event.target.closest(".user-area")) {
                closeUserMenu();
            }
        });
    }

    // ==============================
    // Escキーでメニューを閉じる
    // ==============================

    document.addEventListener("keydown", (event) => {
        if (event.key === "Escape") {
            closeMobileMenu();
            closeUserMenu();
        }
    });

    // ==============================
    // ログアウト（仮実装）
    // ==============================

    const logoutButtons = [
        document.getElementById("logout-button"),
        document.getElementById("mobile-logout-button")
    ];

    logoutButtons.forEach(button => {

        if (!button) return;

        button.addEventListener("click", () => {
            alert("ログアウト機能は現在準備中です。");
        });
    });

});