"use strict";

const crypto = require("node:crypto");
const { getApps, initializeApp } = require("firebase-admin/app");
const { getAuth } = require("firebase-admin/auth");
const { FieldValue, Timestamp, getFirestore } = require("firebase-admin/firestore");
const { onRequest } = require("firebase-functions/v2/https");
const { defineString } = require("firebase-functions/params");
const QRCode = require("qrcode");
const { createAdminVerifier } = require("./admin-auth");
const { handleQrRoute } = require("./qr-routes");
const {
    ApiError,
    assertExpectedStep,
    createToken,
    documentId,
    nextStep,
    optionalDate,
    optionalDateTime,
    requestId,
    requiredText,
    sha256,
    validateExpectedStep
} = require("./domain");

const SOURCE_PROJECT_ID = "eventit-b170f";
const MAX_BODY_SIZE = 65536;
const DEFAULT_REGION = "asia-northeast2";
const ID_PATTERN = "[A-Za-z0-9_-]+";
const PUBLIC_BASE_URL_PARAM = defineString("PUBLIC_BASE_URL", { default: "" });

const defaultApp = getApps().find(app => app.name === "[DEFAULT]") || initializeApp();
const db = getFirestore(defaultApp);
const sourceApp = getApps().find(app => app.name === "eventit-source")
    || initializeApp({ projectId: SOURCE_PROJECT_ID }, "eventit-source");
const sourceDb = getFirestore(sourceApp);

const verifyAdmin = createAdminVerifier({
    verifyIdToken: token => getAuth(defaultApp).verifyIdToken(token, true),
    getAdminUser: async uid => {
        const snapshot = await db.collection("adminUsers").doc(uid).get();
        return snapshot.exists ? snapshot.data() : null;
    }
});

function jsonValue(value) {
    if (value instanceof Timestamp) {
        return value.toDate().toISOString();
    }
    if (value instanceof Date) {
        return value.toISOString();
    }
    if (Array.isArray(value)) {
        return value.map(jsonValue);
    }
    if (value && typeof value === "object") {
        return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, jsonValue(item)]));
    }
    return value;
}

function timestamp(value) {
    return value ? Timestamp.fromDate(value) : null;
}

function queryValue(query, key) {
    const value = query[key];
    return Array.isArray(value) ? value[value.length - 1] : value;
}

function bodyValue(req) {
    if (req.body === undefined || req.body === null || req.body === "") {
        return {};
    }
    if (typeof req.body === "string") {
        try {
            return JSON.parse(req.body);
        } catch {
            throw new ApiError(400, "JSON形式が正しくありません。");
        }
    }
    if (typeof req.body !== "object" || Array.isArray(req.body)) {
        throw new ApiError(400, "リクエスト形式が正しくありません。");
    }
    return req.body;
}

function sendJson(res, status, value) {
    res.status(status).json(jsonValue(value));
}

async function handleFirebaseLogin(req, res, body) {
    const idToken = body.id_token;
    if (typeof idToken !== "string" || !idToken.trim()) {
        throw new ApiError(401, "認証が必要です。");
    }
    const user = await verifyAdmin({ get: () => `Bearer ${idToken}` });
    await db.collection("adminProfiles").doc(user.uid).set({
        email: user.email,
        displayName: user.name,
        photoURL: user.picture,
        lastLoginAt: FieldValue.serverTimestamp()
    }, { merge: true });

    sendJson(res, 200, {
        status: "ok",
        redirect_url: "/html/home/main.html",
        user: { email: user.email, name: user.name }
    });
}

function cardRef(cardId) {
    return db.collection("cards").doc(cardId);
}

function participantRef(participantId) {
    return db.collection("participants").doc(participantId);
}

function sessionRef(sessionId) {
    return db.collection("sessions").doc(sessionId);
}

function memberRef(cardId, participantId) {
    return cardRef(cardId).collection("participants").doc(participantId);
}

function attendanceRef(sessionId, participantId) {
    return sessionRef(sessionId).collection("attendances").doc(participantId);
}

function rollcallRef(sessionId, participantId) {
    return sessionRef(sessionId).collection("rollcalls").doc(participantId);
}

async function requireCard(cardId, transaction = null) {
    const ref = cardRef(cardId);
    const snapshot = transaction ? await transaction.get(ref) : await ref.get();
    if (!snapshot.exists) {
        throw new ApiError(404, "カードが見つかりません。");
    }
    if (snapshot.get("deleting") === true) {
        throw new ApiError(409, "カードの削除処理中です。");
    }
    return { ref, snapshot, data: snapshot.data() };
}

async function requireSession(sessionId, cardId = null, transaction = null) {
    const ref = sessionRef(sessionId);
    const snapshot = transaction ? await transaction.get(ref) : await ref.get();
    if (!snapshot.exists || (cardId && snapshot.get("cardId") !== cardId)) {
        throw new ApiError(404, "セッションが見つかりません。");
    }
    return { ref, snapshot, data: snapshot.data() };
}

function cardResponse(id, data, activeSessionName = null) {
    return {
        id,
        name: data.name,
        event_date: data.eventDate || null,
        status: data.status,
        active_session_id: data.activeSessionId || null,
        active_session_name: activeSessionName,
        created_at: data.createdAt || null,
        updated_at: data.updatedAt || null
    };
}

function sessionResponse(id, data, activeSessionId = null, attendanceCount = 0) {
    return {
        id,
        card_id: data.cardId,
        name: data.name,
        starts_at: data.startsAt || null,
        ends_at: data.endsAt || null,
        status: data.status,
        attendance_sequence: data.attendanceSequence || 0,
        created_at: data.createdAt || null,
        updated_at: data.updatedAt || null,
        is_active: activeSessionId === id,
        attendance_count: attendanceCount
    };
}

function participantResponse(id, data, cardId = null, member = null) {
    return {
        id,
        source_document_id: data.sourceDocumentHash,
        creator_name: data.creatorName,
        x_username: data.Xusername || null,
        age: data.age === undefined ? null : data.age,
        prefecture: data.prefecture || null,
        message: data.message || null,
        privacy_agree: data.privacyAgree === undefined ? null : data.privacyAgree,
        privacy_agreed: data.privacyAgreed === undefined ? null : data.privacyAgreed,
        source_created_at: data.createdAt || null,
        name: data.name,
        question: data.question || null,
        synced_at: data.syncedAt || null,
        created_at: data.createdAt || null,
        updated_at: data.syncedAt || null,
        card_id: member ? cardId : null,
        checked_in_at: member ? member.checkedInAt || null : null
    };
}

