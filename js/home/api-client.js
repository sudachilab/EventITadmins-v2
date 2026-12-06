(() => {
    let adapterPromise;

    async function getAdapter() {
        if (!adapterPromise) {
            adapterPromise = Promise.all([
                import("./firebase-auth.js"),
                import("./spark-data.mjs")
            ]).then(([authModule, dataModule]) => ({ authModule, dataModule }));
        }
        return adapterPromise;
    }

    function timestampFromDate(value, sdk) {
        if (value === undefined || value === null || value === "") return null;
        const parsed = new Date(value);
        if (Number.isNaN(parsed.getTime())) throw new Error("日時の形式が正しくありません。");
        return sdk.Timestamp.fromDate(parsed);
    }

    function requiredText(value, label) {
        if (typeof value !== "string" || !value.trim() || value.length > 255) {
            throw new Error(`${label}を入力してください。`);
        }
        return value.trim();
    }

    function requireId(value, label) {
        if (typeof value !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(value)) {
            throw new Error(`${label}が正しくありません。`);
        }
        return value;
    }

    async function requireOwner(db, sdk) {
        const owner = await sdk.getDoc(sdk.doc(db, "adminUsers", sdk.currentUserId));
        if (!owner.exists() || owner.get("role") !== "owner") {
            throw new Error("管理者アカウントの管理にはオーナー権限が必要です。");
        }
    }

    function encodeBase64Url(bytes) {
        let binary = "";
        bytes.forEach(byte => { binary += String.fromCharCode(byte); });
        return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
    }

    async function sha256(value) {
        const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
        return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
    }

    function createQrToken() {
        const bytes = crypto.getRandomValues(new Uint8Array(32));
        return encodeBase64Url(bytes);
    }

    async function requireCard(db, sdk, cardId) {
        const snapshot = await sdk.getDoc(sdk.doc(db, "cards", requireId(cardId, "カードID")));
        if (!snapshot.exists() || snapshot.get("deleting") === true) {
            throw new Error("カードが見つかりません。");
        }
        return snapshot;
    }

    async function requireSession(db, sdk, sessionId, cardId = null) {
        const snapshot = await sdk.getDoc(sdk.doc(db, "sessions", requireId(sessionId, "セッションID")));
        if (!snapshot.exists() || (cardId && snapshot.get("cardId") !== cardId)) {
            throw new Error("セッションが見つかりません。");
        }
        return snapshot;
    }

    async function getCards(db, sdk, data) {
        const snapshots = await sdk.getDocs(sdk.collection(db, "cards"));
        const cards = snapshots.docs
            .filter(snapshot => snapshot.get("deleting") !== true)
            .sort((left, right) => String(right.get("eventDate") || "").localeCompare(String(left.get("eventDate") || "")));
        const result = [];
        for (const card of cards) {
            const activeId = card.get("activeSessionId");
            let activeName = null;
            if (activeId) {
                const session = await sdk.getDoc(sdk.doc(db, "sessions", activeId));
                activeName = session.exists() ? session.get("name") || null : null;
            }
            result.push(data.cardResponse(card.id, card.data(), activeName));
        }
        return { cards: result };
    }

    async function getParticipants(db, sdk, data, cardId, search) {
        const snapshots = await sdk.getDocs(sdk.collection(db, "participants"));
        let members = new Map();
        if (cardId) {
            await requireCard(db, sdk, cardId);
            const membershipSnapshots = await sdk.getDocs(
                sdk.collection(db, "cards", cardId, "participants")
            );
            members = new Map(membershipSnapshots.docs.map(item => [item.id, item.data()]));
        }
        const query = search.toLocaleLowerCase("ja");
        return snapshots.docs.map(snapshot =>
            data.participantResponse(snapshot.id, snapshot.data(), cardId, members.get(snapshot.id))
        ).filter(participant =>
            (!query || `${participant.name || ""} ${participant.creator_name || ""} ${participant.x_username || ""}`
                .toLocaleLowerCase("ja").includes(query))
        ).sort((left, right) => (left.name || "").localeCompare(right.name || "", "ja"));
    }

    async function getCardParticipants(db, sdk) {
        const cardId = requireId(sdk.currentQuery.get("card_id"), "カードID");
        await requireCard(db, sdk, cardId);
        const memberships = await sdk.getDocs(sdk.collection(db, "cards", cardId, "participants"));
        const participants = [];
        for (const membership of memberships.docs) {
            const participant = await sdk.getDoc(sdk.doc(db, "participants", membership.id));
            if (!participant.exists()) continue;
            const value = participant.data();
            participants.push({
                card_participant_id: membership.id,
                card_id: cardId,
                participant_id: membership.id,
                checked_in_at: membership.get("checkedInAt") || null,
                name: value.name,
                creator_name: value.creatorName,
                x_username: value.Xusername || null,
                prefecture: value.prefecture || null,
                age: value.age === undefined ? null : value.age
            });
        }
        return { participants: sdk.data.toIsoValues(participants.sort((a, b) => (a.name || "").localeCompare(b.name || "", "ja"))) };
    }

    async function getSessions(db, sdk, data, cardId) {
        const card = await requireCard(db, sdk, cardId);
        const snapshots = await sdk.getDocs(sdk.query(
            sdk.collection(db, "sessions"),
            sdk.where("cardId", "==", cardId),
            sdk.orderBy("startsAt", "asc")
        ));
        const sessions = [];
        for (const session of snapshots.docs) {
            const attendances = await sdk.getDocs(sdk.collection(db, "sessions", session.id, "attendances"));
            sessions.push(data.sessionResponse(session.id, session.data(), card.get("activeSessionId"), attendances.size));
        }
        return { sessions };
    }

    async function getAttendanceList(db, sdk, data, sessionId, collectionName) {
        const session = await requireSession(db, sdk, sessionId);
        const orderField = collectionName === "attendances" ? "attendanceOrder" : "checkedAt";
        const snapshot = await sdk.getDocs(sdk.query(
            sdk.collection(db, "sessions", sessionId, collectionName),
            sdk.orderBy(orderField, "asc")
        ));
        const records = [];
        for (const record of snapshot.docs) {
            const participant = await sdk.getDoc(sdk.doc(db, "participants", record.id));
            if (!participant.exists()) continue;
            records.push({
                participant_id: record.id,
                name: participant.get("name"),
                creator_name: participant.get("creatorName"),
                occurred_at: collectionName === "attendances" ? record.get("registeredAt") : record.get("checkedAt"),
                attendance_order: collectionName === "attendances" ? record.get("attendanceOrder") : null
            });
        }
        return { session: session.get("name"), records: data.toIsoValues(records) };
    }

    async function getRollcalls(db, sdk, sessionId) {
        const session = await requireSession(db, sdk, sessionId);
        const memberships = await sdk.getDocs(sdk.collection(db, "cards", session.get("cardId"), "participants"));
        const [attendanceSnapshot, rollcallSnapshot] = await Promise.all([
            sdk.getDocs(sdk.collection(db, "sessions", sessionId, "attendances")),
            sdk.getDocs(sdk.collection(db, "sessions", sessionId, "rollcalls"))
        ]);
        const attendances = new Map(attendanceSnapshot.docs.map(item => [item.id, item.data()]));
        const rollcalls = new Map(rollcallSnapshot.docs.map(item => [item.id, item.data()]));
        const participants = [];
        for (const member of memberships.docs) {
            const participant = await sdk.getDoc(sdk.doc(db, "participants", member.id));
            if (!participant.exists()) continue;
            const attendance = attendances.get(member.id);
            const rollcall = rollcalls.get(member.id);
            participants.push({
                participant_id: member.id,
                name: participant.get("name"),
                creator_name: participant.get("creatorName"),
                registered_at: attendance ? attendance.registeredAt : null,
                checked_at: rollcall ? rollcall.checkedAt : null,
                is_checked: Boolean(rollcall)
            });
        }
        participants.sort((left, right) => (left.name || "").localeCompare(right.name || "", "ja"));
        return { session: session.get("name"), participants: sdk.data.toIsoValues(participants) };
    }

    async function getQrs(db, sdk, cardId, sessionId) {
        await requireCard(db, sdk, cardId);
        await requireSession(db, sdk, sessionId, cardId);
        const snapshots = await sdk.getDocs(sdk.query(
            sdk.collection(db, "qrs"),
            sdk.where("cardId", "==", cardId),
            sdk.where("sessionId", "==", sessionId)
        ));
        const qrs = [];
        for (const qr of snapshots.docs) {
            const participant = await sdk.getDoc(sdk.doc(db, "participants", qr.get("participantId")));
            const value = qr.data();
            qrs.push({
                id: qr.id,
                card_id: value.cardId,
                participant_id: value.participantId,
                session_id: value.sessionId,
                expires_at: value.expiresAt,
                is_active: value.isActive === true,
                issued_at: value.issuedAt,
                name: participant.exists() ? participant.get("name") || "" : ""
            });
        }
        qrs.sort((left, right) => (left.name || "").localeCompare(right.name || "", "ja"));
        return { qrs: sdk.data.toIsoValues(qrs) };
    }

    async function dashboard(db, sdk, cardId) {
        const card = await requireCard(db, sdk, cardId);
        const [members, sessions] = await Promise.all([
            sdk.getDocs(sdk.collection(db, "cards", cardId, "participants")),
            sdk.getDocs(sdk.query(
                sdk.collection(db, "sessions"),
                sdk.where("cardId", "==", cardId),
                sdk.orderBy("startsAt", "asc")
            ))
        ]);
        const sessionStats = [];
        for (const session of sessions.docs) {
            const [attendances, rollcalls] = await Promise.all([
                sdk.getDocs(sdk.collection(db, "sessions", session.id, "attendances")),
                sdk.getDocs(sdk.collection(db, "sessions", session.id, "rollcalls"))
            ]);
            sessionStats.push({
                id: session.id,
                name: session.get("name"),
                starts_at: session.get("startsAt") || null,
                ends_at: session.get("endsAt") || null,
                status: session.get("status"),
                attendance_count: attendances.size,
                rollcall_count: rollcalls.size
            });
        }
        return sdk.data.toIsoValues({
            card_id: cardId,
            participant_count: members.size,
            checked_in_count: members.docs.filter(member => Boolean(member.get("checkedInAt"))).length,
            sessions: sessionStats,
            active_session_id: card.get("activeSessionId") || null
        });
    }

    async function handleGet(db, sdk, data, url) {
        const path = url.pathname;
        const query = url.searchParams;
        if (path === "/api/admin/settings") {
            const snapshot = await sdk.getDoc(sdk.doc(db, "settings", "general"));
            const value = snapshot.exists()
                ? snapshot.data()
                : { defaultSessionName: "セッション", defaultSessionDurationMinutes: 60 };
            if (
                typeof value.defaultSessionName !== "string"
                || !Number.isSafeInteger(value.defaultSessionDurationMinutes)
            ) {
                throw new Error("共通設定の内容が正しくありません。管理者へ確認してください。");
            }
            return {
                settings: {
                    default_session_name: value.defaultSessionName,
                    default_session_duration_minutes: value.defaultSessionDurationMinutes
                }
            };
        }
        if (path === "/api/admin/admin-users") {
            await requireOwner(db, sdk);
            const snapshots = await sdk.getDocs(sdk.collection(db, "adminUsers"));
            const users = snapshots.docs.map(snapshot => ({
                uid: snapshot.id,
                email: snapshot.get("email"),
                active: snapshot.get("active") === true,
                role: snapshot.get("role") || "admin",
                is_current_user: snapshot.id === sdk.currentUserId
            })).sort((left, right) => String(left.email || "").localeCompare(String(right.email || "")));
            return { users, current_uid: sdk.currentUserId };
        }
        if (path === "/api/admin/cards") return getCards(db, sdk, data);
        if (path === "/api/admin/participants") {
            const cardId = query.get("card_id");
            return { participants: await getParticipants(db, sdk, data, cardId, query.get("q") || "") };
        }
        if (path === "/api/admin/card-participants") return getCardParticipants(db, { ...sdk, currentQuery: query, data });
        if (path === "/api/admin/sessions") return getSessions(db, sdk, data, query.get("card_id"));
        if (path === "/api/admin/attendances") return getAttendanceList(db, sdk, data, query.get("session_id"), "attendances");
        if (path === "/api/admin/rollcalls") return getRollcalls(db, sdk, query.get("session_id"));
        if (path === "/api/admin/qrs") return getQrs(db, sdk, query.get("card_id"), query.get("session_id"));
        if (path === "/api/admin/dashboard") return dashboard(db, sdk, query.get("card_id"));
        if (path === "/api/admin/attendance-detail") {
            const sessionId = requireId(query.get("session_id"), "セッションID");
            const participantId = requireId(query.get("participant_id"), "参加者ID");
            const session = await requireSession(db, sdk, sessionId);
            const [attendance, participant, card] = await Promise.all([
                sdk.getDoc(sdk.doc(db, "sessions", sessionId, "attendances", participantId)),
                sdk.getDoc(sdk.doc(db, "participants", participantId)),
                sdk.getDoc(sdk.doc(db, "cards", session.get("cardId")))
            ]);
            if (!attendance.exists() || !participant.exists() || !card.exists()) {
                throw new Error("集合情報が見つかりません。");
            }
            return { attendance: data.toIsoValues({
                participant_id: participantId,
                card_id: session.get("cardId"),
                session_id: sessionId,
                attendance_order: attendance.get("attendanceOrder"),
                registered_at: attendance.get("registeredAt"),
                name: participant.get("name"),
                creator_name: participant.get("creatorName"),
                card_name: card.get("name"),
                session_name: session.get("name")
            }) };
        }
        let match = path.match(/^\/api\/admin\/cards\/([A-Za-z0-9_-]{1,128})$/);
        if (match) {
            const card = await requireCard(db, sdk, match[1]);
            let sessionName = null;
            if (card.get("activeSessionId")) {
                const session = await sdk.getDoc(sdk.doc(db, "sessions", card.get("activeSessionId")));
                sessionName = session.exists() ? session.get("name") || null : null;
            }
            return { card: data.cardResponse(card.id, card.data(), sessionName) };
        }
        match = path.match(/^\/api\/admin\/participants\/([A-Za-z0-9_-]{1,128})$/);
        if (match) {
            const participant = await sdk.getDoc(sdk.doc(db, "participants", match[1]));
            if (!participant.exists()) throw new Error("参加者が見つかりません。");
            const cards = await sdk.getDocs(sdk.collection(db, "cards"));
            const participantCards = [];
            for (const card of cards.docs) {
                const membership = await sdk.getDoc(sdk.doc(db, "cards", card.id, "participants", match[1]));
                if (membership.exists()) {
                    participantCards.push({
                        id: card.id,
                        name: card.get("name"),
                        checked_in_at: membership.get("checkedInAt") || null
                    });
                }
            }
            return data.toIsoValues({
                participant: data.participantResponse(match[1], participant.data()),
                cards: participantCards
            });
        }
        match = path.match(/^\/api\/admin\/sessions\/([A-Za-z0-9_-]{1,128})$/);
        if (match) {
            const session = await requireSession(db, sdk, match[1]);
            const card = await requireCard(db, sdk, session.get("cardId"));
            const count = await sdk.getDocs(sdk.collection(db, "sessions", session.id, "attendances"));
            return { session: data.sessionResponse(session.id, session.data(), card.get("activeSessionId"), count.size) };
        }
        throw new Error("データが見つかりません。");
    }

    async function handleWrite(db, sdk, data, path, method, body) {
        if (path === "/api/admin/settings" && method === "PUT") {
            const name = requiredText(body.default_session_name, "初期セッション名");
            if (name.length > 100) throw new Error("初期セッション名は100文字以内で入力してください。");
            const duration = Number(body.default_session_duration_minutes);
            if (!Number.isSafeInteger(duration) || duration < 15 || duration > 1440) {
                throw new Error("標準セッション時間は15分から1440分で指定してください。");
            }
            await sdk.setDoc(sdk.doc(db, "settings", "general"), {
                defaultSessionName: name,
                defaultSessionDurationMinutes: duration,
                updatedAt: sdk.serverTimestamp(),
                updatedBy: sdk.currentUserId
            });
            return { saved: true };
        }
        if (path === "/api/admin/admin-users" && method === "POST") {
            await requireOwner(db, sdk);
            const uid = requireId(body.uid, "ユーザーUID");
            const email = requiredText(body.email, "メールアドレス").toLowerCase();
            if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
                throw new Error("メールアドレスの形式が正しくありません。");
            }
            const ref = sdk.doc(db, "adminUsers", uid);
            if ((await sdk.getDoc(ref)).exists()) {
                throw new Error("このユーザーUIDはすでに登録されています。");
            }
            await sdk.setDoc(ref, {
                active: true,
                email,
                role: "admin",
                createdAt: sdk.serverTimestamp(),
                updatedAt: sdk.serverTimestamp(),
                createdBy: sdk.currentUserId
            });
            return { uid };
        }
        const adminUserMatch = path.match(/^\/api\/admin\/admin-users\/([A-Za-z0-9_-]{1,128})$/);
        if (adminUserMatch && method === "PATCH") {
            await requireOwner(db, sdk);
            const uid = requireId(adminUserMatch[1], "ユーザーUID");
            if (typeof body.active !== "boolean" || (uid === sdk.currentUserId && !body.active)) {
                throw new Error("この管理者の状態は変更できません。");
            }
            const ref = sdk.doc(db, "adminUsers", uid);
            const snapshot = await sdk.getDoc(ref);
            if (!snapshot.exists()) throw new Error("管理者が見つかりません。");
            if (snapshot.get("role") === "owner") {
                throw new Error("オーナー権限はこの画面から変更できません。");
            }
            await sdk.updateDoc(ref, {
                active: body.active,
                role: "admin",
                updatedAt: sdk.serverTimestamp()
            });
            return { uid, active: body.active };
        }
        if (path === "/api/admin/participants/sync") {
            throw new Error("EventITとの同期はこのFirebaseプロジェクトから安全に行えないため停止しています。EventIT本体側の管理者による同期が必要です。");
        }
        if (path === "/api/admin/qrs/issue") {
            const cardId = requireId(body.card_id, "カードID");
            const participantId = requireId(body.participant_id, "参加者ID");
            const sessionId = requireId(body.session_id, "セッションID");
            const qrId = await sha256(`${cardId}:${sessionId}:${participantId}`);
            const token = createQrToken();
            const tokenHash = await sha256(token);
            const qrRef = sdk.doc(db, "qrs", qrId);
            const tokenRef = sdk.doc(db, "qrTokens", tokenHash);
            const cardRef = sdk.doc(db, "cards", cardId);
            const sessionRef = sdk.doc(db, "sessions", sessionId);
            const membershipRef = sdk.doc(db, "cards", cardId, "participants", participantId);
            const participantRef = sdk.doc(db, "participants", participantId);

            const expiresAt = await sdk.runTransaction(db, async transaction => {
                const [card, session, membership, participant, qr] = await Promise.all([
                    transaction.get(cardRef),
                    transaction.get(sessionRef),
                    transaction.get(membershipRef),
                    transaction.get(participantRef),
                    transaction.get(qrRef)
                ]);
                if (!card.exists() || card.get("status") !== "active"
                    || card.get("activeSessionId") !== sessionId) {
                    throw new Error("イベントで有効なセッションを選択してください。");
                }
                if (!session.exists() || session.get("cardId") !== cardId
                    || session.get("status") === "completed") {
                    throw new Error("セッションが無効、または終了しています。");
                }
                if (!membership.exists() || !participant.exists()) {
                    throw new Error("参加者がこのイベントに割り当てられていません。");
                }
                const expiry = session.get("endsAt");
                if (!expiry || expiry.toMillis() <= Date.now()) {
                    throw new Error("有効期限を設定したセッションのみQRを発行できます。");
                }

                if (qr.exists()) {
                    const oldTokenHash = qr.get("tokenHash");
                    if (typeof oldTokenHash !== "string") {
                        throw new Error("既存QRのトークン情報に不整合があります。再発行を停止しました。");
                    }
                    const oldTokenRef = sdk.doc(db, "qrTokens", oldTokenHash);
                    const oldToken = await transaction.get(oldTokenRef);
                    if (!oldToken.exists()) {
                        throw new Error("既存QRのトークン情報が見つかりません。再発行を停止しました。");
                    }
                    if (oldToken.get("isActive") === true) {
                        transaction.update(oldTokenRef, {
                            isActive: false,
                            updatedAt: sdk.serverTimestamp()
                        });
                    }
                }

                transaction.set(qrRef, {
                    cardId,
                    participantId,
                    sessionId,
                    tokenHash,
                    expiresAt: expiry,
                    isActive: true,
                    issuedAt: sdk.serverTimestamp(),
                    updatedAt: sdk.serverTimestamp()
                });
                transaction.set(tokenRef, {
                    qrId,
                    cardId,
                    participantId,
                    sessionId,
                    expiresAt: expiry,
                    isActive: true,
                    createdAt: sdk.serverTimestamp()
                });
                return expiry;
            });

            const url = data.createQrEntryUrl(
                window.location.origin,
                token,
                sessionStorage.getItem("eventit_use_firebase_emulators") === "1"
            );
            return { id: qrId, url, expires_at: expiresAt.toDate().toISOString() };
        }
        if (path === "/api/admin/cards" && method === "POST") {
            const name = requiredText(body.name, "カード名");
            if (body.status && !["active", "archived"].includes(body.status)) throw new Error("カード状態が正しくありません。");
            const ref = sdk.doc(sdk.collection(db, "cards"));
            await sdk.setDoc(ref, {
                name,
                eventDate: body.event_date || null,
                status: body.status || "active",
                activeSessionId: null,
                createdAt: sdk.serverTimestamp(),
                updatedAt: sdk.serverTimestamp()
            });
            return { id: ref.id };
        }
        let match = path.match(/^\/api\/admin\/cards\/([A-Za-z0-9_-]{1,128})\/active-session$/);
        if (match && method === "POST") {
            const card = await requireCard(db, sdk, match[1]);
            const sessionId = body.session_id ? requireId(body.session_id, "セッションID") : null;
            if (sessionId) {
                const session = await requireSession(db, sdk, sessionId, card.id);
                if (session.get("status") === "completed") throw new Error("終了済みセッションは有効化できません。");
            }
            await sdk.updateDoc(card.ref, { activeSessionId: sessionId, updatedAt: sdk.serverTimestamp() });
            return { card_id: card.id, active_session_id: sessionId };
        }
        match = path.match(/^\/api\/admin\/cards\/([A-Za-z0-9_-]{1,128})$/);
        if (match && ["PUT", "PATCH"].includes(method)) {
            const card = await requireCard(db, sdk, match[1]);
            const name = requiredText(body.name, "カード名");
            const status = body.status || "active";
            if (!["active", "archived"].includes(status)) throw new Error("カード状態が正しくありません。");
            await sdk.updateDoc(card.ref, {
                name,
                eventDate: body.event_date || null,
                status,
                updatedAt: sdk.serverTimestamp()
            });
            return { id: card.id };
        }
        if ((match && method === "DELETE") || (/\/api\/admin\/card-participants\/[^/]+$/.test(path) && method === "DELETE")) {
            throw new Error("関連するセッション・出欠データを安全に一括削除できないため削除操作は無効です。");
        }
        if (path === "/api/admin/card-participants" && method === "POST") {
            const cardId = requireId(body.card_id, "カードID");
            await requireCard(db, sdk, cardId);
            if (!Array.isArray(body.participant_ids) || !body.participant_ids.length || body.participant_ids.length > 10) {
                throw new Error("ルールのアクセス回数制限により、参加者は一度に最大10名まで選択してください。");
            }
            const ids = [...new Set(body.participant_ids.map(id => requireId(id, "参加者ID")))];
            const batch = sdk.writeBatch(db);
            let assigned = 0;
            for (const id of ids) {
                const participant = await sdk.getDoc(sdk.doc(db, "participants", id));
                if (!participant.exists()) throw new Error("同期済みの参加者が見つかりません。");
                const membership = await sdk.getDoc(sdk.doc(db, "cards", cardId, "participants", id));
                if (!membership.exists()) {
                    batch.set(sdk.doc(db, "cards", cardId, "participants", id), {
                        participantId: id,
                        checkedInAt: null,
                        createdAt: sdk.serverTimestamp(),
                        updatedAt: sdk.serverTimestamp()
                    });
                    assigned += 1;
                }
            }
            if (assigned) await batch.commit();
            return { assigned };
        }
        if (path === "/api/admin/sessions" && method === "POST") {
            const cardId = requireId(body.card_id, "カードID");
            await requireCard(db, sdk, cardId);
            const name = requiredText(body.name, "セッション名");
            const startsAt = timestampFromDate(body.starts_at, sdk);
            const endsAt = timestampFromDate(body.ends_at, sdk);
            if (startsAt && endsAt && endsAt.toMillis() < startsAt.toMillis()) {
                throw new Error("終了日時は開始日時以降にしてください。");
            }
            const status = body.status || "scheduled";
            if (!["scheduled", "active", "completed"].includes(status)) throw new Error("セッション状態が正しくありません。");
            const ref = sdk.doc(sdk.collection(db, "sessions"));
            await sdk.setDoc(ref, {
                cardId, name, startsAt, endsAt, status,
                attendanceSequence: 0, lastAttendanceSlotId: null,
                createdAt: sdk.serverTimestamp(), updatedAt: sdk.serverTimestamp()
            });
            return { id: ref.id, card_id: cardId };
        }
        match = path.match(/^\/api\/admin\/sessions\/([A-Za-z0-9_-]{1,128})$/);
        if (match && ["PUT", "PATCH"].includes(method)) {
            const session = await requireSession(db, sdk, match[1]);
            const name = requiredText(body.name, "セッション名");
            const startsAt = timestampFromDate(body.starts_at, sdk);
            const endsAt = timestampFromDate(body.ends_at, sdk);
            if (startsAt && endsAt && endsAt.toMillis() < startsAt.toMillis()) {
                throw new Error("終了日時は開始日時以降にしてください。");
            }
            const status = body.status || "scheduled";
            if (!["scheduled", "active", "completed"].includes(status)) throw new Error("セッション状態が正しくありません。");
            await sdk.updateDoc(session.ref, { name, startsAt, endsAt, status, updatedAt: sdk.serverTimestamp() });
            return { id: session.id, card_id: session.get("cardId") };
        }
        if (match && method === "DELETE") {
            throw new Error("関連するQR・集合・点呼データを安全に一括削除できないため削除操作は無効です。");
        }
        match = path.match(/^\/api\/admin\/qrs\/([A-Za-z0-9_-]{1,128})\/revoke$/);
        if (match && method === "POST") {
            const qrRef = sdk.doc(db, "qrs", match[1]);
            await sdk.runTransaction(db, async transaction => {
                const qr = await transaction.get(qrRef);
                if (!qr.exists()) throw new Error("QRコードが見つかりません。");
                const hash = qr.get("tokenHash");
                const tokenRef = hash ? sdk.doc(db, "qrTokens", hash) : null;
                const token = tokenRef ? await transaction.get(tokenRef) : null;
                transaction.update(qrRef, { isActive: false, updatedAt: sdk.serverTimestamp() });
                if (token && token.exists()) {
                    transaction.update(tokenRef, { isActive: false, updatedAt: sdk.serverTimestamp() });
                }
            });
            return { revoked: true };
        }
        throw new Error("この操作は利用できません。");
    }

    async function request(path, method, body) {
        const { authModule, dataModule: data } = await getAdapter();
        let context;
        try {
            context = await authModule.getAdminFirestore();
        } catch (error) {
            window.location.replace(new URL("./index.html", window.location.href).toString());
            throw error;
        }
        const sdk = {
            ...context.firestoreSdk,
            data,
            currentQuery: null,
            currentUserId: context.user.uid
        };
        const url = new URL(path, window.location.origin);
        if (method === "POST" && url.pathname === "/api/admin/participants/sync") {
            const region = "asia-northeast2";
            const projectId = context.app.options.projectId;
            const endpoint = context.useEmulators
                ? `http://127.0.0.1:5001/${projectId}/${region}/api`
                : `https://${region}-${projectId}.cloudfunctions.net/api`;
            const response = await fetch(`${endpoint}/api/admin/participants/sync`, {
                method: "POST",
                headers: {
                    Authorization: `Bearer ${await context.user.getIdToken()}`,
                    "Content-Type": "application/json"
                },
                body: JSON.stringify(body || {})
            });
            let result;
            try {
                result = await response.json();
            } catch {
                throw new Error("参加者同期APIから有効な応答がありません。");
            }
            if (!response.ok) {
                const error = new Error(result.message || "参加者を同期できませんでした。");
                if (Array.isArray(result.issues)) error.issues = result.issues;
                throw error;
            }
            return result;
        }
        if (method === "GET") return handleGet(context.db, sdk, data, url);
        return handleWrite(context.db, sdk, data, url.pathname, method, body || {});
    }

    window.eventITAdminApi = Object.freeze({
        get(path) {
            return request(path, "GET", {});
        },
        send(path, method, body) {
            return request(path, method, body);
        }
    });
})();
