"use strict";

const crypto = require("node:crypto");
const { ApiError } = require("./domain");

const SOURCE_FIELDS = [
    "creatorName",
    "Xusername",
    "age",
    "prefecture",
    "message",
    "privacyAgree",
    "createdAt"
];

function isTimestamp(value) {
    return value
        && typeof value.toDate === "function"
        && Number.isFinite(value.toDate().getTime());
}

function sourceDocumentHash(snapshot) {
    return crypto.createHash("sha256").update(snapshot.ref.path).digest("hex");
}

function validateSource(participants) {
    const issues = [];

    for (const snapshot of participants) {
        const data = snapshot.data();
        const record = sourceDocumentHash(snapshot).slice(0, 16);
        if (typeof data.creatorName !== "string" || !data.creatorName.trim()) {
            issues.push({ record, field: "creatorName", code: "invalid_type" });
        }
        if (!isTimestamp(data.createdAt)) {
            issues.push({ record, field: "createdAt", code: "invalid_type" });
        }
        if (typeof data.privacyAgree !== "boolean") {
            issues.push({ record, field: "privacyAgree", code: "invalid_type" });
        }

        for (const field of ["Xusername", "prefecture", "message"]) {
            if (data[field] !== undefined && data[field] !== null && typeof data[field] !== "string") {
                issues.push({ record, field, code: "invalid_type" });
            }
        }
        const age = data.age;
        if (
            age !== undefined
            && age !== null
            && typeof age !== "string"
            && !(typeof age === "number" && Number.isFinite(age))
        ) {
            issues.push({ record, field: "age", code: "invalid_type" });
        }
    }

    if (issues.length) {
        throw new ApiError(422, "EventIT Firestoreデータに確認が必要な項目があります。", issues);
    }
}

async function syncParticipants({ sourceDb, db, Timestamp, FieldValue }) {
    if (process.env.FUNCTIONS_EMULATOR === "true" && !process.env.FIRESTORE_EMULATOR_HOST) {
        throw new ApiError(503, "ローカルFirestore Emulatorが起動していません。");
    }

    let sourceParticipants;
    try {
        sourceParticipants = await sourceDb.collection("participants").select(...SOURCE_FIELDS).get();
    } catch {
        throw new ApiError(503, "EventIT Firestoreの読み取りに失敗しました。");
    }
    validateSource(sourceParticipants.docs);

    const syncedAt = Timestamp.now();
    const writes = sourceParticipants.docs.map(snapshot => {
        const source = snapshot.data();
        const id = sourceDocumentHash(snapshot);
        return {
            ref: db.collection("participants").doc(id),
            data: {
                sourceDocumentHash: id,
                name: source.creatorName,
                creatorName: source.creatorName,
                Xusername: source.Xusername ?? null,
                age: source.age ?? null,
                prefecture: source.prefecture ?? null,
                message: source.message ?? null,
                privacyAgree: source.privacyAgree,
                createdAt: source.createdAt,
                syncedAt,
                authCodeHash: FieldValue.delete()
            }
        };
    });

    for (let offset = 0; offset < writes.length; offset += 400) {
        const batch = db.batch();
        for (const write of writes.slice(offset, offset + 400)) {
            batch.set(write.ref, write.data, { merge: true });
        }
        await batch.commit();
    }

    return {
        participants_synced: sourceParticipants.size,
        synced_at: syncedAt.toDate().toISOString()
    };
}

module.exports = { SOURCE_FIELDS, syncParticipants };