async function getCards() {
    const snapshots = await db.collection("cards").orderBy("eventDate", "desc").get();
    const activeIds = snapshots.docs
        .map(snapshot => snapshot.get("activeSessionId"))
        .filter(Boolean);
    const activeSessions = await getDocsByRefs(activeIds.map(sessionRef));
    const sessionNames = new Map(activeSessions.map(snapshot => [snapshot.id, snapshot.get("name")]));
    return snapshots.docs
        .filter(snapshot => snapshot.get("deleting") !== true)
        .map(snapshot => cardResponse(
            snapshot.id,
            snapshot.data(),
            sessionNames.get(snapshot.get("activeSessionId")) || null
        ));
}

async function getDocsByRefs(refs) {
    const result = [];
    for (let offset = 0; offset < refs.length; offset += 400) {
        result.push(...await db.getAll(...refs.slice(offset, offset + 400)));
    }
    return result;
}

async function getParticipants(cardId, search) {
    if (cardId) {
        await requireCard(cardId);
    }
    const snapshots = await db.collection("participants").get();
    const membershipSnapshots = cardId
        ? await getDocsByRefs(snapshots.docs.map(item => memberRef(cardId, item.id)))
        : [];
    const membershipByParticipant = new Map(
        membershipSnapshots.filter(snapshot => snapshot.exists).map(snapshot => [snapshot.id, snapshot.data()])
    );
    const query = search.toLocaleLowerCase("ja");
    return snapshots.docs
        .map(snapshot => participantResponse(
            snapshot.id,
            snapshot.data(),
            cardId,
            membershipByParticipant.get(snapshot.id)
        ))
        .filter(participant => {
            const matchesSearch = !query
                || `${participant.name || ""} ${participant.creator_name || ""} ${participant.x_username || ""}`
                    .toLocaleLowerCase("ja").includes(query);
            return matchesSearch;
        })
        .sort((left, right) => (left.name || "").localeCompare(right.name || "", "ja"));
}

async function getCardParticipants(cardId) {
    await requireCard(cardId);
    const memberships = await cardRef(cardId).collection("participants").get();
    const participants = await getDocsByRefs(memberships.docs.map(item => participantRef(item.id)));
    const participantById = new Map(participants.map(snapshot => [snapshot.id, snapshot]));
    return memberships.docs.map(membership => {
        const participant = participantById.get(membership.id);
        if (!participant || !participant.exists) {
            throw new ApiError(409, "カードと参加者の関連データに不整合があります。");
        }
        const data = participant.data();
        return {
            card_participant_id: membership.id,
            card_id: cardId,
            participant_id: membership.id,
            checked_in_at: membership.get("checkedInAt") || null,
            name: data.name,
            creator_name: data.creatorName,
            x_username: data.Xusername || null,
            prefecture: data.prefecture || null,
            age: data.age === undefined ? null : data.age
        };
    }).sort((left, right) => (left.name || "").localeCompare(right.name || "", "ja"));
}

async function getSessions(cardId) {
    const { data: card } = await requireCard(cardId);
    const snapshots = await db.collection("sessions")
        .where("cardId", "==", cardId)
        .orderBy("startsAt", "asc")
        .get();
    const results = [];
    for (const snapshot of snapshots.docs) {
        const attendanceCount = (await snapshot.ref.collection("attendances").get()).size;
        results.push(sessionResponse(snapshot.id, snapshot.data(), card.activeSessionId, attendanceCount));
    }
    return results;
}

async function getAttendanceList(sessionId, collectionName) {
    const { data: session } = await requireSession(sessionId);
    const attendanceCollection = sessionRef(sessionId).collection(collectionName);
    const orderField = collectionName === "attendances" ? "attendanceOrder" : "checkedAt";
    const snapshots = await attendanceCollection.orderBy(orderField, "asc").get();
    const participantSnapshots = await getDocsByRefs(snapshots.docs.map(item => participantRef(item.id)));
    const participantsById = new Map(participantSnapshots.map(snapshot => [snapshot.id, snapshot]));
    const records = snapshots.docs.map(snapshot => {
        const participant = participantsById.get(snapshot.id);
        if (!participant || !participant.exists) {
            throw new ApiError(409, "参加者と登録情報に不整合があります。");
        }
        const participantData = participant.data();
        const data = snapshot.data();
        return {
            participant_id: snapshot.id,
            name: participantData.name,
            creator_name: participantData.creatorName,
            occurred_at: collectionName === "attendances" ? data.registeredAt : data.checkedAt,
            attendance_order: collectionName === "attendances" ? data.attendanceOrder : null
        };
    });
    return { session: session.name, records };
}

async function getRollcallStatus(sessionId) {
    const { data: session } = await requireSession(sessionId);
    const memberships = await cardRef(session.cardId).collection("participants").get();
    const [participants, attendanceRecords, rollcallRecords] = await Promise.all([
        getDocsByRefs(memberships.docs.map(item => participantRef(item.id))),
        sessionRef(sessionId).collection("attendances").get(),
        sessionRef(sessionId).collection("rollcalls").get()
    ]);
    const participantsById = new Map(participants.map(snapshot => [snapshot.id, snapshot]));
    const attendanceById = new Map(attendanceRecords.docs.map(snapshot => [snapshot.id, snapshot.data()]));
    const rollcallById = new Map(rollcallRecords.docs.map(snapshot => [snapshot.id, snapshot.data()]));
    const records = memberships.docs.map(membership => {
        const participant = participantsById.get(membership.id);
        if (!participant || !participant.exists) {
            throw new ApiError(409, "カードと参加者の関連データに不整合があります。");
        }
        const attendance = attendanceById.get(membership.id);
        const rollcall = rollcallById.get(membership.id);
        return {
            participant_id: membership.id,
            name: participant.get("name"),
            creator_name: participant.get("creatorName"),
            registered_at: attendance ? attendance.registeredAt : null,
            checked_at: rollcall ? rollcall.checkedAt : null,
            is_checked: Boolean(rollcall)
        };
    }).sort((left, right) => (left.name || "").localeCompare(right.name || "", "ja"));
    return { session: session.name, participants: records };
}

