(() => {
    document.addEventListener("DOMContentLoaded", () => {
        const adminForm = document.getElementById("admin-user-form");
        const adminStatus = document.getElementById("admin-users-status");
        const adminBody = document.getElementById("admin-users-body");
        const settingsForm = document.getElementById("system-settings-form");
        const settingsStatus = document.getElementById("system-settings-status");
        if (!adminForm || !adminStatus || !adminBody || !settingsForm || !settingsStatus) return;

        function setStatus(element, message, isError = false) {
            element.textContent = message;
            element.classList.toggle("admin-notice-warning", isError);
        }

        function createCell(row, value) {
            const cell = document.createElement("td");
            cell.textContent = value === undefined || value === null ? "—" : String(value);
            row.append(cell);
            return cell;
        }

        async function loadAdminUsers() {
            adminBody.replaceChildren();
            try {
                const result = await window.eventITAdminApi.get("/api/admin/admin-users");
                if (!result.users.length) {
                    const row = document.createElement("tr");
                    const cell = createCell(row, "管理者が登録されていません。");
                    cell.colSpan = 5;
                    adminBody.append(row);
                }
                for (const user of result.users) {
                    const row = document.createElement("tr");
                    createCell(row, user.uid);
                    createCell(row, user.email);
                    createCell(row, user.role === "owner" ? "オーナー" : "管理者");
                    createCell(row, user.active ? "有効" : "無効");
                    const actionCell = document.createElement("td");
                    if (user.role === "owner" || user.is_current_user) {
                        actionCell.textContent = user.role === "owner" ? "オーナー" : "自分のアカウント";
                        row.append(actionCell);
                        adminBody.append(row);
                        continue;
                    }
                    const button = document.createElement("button");
                    button.type = "button";
                    button.className = "admin-button admin-button-secondary";
                    button.textContent = user.active ? "無効化" : "有効化";
                    button.addEventListener("click", async () => {
                        button.disabled = true;
                        try {
                            await window.eventITAdminApi.send(
                                `/api/admin/admin-users/${encodeURIComponent(user.uid)}`,
                                "PATCH",
                                { active: !user.active }
                            );
                            await loadAdminUsers();
                            setStatus(adminStatus, "管理者の状態を更新しました。");
                        } catch (error) {
                            button.disabled = false;
                            setStatus(adminStatus, error.message || "管理者の状態を更新できませんでした。", true);
                        }
                    });
                    actionCell.append(button);
                    row.append(actionCell);
                    adminBody.append(row);
                }
                setStatus(adminStatus, "管理者一覧を読み込みました。");
            } catch (error) {
                const row = document.createElement("tr");
                const cell = createCell(row, "管理者一覧を表示できません。");
                cell.colSpan = 5;
                adminBody.append(row);
                setStatus(adminStatus, error.message || "管理者一覧を読み込めませんでした。", true);
            }
        }

        async function loadSettings() {
            try {
                const result = await window.eventITAdminApi.get("/api/admin/settings");
                settingsForm.elements.namedItem("defaultSessionName").value =
                    result.settings.default_session_name;
                settingsForm.elements.namedItem("defaultSessionDurationMinutes").value =
                    String(result.settings.default_session_duration_minutes);
                setStatus(settingsStatus, "共通設定を読み込みました。");
            } catch (error) {
                setStatus(settingsStatus, error.message || "共通設定を読み込めませんでした。", true);
            }
        }

        adminForm.addEventListener("submit", async event => {
            event.preventDefault();
            if (!adminForm.reportValidity()) return;
            const submit = adminForm.querySelector("[type='submit']");
            submit.disabled = true;
            setStatus(adminStatus, "管理者を登録しています。");
            try {
                await window.eventITAdminApi.send("/api/admin/admin-users", "POST", {
                    uid: adminForm.elements.namedItem("uid").value.trim(),
                    email: adminForm.elements.namedItem("email").value.trim().toLowerCase()
                });
                adminForm.reset();
                await loadAdminUsers();
                setStatus(adminStatus, "管理者を追加しました。");
            } catch (error) {
                setStatus(adminStatus, error.message || "管理者を追加できませんでした。", true);
            } finally {
                submit.disabled = false;
            }
        });

        settingsForm.addEventListener("submit", async event => {
            event.preventDefault();
            if (!settingsForm.reportValidity()) return;
            const submit = settingsForm.querySelector("[type='submit']");
            submit.disabled = true;
            setStatus(settingsStatus, "共通設定を保存しています。");
            try {
                await window.eventITAdminApi.send("/api/admin/settings", "PUT", {
                    default_session_name: settingsForm.elements.namedItem("defaultSessionName").value.trim(),
                    default_session_duration_minutes: Number(
                        settingsForm.elements.namedItem("defaultSessionDurationMinutes").value
                    )
                });
                setStatus(settingsStatus, "共通設定を保存しました。");
            } catch (error) {
                setStatus(settingsStatus, error.message || "共通設定を保存できませんでした。", true);
            } finally {
                submit.disabled = false;
            }
        });

        void loadAdminUsers();
        void loadSettings();
    });
})();
