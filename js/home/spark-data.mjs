import { appPath } from "./site-path.js";

export function toIsoValues(value) {
    if (value && typeof value.toDate === "function") {
        return value.toDate().toISOString();
    }
    if (value instanceof Date) {
        return value.toISOString();
    }
    if (Array.isArray(value)) {
        return value.map(toIsoValues);
    }
    if (value && typeof value === "object") {
        return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, toIsoValues(item)]));
    }
    return value;
}

export function nextStep({ checkedInAt, hasAttendance, hasRollcall }) {
    if (!checkedInAt) return "reception";
    if (!hasAttendance) return "attendance";
    if (!hasRollcall) return "rollcall";
    return "complete";
}

export function createQrEntryUrl(origin, token, useEmulators = false) {
    const url = new URL(appPath("html/home/qr-entry.html"), origin);
    if (useEmulators) url.searchParams.set("emulator", "1");
    url.hash = new URLSearchParams({ t: token }).toString();
    return url.toString();
}

export function cardResponse(id, data, activeSessionName = null) {
    return toIsoValues({
        id,
        name: data.name || data.creatorName,
        event_date: data.eventDate || null,
        status: data.status,
        active_session_id: data.activeSessionId || null,
        active_session_name: activeSessionName,
        created_at: data.createdAt || null,
        updated_at: data.updatedAt || null
    });
}

export function sessionResponse(id, data, activeSessionId = null, attendanceCount = 0) {
    return toIsoValues({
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
    });
}

export function participantResponse(id, data, cardId = null, member = null) {
    return toIsoValues({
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
    });
}