async function getQrList(cardId, sessionId) {
    await requireCard(cardId);
    await requireSession(sessionId, cardId);
    const snapshots = await db.collection("qrs")
        .where("cardId", "==", cardId)
        .where("sessionId", "==", sessionId)
        .get();
    const participants = await getDocsByRefs(snapshots.docs.map(item => participantRef(item.get("participantId"))));
    const participantsById = new Map(participants.map(snapshot => [snapshot.id, snapshot]));
    return snapshots.docs.map(snapshot => {
        const data = snapshot.data();
        const participant = participantsById.get(data.participantId);
        return {
            id: snapshot.id,
            card_id: data.cardId,
            participant_id: data.participantId,
            session_id: data.sessionId,
            expires_at: data.expiresAt,
            is_active: data.isActive === true,
            issued_at: data.issuedAt,
            name: participant && participant.exists ? participant.get("name") : ""
        };
    }).sort((left, right) => (left.name || "").localeCompare(right.name || "", "ja"));
}

async function deleteQrSnapshots(snapshots) {
    for (let offset = 0; offset < snapshots.length; offset += 200) {
        const batch = db.batch();
        for (const snapshot of snapshots.slice(offset, offset + 200)) {
            batch.delete(snapshot.ref);
            const tokenHash = snapshot.get("tokenHash");
            if (tokenHash) {
                batch.delete(db.collection("qrTokens").doc(tokenHash));
            }
        }
        await batch.commit();
    }
}

async function deleteQrsForCard(cardId, sessionId = null, participantId = null) {
    let query = db.collection("qrs").where("cardId", "==", cardId);
    if (sessionId) {
        query = query.where("sessionId", "==", sessionId);
    }
    const snapshots = await query.get();
    const selected = participantId
        ? snapshots.docs.filter(snapshot => snapshot.get("participantId") === participantId)
        : snapshots.docs;
    await deleteQrSnapshots(selected);
}

async function deleteCard(cardId, body) {
    if (body.confirm !== true) {
        throw new ApiError(400, "削除確認が必要です。");
    }
    const { ref } = await requireCard(cardId);
    await ref.update({ deleting: true, updatedAt: FieldValue.serverTimestamp() });
    await deleteQrsForCard(cardId);
    const sessions = await db.collection("sessions").where("cardId", "==", cardId).get();
    for (const session of sessions.docs) {
        await db.recursiveDelete(session.ref);
    }
    await db.recursiveDelete(ref);
    return { deleted: true };
}

async function deleteSession(sessionId, body) {
    if (body.confirm !== true) {
        throw new ApiError(400, "削除確認が必要です。");
    }
    const { ref, data } = await requireSession(sessionId);
    const { ref: parentRef } = await requireCard(data.cardId);
    await db.runTransaction(async transaction => {
        const cardSnapshot = await transaction.get(parentRef);
        if (!cardSnapshot.exists) {
            throw new ApiError(404, "カードが見つかりません。");
        }
        if (cardSnapshot.get("activeSessionId") === sessionId) {
            transaction.update(parentRef, {
                activeSessionId: null,
                updatedAt: FieldValue.serverTimestamp()
            });
        }
    });
    await deleteQrsForCard(data.cardId, sessionId);
    await db.recursiveDelete(ref);
    return { deleted: true };
}

async function removeCardParticipant(cardId, participantId, body) {
    if (body.confirm !== true) {
        throw new ApiError(400, "削除確認が必要です。");
    }
    const { ref: membership } = await requireCard(cardId);
    const member = memberRef(cardId, participantId);
    const memberSnapshot = await member.get();
    if (!memberSnapshot.exists) {
        throw new ApiError(404, "カード参加者の関連が見つかりません。");
    }
    const sessions = await db.collection("sessions").where("cardId", "==", cardId).get();
    await deleteQrsForCard(cardId, null, participantId);
    for (const session of sessions.docs) {
        await Promise.all([
            session.ref.collection("attendances").doc(participantId).delete(),
            session.ref.collection("rollcalls").doc(participantId).delete()
        ]);
    }
    await membership.collection("participants").doc(participantId).delete();
    return { deleted: true };
}

function validateSource(participants, creatorAuth) {
    const issues = [];
    const recordKey = record => sha256(record.ref.path).slice(0, 16);
    const participantRequired = [
        "creatorName", "Xusername", "age", "prefecture", "authCode",
        "message", "privacyAgree", "privacyAgreed", "createdAt", "name", "question"
    ];
    const nullable = new Set(["Xusername", "age", "prefecture", "message", "question"]);

    for (const snapshot of participants) {
        const data = snapshot.data();
        for (const field of participantRequired) {
            if (!(field in data)) {
                issues.push({ record: recordKey(snapshot), field, code: "missing_field" });
                continue;
            }
            const value = data[field];
            if (value === null && nullable.has(field)) {
                continue;
            }
            if (["creatorName", "authCode", "name"].includes(field) && typeof value !== "string") {
                issues.push({ record: recordKey(snapshot), field, code: "invalid_type" });
            }
            if (field === "createdAt" && !(value instanceof Timestamp)) {
                issues.push({ record: recordKey(snapshot), field, code: "invalid_type" });
            }
            if (["privacyAgree", "privacyAgreed"].includes(field) && typeof value !== "boolean") {
                issues.push({ record: recordKey(snapshot), field, code: "invalid_type" });
            }
            if (nullable.has(field) && value !== null && value !== undefined) {
                const validAge = field === "age"
                    && (typeof value === "string" || (typeof value === "number" && Number.isFinite(value)));
                if (!validAge && typeof value !== "string") {
                    issues.push({ record: recordKey(snapshot), field, code: "invalid_type" });
                }
            }
        }
    }

    const creatorByCode = new Map();
    for (const snapshot of creatorAuth) {
        const data = snapshot.data();
        const code = data.authCode;
        if (
            typeof code !== "string"
            || typeof data.creatorName !== "string"
            || !(data.expiresAt instanceof Timestamp)
            || typeof data.used !== "boolean"
        ) {
            issues.push({ record: recordKey(snapshot), field: null, code: "invalid_creator_auth_record" });
            continue;
        }
        const key = sha256(code);
        if (creatorByCode.has(key)) {
            issues.push({ record: recordKey(snapshot), field: "authCode", code: "duplicate_creator_auth_code" });
        } else {
            creatorByCode.set(key, snapshot);
        }
    }

    for (const snapshot of participants) {
        const data = snapshot.data();
        const key = typeof data.authCode === "string" ? sha256(data.authCode) : "";
        const matches = creatorByCode.has(key) ? [creatorByCode.get(key)] : [];
        if (!matches.length) {
            issues.push({ record: recordKey(snapshot), field: "authCode", code: "creator_auth_not_found" });
            continue;
        }
        if (matches[0].get("expiresAt").toDate() <= new Date()) {
            issues.push({ record: recordKey(snapshot), field: "expiresAt", code: "creator_auth_expired" });
        }
        if (matches[0].get("used") !== true) {
            issues.push({ record: recordKey(snapshot), field: "authCode", code: "creator_auth_not_used" });
        }
    }

    if (issues.length) {
        throw new ApiError(422, "EventIT Firestoreデータに確認が必要な項目があります。", issues);
    }
    return { creatorByCode, issues };
}

