document.addEventListener("DOMContentLoaded", async () => {
    const container = document.getElementById("header");
    const firebaseAuthModule = import("../../firebase-auth.js");
    firebaseAuthModule
        .then(module => module.watchAdminSession())
        .catch(error => console.error("Firebase認証状態を更新できません:", error));

    if (!container) {
        throw new Error("ヘッダーの挿入先 #header が見つかりません");
    }

    try {
        if (container.childElementCount === 0) {
            const response = await fetch("./module/header/header.html", { cache: "no-store" });

            if (!response.ok) {
                throw new Error(`HTTP ${response.status}`);
            }

            container.innerHTML = await response.text();
        }

        container.querySelectorAll(".header-nav a, .mobile-nav a").forEach(link => {
            const linkPath = new URL(link.getAttribute("href"), document.baseURI).pathname;
            const isCurrentPage = linkPath === window.location.pathname;

            link.classList.toggle("active", isCurrentPage);
            if (isCurrentPage) {
                link.setAttribute("aria-current", "page");
            } else {
                link.removeAttribute("aria-current");
            }
        });

        const menuButton = container.querySelector(".menu-toggle");
        const mobileMenu = container.querySelector("#mobile-menu");
        const menuIcon = container.querySelector(".menu-toggle-icon");

        if (!menuButton || !mobileMenu || !menuIcon) {
            throw new Error("ヘッダー内のメニュー要素が見つかりません");
        }

        container.querySelectorAll(".header-logout, .mobile-logout").forEach(button => {
            button.addEventListener("click", async () => {
                button.disabled = true;
                try {
                    const module = await firebaseAuthModule;
                    await module.signOutAdmin();
                    window.location.replace("./index.html");
                } catch (error) {
                    console.error("Firebaseログアウトに失敗しました:", error);
                    button.disabled = false;
                    window.alert("ログアウトに失敗しました。接続を確認して再度お試しください。");
                }
            });
        });

        const setMenuOpen = isOpen => {
            menuButton.setAttribute("aria-expanded", String(isOpen));
            menuButton.setAttribute(
                "aria-label",
                isOpen ? "メニューを閉じる" : "メニューを開く"
            );
            menuIcon.textContent = isOpen ? "×" : "☰";

            if (isOpen) {
                mobileMenu.hidden = false;
                requestAnimationFrame(() => mobileMenu.classList.add("is-open"));
                return;
            }

            mobileMenu.classList.remove("is-open");
            if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
                mobileMenu.hidden = true;
            }
        };

        mobileMenu.addEventListener("transitionend", event => {
            if (
                event.target === mobileMenu
                && event.propertyName === "grid-template-rows"
                && menuButton.getAttribute("aria-expanded") === "false"
            ) {
                mobileMenu.hidden = true;
            }
        });

        menuButton.addEventListener("click", () => {
            const isOpen = menuButton.getAttribute("aria-expanded") === "true";
            setMenuOpen(!isOpen);
        });

        document.addEventListener("keydown", event => {
            if (
                event.key === "Escape"
                && menuButton.getAttribute("aria-expanded") === "true"
            ) {
                setMenuOpen(false);
                menuButton.focus();
            }
        });
    } catch (error) {
        console.error("ヘッダーの読み込みに失敗しました:", error);
    }
});