async function syncParticipants() {
    let sourceParticipants;
    let sourceCreatorAuth;
    try {
        [sourceParticipants, sourceCreatorAuth] = await Promise.all([
            sourceDb.collection("participants").get(),
            sourceDb.collection("creator_auth").get()
        ]);
    } catch {
        throw new ApiError(503, "EventIT Firestoreの読み取りに失敗しました。");
    }
    validateSource(sourceParticipants.docs, sourceCreatorAuth.docs);
    const syncedAt = Timestamp.now();
    const writes = [];

    for (const snapshot of sourceCreatorAuth.docs) {
        const data = snapshot.data();
        const authCodeHash = sha256(data.authCode);
        writes.push({
            ref: db.collection("creator_auth").doc(authCodeHash),
            data: {
                authCodeHash,
                creatorName: data.creatorName,
                expiresAt: data.expiresAt,
                used: data.used,
                sourceDocumentHash: sha256(snapshot.ref.path),
                syncedAt
            }
        });
    }
    for (const snapshot of sourceParticipants.docs) {
        const data = snapshot.data();
        const id = sha256(snapshot.ref.path);
        writes.push({
            ref: participantRef(id),
            data: {
                sourceDocumentHash: id,
                creatorName: data.creatorName,
                Xusername: data.Xusername,
                age: data.age,
                prefecture: data.prefecture,
                authCodeHash: sha256(data.authCode),
                message: data.message,
                privacyAgree: data.privacyAgree,
                privacyAgreed: data.privacyAgreed,
                createdAt: data.createdAt,
                name: data.name,
                question: data.question,
                syncedAt
            }
        });
    }

    for (let offset = 0; offset < writes.length; offset += 400) {
        const batch = db.batch();
        for (const write of writes.slice(offset, offset + 400)) {
            batch.set(write.ref, write.data, { merge: true });
        }
        await batch.commit();
    }
    return {
        participants_synced: sourceParticipants.size,
        creator_auth_synced: sourceCreatorAuth.size,
        synced_at: syncedAt.toDate().toISOString()
    };
}

async function dashboard(cardId) {
    const { data: card } = await requireCard(cardId);
    const [members, sessions] = await Promise.all([
        cardRef(cardId).collection("participants").get(),
        db.collection("sessions").where("cardId", "==", cardId).orderBy("startsAt", "asc").get()
    ]);
    const checkedInCount = members.docs.filter(snapshot => Boolean(snapshot.get("checkedInAt"))).length;
    const sessionStats = [];
    for (const session of sessions.docs) {
        const [attendances, rollcalls] = await Promise.all([
            session.ref.collection("attendances").get(),
            session.ref.collection("rollcalls").get()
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
    return {
        card_id: cardId,
        participant_count: members.size,
        checked_in_count: checkedInCount,
        sessions: sessionStats,
        active_session_id: card.activeSessionId || null
    };
}

async function issueQr(req, body) {
    const cardId = documentId(body.card_id, "カードID");
    const participantId = documentId(body.participant_id, "参加者ID");
    const sessionId = documentId(body.session_id, "セッションID");
    const { ref: parentRef } = await requireCard(cardId);
    const sessionDocument = await requireSession(sessionId, cardId);
    const membership = memberRef(cardId, participantId);
    const qrId = sha256(`${cardId}:${sessionId}:${participantId}`);
    const qrRef = db.collection("qrs").doc(qrId);
    const { token, tokenHash } = createToken();
    const tokenRef = db.collection("qrTokens").doc(tokenHash);
    const baseUrl = publicOrigin(req);

    const initialExpiresAt = sessionDocument.data.endsAt;
    if (
        !(initialExpiresAt instanceof Timestamp)
        || initialExpiresAt.toDate() <= new Date()
        || sessionDocument.data.status === "completed"
    ) {
        throw new ApiError(409, "終了済みセッションにはQRを発行できません。");
    }

    const now = Timestamp.now();
    const url = `${baseUrl}/html/home/qr-entry.html#t=${encodeURIComponent(token)}`;
    const image = await QRCode.toDataURL(url, { errorCorrectionLevel: "H" });
    const expiresAt = await db.runTransaction(async transaction => {
        const [cardSnapshot, sessionSnapshot, memberSnapshot, oldQrSnapshot] = await Promise.all([
            transaction.get(parentRef),
            transaction.get(sessionDocument.ref),
            transaction.get(membership),
            transaction.get(qrRef)
        ]);
        if (!cardSnapshot.exists || cardSnapshot.get("deleting") === true) {
            throw new ApiError(404, "カードが見つかりません。");
        }
        if (cardSnapshot.get("status") === "archived") {
            throw new ApiError(409, "アーカイブ済みカードにはQRを発行できません。");
        }
        if (!sessionSnapshot.exists || sessionSnapshot.get("cardId") !== cardId) {
            throw new ApiError(404, "セッションが見つかりません。");
        }
        const currentEndsAt = sessionSnapshot.get("endsAt");
        if (
            !(currentEndsAt instanceof Timestamp)
            || currentEndsAt.toMillis() <= Timestamp.now().toMillis()
            || sessionSnapshot.get("status") === "completed"
        ) {
            throw new ApiError(409, "終了済みセッションにはQRを発行できません。");
        }
        if (cardSnapshot.get("activeSessionId") !== sessionId) {
            throw new ApiError(409, "イベントで有効なセッションを選択してください。");
        }
        if (!memberSnapshot.exists) {
            throw new ApiError(409, "参加者をこのカードに割り当ててください。");
        }
        const oldTokenHash = oldQrSnapshot.exists ? oldQrSnapshot.get("tokenHash") : null;
        const oldTokenRef = oldTokenHash ? db.collection("qrTokens").doc(oldTokenHash) : null;
        const oldTokenSnapshot = oldTokenRef ? await transaction.get(oldTokenRef) : null;

        if (oldTokenRef && oldTokenSnapshot && oldTokenSnapshot.exists) {
            transaction.update(oldTokenRef, { isActive: false, updatedAt: now });
        }
        transaction.set(qrRef, {
            cardId,
            participantId,
            sessionId,
            tokenHash,
            expiresAt: currentEndsAt,
            isActive: true,
            issuedAt: now,
            updatedAt: now
        });
        transaction.create(tokenRef, {
            qrId,
            cardId,
            participantId,
            sessionId,
            expiresAt: currentEndsAt,
            isActive: true,
            createdAt: now
        });
        return currentEndsAt;
    });

    return {
        id: qrId,
        url,
        image,
        expires_at: expiresAt
    };
}

function publicOrigin(req) {
    const configured = process.env.PUBLIC_BASE_URL || PUBLIC_BASE_URL_PARAM.value();
    if (configured) {
        let parsed;
        try {
            parsed = new URL(configured);
        } catch {
            throw new ApiError(503, "公開URLの設定が正しくありません。");
        }
        if (
            !["http:", "https:"].includes(parsed.protocol)
            || parsed.username
            || parsed.password
            || parsed.search
            || parsed.hash
            || parsed.pathname !== "/"
            || (parsed.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(parsed.hostname))
        ) {
            throw new ApiError(503, "公開URLにはHTTPSが必要です。");
        }
        return parsed.origin;
    }
    const forwardedHost = req.get("x-forwarded-host");
    const host = (forwardedHost || req.get("host") || "").split(",")[0].trim();
    const forwardedProtocol = req.get("x-forwarded-proto");
    const protocol = (forwardedProtocol || req.protocol || "").split(",")[0].trim().toLowerCase();
    if (!host || !["http", "https"].includes(protocol)) {
        throw new ApiError(503, "公開URLを確認できません。");
    }
    const hostname = host.split(":")[0].toLowerCase();
    const localHost = ["localhost", "127.0.0.1"].includes(hostname);
    const firebaseHost = hostname.endsWith(".web.app") || hostname.endsWith(".firebaseapp.com");
    if (!localHost && !firebaseHost) {
        throw new ApiError(503, "公開URLを確認できません。");
    }
    if (protocol !== "https" && !localHost) {
        throw new ApiError(503, "公開URLにはHTTPSが必要です。");
    }
    return `${protocol}://${host}`;
}

async function validatePublicQr(token) {
    if (typeof token !== "string" || !/^[A-Za-z0-9_-]{40,64}$/.test(token)) {
        throw new ApiError(404, "QRコードが見つかりません。");
    }
    const tokenHash = sha256(token);
    const tokenRef = db.collection("qrTokens").doc(tokenHash);
    const tokenSnapshot = await tokenRef.get();
    if (!tokenSnapshot.exists || tokenSnapshot.get("isActive") !== true) {
        throw new ApiError(404, "QRコードが見つかりません。");
    }
    const tokenData = tokenSnapshot.data();
    if (
        typeof tokenData.qrId !== "string"
        || !/^[a-f0-9]{64}$/.test(tokenData.qrId)
        || typeof tokenData.cardId !== "string"
        || !/^[A-Za-z0-9_-]{1,128}$/.test(tokenData.cardId)
        || typeof tokenData.sessionId !== "string"
        || !/^[A-Za-z0-9_-]{1,128}$/.test(tokenData.sessionId)
        || typeof tokenData.participantId !== "string"
        || !/^[A-Za-z0-9_-]{1,128}$/.test(tokenData.participantId)
        || !(tokenData.expiresAt instanceof Timestamp)
    ) {
        throw new ApiError(410, "QRコードの情報に不整合があります。");
    }
    const qrSnapshot = await db.collection("qrs").doc(tokenData.qrId).get();
    if (
        !qrSnapshot.exists
        || qrSnapshot.get("tokenHash") !== tokenHash
        || qrSnapshot.get("isActive") !== true
        || qrSnapshot.get("cardId") !== tokenData.cardId
        || qrSnapshot.get("sessionId") !== tokenData.sessionId
        || qrSnapshot.get("participantId") !== tokenData.participantId
        || !(qrSnapshot.get("expiresAt") instanceof Timestamp)
        || qrSnapshot.get("expiresAt").toMillis() !== tokenData.expiresAt.toMillis()
    ) {
        throw new ApiError(410, "このQRコードは無効です。");
    }
    const [cardSnapshot, sessionSnapshot, membershipSnapshot, participantSnapshot] = await Promise.all([
        cardRef(tokenData.cardId).get(),
        sessionRef(tokenData.sessionId).get(),
        memberRef(tokenData.cardId, tokenData.participantId).get(),
        participantRef(tokenData.participantId).get()
    ]);
    const qr = qrSnapshot.data();
    const card = cardSnapshot.data();
    const session = sessionSnapshot.data();
    if (
        !cardSnapshot.exists
        || card.deleting === true
        || !sessionSnapshot.exists
        || !membershipSnapshot.exists
        || !participantSnapshot.exists
        || session.cardId !== tokenData.cardId
        || qr.cardId !== tokenData.cardId
        || qr.sessionId !== tokenData.sessionId
        || qr.participantId !== tokenData.participantId
        || card.status === "archived"
        || session.status === "completed"
    ) {
        throw new ApiError(410, "対象データが見つかりません。");
    }
    const now = Timestamp.now();
    if (
        card.activeSessionId !== tokenData.sessionId
        || !(qr.expiresAt instanceof Timestamp)
        || qr.expiresAt.toMillis() <= now.toMillis()
        || tokenData.expiresAt.toMillis() <= now.toMillis()
        || !(session.endsAt instanceof Timestamp)
        || session.endsAt.toMillis() <= now.toMillis()
    ) {
        throw new ApiError(410, "このQRコードは有効期限切れです。");
    }
    const [attendance, rollcall] = await Promise.all([
        attendanceRef(tokenData.sessionId, tokenData.participantId).get(),
        rollcallRef(tokenData.sessionId, tokenData.participantId).get()
    ]);
    if (rollcall.exists && !attendance.exists) {
        throw new ApiError(409, "集合・点呼情報に不整合があります。");
    }
    return {
        tokenHash,
        tokenData,
        qr,
        card,
        session,
        membership: membershipSnapshot.data(),
        participant: participantSnapshot.data(),
        attendance: attendance.exists,
        rollcall: rollcall.exists
    };
}

async function previewQr(body) {
    const data = await validatePublicQr(body.token);
    return {
        participant: {
            name: data.participant.name,
            creator_name: data.participant.creatorName
        },
        card: { id: data.tokenData.cardId, name: data.card.name },
        session: { id: data.tokenData.sessionId, name: data.session.name },
        next_step: nextStep({
            checkedInAt: data.membership.checkedInAt,
            hasAttendance: data.attendance,
            hasRollcall: data.rollcall
        })
    };
}

async function processQr(body) {
    const token = body.token;
    if (typeof token !== "string" || !/^[A-Za-z0-9_-]{40,64}$/.test(token)) {
        throw new ApiError(404, "QRコードが見つかりません。");
    }
    const expectedStep = validateExpectedStep(body.expected_step);
    const tokenHash = typeof token === "string" ? sha256(token) : "";
    const operationId = requestId(body.request_id);
    const tokenRef = db.collection("qrTokens").doc(tokenHash);

    return db.runTransaction(async transaction => {
        const tokenSnapshot = await transaction.get(tokenRef);
        if (!tokenSnapshot.exists || tokenSnapshot.get("isActive") !== true) {
            throw new ApiError(404, "QRコードが見つかりません。");
        }
        const tokenData = tokenSnapshot.data();
        if (
            typeof tokenData.qrId !== "string"
            || !/^[a-f0-9]{64}$/.test(tokenData.qrId)
            || typeof tokenData.cardId !== "string"
            || !/^[A-Za-z0-9_-]{1,128}$/.test(tokenData.cardId)
            || typeof tokenData.sessionId !== "string"
            || !/^[A-Za-z0-9_-]{1,128}$/.test(tokenData.sessionId)
            || typeof tokenData.participantId !== "string"
            || !/^[A-Za-z0-9_-]{1,128}$/.test(tokenData.participantId)
            || !(tokenData.expiresAt instanceof Timestamp)
        ) {
            throw new ApiError(410, "QRコードの情報に不整合があります。");
        }
        const qrRef = db.collection("qrs").doc(tokenData.qrId);
        const cardDocument = cardRef(tokenData.cardId);
        const sessionDocument = sessionRef(tokenData.sessionId);
        const membership = memberRef(tokenData.cardId, tokenData.participantId);
        const attendance = attendanceRef(tokenData.sessionId, tokenData.participantId);
        const rollcall = rollcallRef(tokenData.sessionId, tokenData.participantId);
        const requestRef = sessionDocument.collection("requests")
            .doc(sha256(`${tokenData.qrId}:${operationId}`));
        const [
            qrSnapshot,
            cardSnapshot,
            sessionSnapshot,
            memberSnapshot,
            attendanceSnapshot,
            rollcallSnapshot,
            requestSnapshot
        ] = await Promise.all([
            transaction.get(qrRef),
            transaction.get(cardDocument),
            transaction.get(sessionDocument),
            transaction.get(membership),
            transaction.get(attendance),
            transaction.get(rollcall),
            transaction.get(requestRef)
        ]);

        if (requestSnapshot.exists) {
            return requestSnapshot.get("response");
        }
        if (
            !qrSnapshot.exists
            || qrSnapshot.get("tokenHash") !== tokenHash
            || qrSnapshot.get("isActive") !== true
            || qrSnapshot.get("cardId") !== tokenData.cardId
            || qrSnapshot.get("sessionId") !== tokenData.sessionId
            || qrSnapshot.get("participantId") !== tokenData.participantId
            || !cardSnapshot.exists
            || cardSnapshot.get("deleting") === true
            || cardSnapshot.get("status") === "archived"
            || !sessionSnapshot.exists
            || sessionSnapshot.get("cardId") !== tokenData.cardId
            || sessionSnapshot.get("status") === "completed"
            || !memberSnapshot.exists
        ) {
            throw new ApiError(410, "対象データが見つかりません。");
        }
        const now = Timestamp.now();
        const qrExpiresAt = qrSnapshot.get("expiresAt");
        const tokenExpiresAt = tokenSnapshot.get("expiresAt");
        const sessionEndsAt = sessionSnapshot.get("endsAt");
        if (
            cardSnapshot.get("activeSessionId") !== tokenData.sessionId
            || !(qrExpiresAt instanceof Timestamp)
            || qrExpiresAt.toMillis() <= now.toMillis()
            || !(tokenExpiresAt instanceof Timestamp)
            || tokenExpiresAt.toMillis() !== qrExpiresAt.toMillis()
            || tokenExpiresAt.toMillis() <= now.toMillis()
            || !(sessionEndsAt instanceof Timestamp)
            || sessionEndsAt.toMillis() <= now.toMillis()
        ) {
            throw new ApiError(410, "このQRコードは有効期限切れです。");
        }
        if (rollcallSnapshot.exists && !attendanceSnapshot.exists) {
            throw new ApiError(409, "集合・点呼情報に不整合があります。");
        }

        const currentStep = nextStep({
            checkedInAt: memberSnapshot.get("checkedInAt"),
            hasAttendance: attendanceSnapshot.exists,
            hasRollcall: rollcallSnapshot.exists
        });
        if (currentStep === "complete") {
            return { step: "complete", already_processed: true };
        }
        assertExpectedStep(currentStep, expectedStep);

        let response;
        if (currentStep === "reception") {
            transaction.update(membership, {
                checkedInAt: now,
                receptionRequestId: operationId,
                updatedAt: now
            });
            response = { step: "reception", already_processed: false };
        } else if (currentStep === "attendance") {
            const previousSequence = sessionSnapshot.get("attendanceSequence") || 0;
            if (!Number.isSafeInteger(previousSequence) || previousSequence < 0) {
                throw new ApiError(409, "集合順データに不整合があります。");
            }
            const sequence = previousSequence + 1;
            transaction.create(attendance, {
                cardId: tokenData.cardId,
                participantId: tokenData.participantId,
                sessionId: tokenData.sessionId,
                attendanceOrder: sequence,
                registeredAt: now,
                requestId: operationId
            });
            transaction.update(sessionDocument, { attendanceSequence: sequence, updatedAt: now });
            response = {
                step: "attendance",
                already_processed: false,
                attendance_order: sequence
            };
        } else {
            transaction.create(rollcall, {
                cardId: tokenData.cardId,
                participantId: tokenData.participantId,
                sessionId: tokenData.sessionId,
                checkedAt: now,
                requestId: operationId
            });
            response = { step: "rollcall", already_processed: false };
        }
        transaction.create(requestRef, { response, createdAt: now });
        return response;
    });
}

async function handleAdmin(method, path, query, body, req) {
    if (method === "GET" && path === "/api/admin/cards") {
        return [200, { cards: await getCards() }];
    }
    if (method === "POST" && path === "/api/admin/cards") {
        const name = requiredText(body, "name", "カード名");
        const eventDate = optionalDate(body.event_date, "イベント");
        const status = body.status || "active";
        if (!["active", "archived"].includes(status)) {
            throw new ApiError(400, "カード状態が正しくありません。");
        }
        const ref = db.collection("cards").doc(crypto.randomUUID());
        await ref.set({
            name,
            eventDate,
            status,
            activeSessionId: null,
            createdAt: FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp()
        });
        return [201, { id: ref.id }];
    }

    let match = path.match(new RegExp(`^/api/admin/cards/(${ID_PATTERN})$`));
    if (match) {
        const cardId = documentId(match[1], "カードID");
        if (method === "GET") {
            const { data: card } = await requireCard(cardId);
            const activeSessionName = card.activeSessionId
                ? (await sessionRef(card.activeSessionId).get()).get("name") || null
                : null;
            return [200, { card: cardResponse(cardId, card, activeSessionName) }];
        }
        if (method === "PUT" || method === "PATCH") {
            const name = requiredText(body, "name", "カード名");
            const eventDate = optionalDate(body.event_date, "イベント");
            const status = body.status || "active";
            if (!["active", "archived"].includes(status)) {
                throw new ApiError(400, "カード状態が正しくありません。");
            }
            const { ref } = await requireCard(cardId);
            await ref.update({
                name,
                eventDate,
                status,
                updatedAt: FieldValue.serverTimestamp()
            });
            return [200, { id: cardId }];
        }
        if (method === "DELETE") {
            return [200, await deleteCard(cardId, body)];
        }
    }

    match = path.match(new RegExp(`^/api/admin/cards/(${ID_PATTERN})/active-session$`));
    if (match && method === "POST") {
        const cardId = documentId(match[1], "カードID");
        const card = await requireCard(cardId);
        const sessionId = body.session_id === null || body.session_id === undefined
            ? null
            : documentId(body.session_id, "セッションID");
        if (sessionId) {
            const session = await requireSession(sessionId, cardId);
            if (session.data.status === "completed") {
                throw new ApiError(409, "終了済みセッションは有効化できません。");
            }
        }
        await card.ref.update({
            activeSessionId: sessionId,
            updatedAt: FieldValue.serverTimestamp()
        });
        return [200, { card_id: cardId, active_session_id: sessionId }];
    }

    if (method === "GET" && path === "/api/admin/dashboard") {
        const cardId = documentId(queryValue(query, "card_id"), "カードID");
        return [200, await dashboard(cardId)];
    }
    if (method === "GET" && path === "/api/admin/participants") {
        const rawCardId = queryValue(query, "card_id");
        const cardId = rawCardId ? documentId(rawCardId, "カードID") : null;
        const search = String(queryValue(query, "q") || "").trim();
        return [200, { participants: await getParticipants(cardId, search) }];
    }
    if (method === "POST" && path === "/api/admin/participants/sync") {
        return [200, await syncParticipants()];
    }

    match = path.match(new RegExp(`^/api/admin/participants/(${ID_PATTERN})$`));
    if (match && method === "GET") {
        const participantId = documentId(match[1], "参加者ID");
        const participant = await participantRef(participantId).get();
        if (!participant.exists) {
            throw new ApiError(404, "参加者が見つかりません。");
        }
        const cards = await db.collection("cards").get();
        const participantCards = [];
        for (const card of cards.docs) {
            const membership = await memberRef(card.id, participantId).get();
            if (membership.exists) {
                participantCards.push({
                    id: card.id,
                    name: card.get("name"),
                    checked_in_at: membership.get("checkedInAt") || null
                });
            }
        }
        return [200, {
            participant: participantResponse(participantId, participant.data()),
            cards: participantCards
        }];
    }

    if (method === "POST" && path === "/api/admin/card-participants") {
        const cardId = documentId(body.card_id, "カードID");
        const { ref: parentRef } = await requireCard(cardId);
        if (!Array.isArray(body.participant_ids) || !body.participant_ids.length) {
            throw new ApiError(400, "参加者を選択してください。");
        }
        const participantIds = [...new Set(body.participant_ids.map(id => documentId(id, "参加者ID")))].sort();
        const participantSnapshots = await getDocsByRefs(participantIds.map(participantRef));
        if (participantSnapshots.some(snapshot => !snapshot.exists)) {
            throw new ApiError(404, "参加者が見つかりません。");
        }
        const membershipRefs = participantIds.map(id => parentRef.collection("participants").doc(id));
        const memberships = await getDocsByRefs(membershipRefs);
        let assigned = 0;
        for (let offset = 0; offset < memberships.length; offset += 400) {
            const batch = db.batch();
            let batchCount = 0;
            memberships.slice(offset, offset + 400).forEach((snapshot, index) => {
                if (!snapshot.exists) {
                    const participantIndex = offset + index;
                    batch.create(membershipRefs[participantIndex], {
                        participantId: participantIds[participantIndex],
                        checkedInAt: null,
                        createdAt: FieldValue.serverTimestamp(),
                        updatedAt: FieldValue.serverTimestamp()
                    });
                    assigned += 1;
                    batchCount += 1;
                }
            });
            if (batchCount) {
                await batch.commit();
            }
        }
        return [200, { assigned }];
    }

    if (method === "GET" && path === "/api/admin/card-participants") {
        const cardId = documentId(queryValue(query, "card_id"), "カードID");
        return [200, { participants: await getCardParticipants(cardId) }];
    }
    match = path.match(new RegExp(`^/api/admin/card-participants/(${ID_PATTERN})$`));
    if (match && method === "DELETE") {
        const participantId = documentId(match[1], "参加者ID");
        const cardId = documentId(body.card_id, "カードID");
        return [200, await removeCardParticipant(cardId, participantId, body)];
    }

    if (method === "GET" && path === "/api/admin/sessions") {
        const cardId = documentId(queryValue(query, "card_id"), "カードID");
        return [200, { sessions: await getSessions(cardId) }];
    }
    if (method === "POST" && path === "/api/admin/sessions") {
        const cardId = documentId(body.card_id, "カードID");
        await requireCard(cardId);
        const name = requiredText(body, "name", "セッション名");
        const startsAt = optionalDateTime(body.starts_at, "開始日時");
        const endsAt = optionalDateTime(body.ends_at, "終了日時");
        if (startsAt && endsAt && endsAt < startsAt) {
            throw new ApiError(400, "終了日時は開始日時以降にしてください。");
        }
        const status = body.status || "scheduled";
        if (!["scheduled", "active", "completed"].includes(status)) {
            throw new ApiError(400, "セッション状態が正しくありません。");
        }
        const ref = db.collection("sessions").doc(crypto.randomUUID());
        await ref.set({
            cardId,
            name,
            startsAt: timestamp(startsAt),
            endsAt: timestamp(endsAt),
            status,
            attendanceSequence: 0,
            createdAt: FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp()
        });
        return [201, { id: ref.id, card_id: cardId }];
    }
    match = path.match(new RegExp(`^/api/admin/sessions/(${ID_PATTERN})$`));
    if (match) {
        const sessionId = documentId(match[1], "セッションID");
        if (method === "GET") {
            const { data } = await requireSession(sessionId);
            return [200, { session: sessionResponse(sessionId, data) }];
        }
        if (method === "PUT" || method === "PATCH") {
            const { ref, data } = await requireSession(sessionId);
            const name = requiredText(body, "name", "セッション名");
            const startsAt = optionalDateTime(body.starts_at, "開始日時");
            const endsAt = optionalDateTime(body.ends_at, "終了日時");
            if (startsAt && endsAt && endsAt < startsAt) {
                throw new ApiError(400, "終了日時は開始日時以降にしてください。");
            }
            const status = body.status || "scheduled";
            if (!["scheduled", "active", "completed"].includes(status)) {
                throw new ApiError(400, "セッション状態が正しくありません。");
            }
            await ref.update({
                name,
                startsAt: timestamp(startsAt),
                endsAt: timestamp(endsAt),
                status,
                updatedAt: FieldValue.serverTimestamp()
            });
            return [200, { id: sessionId, card_id: data.cardId }];
        }
        if (method === "DELETE") {
            return [200, await deleteSession(sessionId, body)];
        }
    }

    if (method === "GET" && path === "/api/admin/attendances") {
        const sessionId = documentId(queryValue(query, "session_id"), "セッションID");
        return [200, await getAttendanceList(sessionId, "attendances")];
    }
    if (method === "GET" && path === "/api/admin/attendance-detail") {
        const sessionId = documentId(queryValue(query, "session_id"), "セッションID");
        const participantId = documentId(queryValue(query, "participant_id"), "参加者ID");
        const { data: session } = await requireSession(sessionId);
        const [attendance, participant, card] = await Promise.all([
            attendanceRef(sessionId, participantId).get(),
            participantRef(participantId).get(),
            cardRef(session.cardId).get()
        ]);
        if (!attendance.exists || !participant.exists || !card.exists) {
            throw new ApiError(404, "集合情報が見つかりません。");
        }
        return [200, {
            attendance: {
                participant_id: participantId,
                card_id: session.cardId,
                session_id: sessionId,
                attendance_order: attendance.get("attendanceOrder"),
                registered_at: attendance.get("registeredAt"),
                name: participant.get("name"),
                creator_name: participant.get("creatorName"),
                card_name: card.get("name"),
                session_name: session.name
            }
        }];
    }
    if (method === "GET" && path === "/api/admin/rollcalls") {
        const sessionId = documentId(queryValue(query, "session_id"), "セッションID");
        return [200, await getRollcallStatus(sessionId)];
    }
    if (method === "GET" && path === "/api/admin/qrs") {
        const cardId = documentId(queryValue(query, "card_id"), "カードID");
        const sessionId = documentId(queryValue(query, "session_id"), "セッションID");
        return [200, { qrs: await getQrList(cardId, sessionId) }];
    }
    if (method === "POST" && path === "/api/admin/qrs/issue") {
        return [201, await issueQr(req, body)];
    }
    match = path.match(new RegExp(`^/api/admin/qrs/(${ID_PATTERN})/revoke$`));
    if (match && method === "POST") {
        const qrId = documentId(match[1], "QR ID");
        const qrRef = db.collection("qrs").doc(qrId);
        await db.runTransaction(async transaction => {
            const qr = await transaction.get(qrRef);
            if (!qr.exists) {
                throw new ApiError(404, "QRコードが見つかりません。");
            }
            const tokenHash = qr.get("tokenHash");
            const tokenRef = tokenHash ? db.collection("qrTokens").doc(tokenHash) : null;
            const tokenSnapshot = tokenRef ? await transaction.get(tokenRef) : null;
            transaction.update(qrRef, { isActive: false, updatedAt: FieldValue.serverTimestamp() });
            if (tokenRef && tokenSnapshot && tokenSnapshot.exists) {
                transaction.update(tokenRef, { isActive: false, updatedAt: FieldValue.serverTimestamp() });
            }
        });
        return [200, { revoked: true }];
    }

    throw new ApiError(404, "APIが見つかりません。");
}

async function handleRequest(req, res) {
    res.set("Cache-Control", "no-store");
    res.set("Referrer-Policy", "no-referrer");
    res.set("X-Content-Type-Options", "nosniff");

    if (req.method === "OPTIONS") {
        res.status(204).end();
        return;
    }
    const length = Number(req.get("Content-Length") || 0);
    if (!Number.isFinite(length) || length < 0 || length > MAX_BODY_SIZE) {
        throw new ApiError(413, "リクエストサイズが上限を超えています。");
    }
    const body = bodyValue(req);
    const path = req.path || new URL(req.url, "https://localhost").pathname;

    if (req.method === "POST" && path === "/api/auth/firebase") {
        await handleFirebaseLogin(req, res, body);
        return;
    }
    if (await handleQrRoute(req, res, body, { verifyAdmin, previewQr, processQr, sendJson })) {
        return;
    }
    if (path.startsWith("/api/admin/")) {
        await verifyAdmin(req);
        const [status, response] = await handleAdmin(req.method, path, req.query || {}, body, req);
        sendJson(res, status, response);
        return;
    }
    throw new ApiError(404, "APIが見つかりません。");
}

exports.api = onRequest(
    { region: DEFAULT_REGION, maxInstances: 10, timeoutSeconds: 60 },
    async (req, res) => {
        try {
            await handleRequest(req, res);
        } catch (error) {
            if (error instanceof ApiError) {
                sendJson(res, error.statusCode, {
                    message: error.message,
                    ...(error.issues ? { issues: error.issues } : {})
                });
                return;
            }
            console.error("api_failure", error && error.code ? String(error.code) : "unknown");
            sendJson(res, 500, { message: "処理を完了できませんでした。" });
        }
    }
);
