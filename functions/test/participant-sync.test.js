"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { ApiError } = require("../domain");
const { SOURCE_FIELDS, syncParticipants } = require("../participant-sync");

const DELETE_FIELD = Symbol("delete-field");
const syncedAt = { toDate: () => new Date("2026-12-06T00:00:00.000Z") };
const createdAt = { toDate: () => new Date("2026-01-02T03:04:05.000Z") };

function createSourceDb(docs) {
    const calls = [];
    return {
        calls,
        collection(name) {
            calls.push({ type: "collection", name });
            return {
                select(...fields) {
                    calls.push({ type: "select", fields });
                    return {
                        async get() {
                            return { docs, size: docs.length };
                        }
                    };
                }
            };
        }
    };
}

function createDestinationDb() {
    const writes = [];
    return {
        writes,
        collection(name) {
            return {
                doc(id) {
                    return { collection: name, id };
                }
            };
        },
        batch() {
            const batchWrites = [];
            return {
                set(ref, data, options) {
                    batchWrites.push({ ref, data, options });
                },
                async commit() {
                    writes.push(...batchWrites);
                }
            };
        }
    };
}

function participantDoc(path, data) {
    return { ref: { path }, data: () => data };
}

test("sync reads only the participant projection and never copies auth codes", async () => {
    const sourceDb = createSourceDb([participantDoc("participants/source-1", {
        creatorName: "参加者A",
        Xusername: "@user",
        age: 30,
        prefecture: "東京都",
        message: "連絡事項",
        privacyAgree: true,
        createdAt,
        authCode: "must-not-be-read-or-copied"
    })]);
    const destinationDb = createDestinationDb();

    const result = await syncParticipants({
        sourceDb,
        db: destinationDb,
        Timestamp: { now: () => syncedAt },
        FieldValue: { delete: () => DELETE_FIELD }
    });

    assert.deepEqual(sourceDb.calls[0], { type: "collection", name: "participants" });
    assert.deepEqual(sourceDb.calls[1], { type: "select", fields: SOURCE_FIELDS });
    assert.equal(sourceDb.calls.some(call => call.name === "creator_auth"), false);
    assert.equal(SOURCE_FIELDS.includes("authCode"), false);
    assert.equal(SOURCE_FIELDS.includes("creator_auth"), false);
    assert.equal(result.participants_synced, 1);
    assert.equal(destinationDb.writes.length, 1);

    const { data } = destinationDb.writes[0];
    assert.equal(data.name, "参加者A");
    assert.equal(data.creatorName, "参加者A");
    assert.equal(data.authCode, undefined);
    assert.equal(data.authCodeHash, DELETE_FIELD);
    assert.equal(data.privacyAgree, true);
    assert.equal(data.message, "連絡事項");
});

test("sync rejects invalid source participant data without writing", async () => {
    const sourceDb = createSourceDb([participantDoc("participants/source-2", {
        creatorName: "",
        createdAt: "not-a-timestamp",
        privacyAgree: "yes"
    })]);
    const destinationDb = createDestinationDb();

    await assert.rejects(
        syncParticipants({
            sourceDb,
            db: destinationDb,
            Timestamp: { now: () => syncedAt },
            FieldValue: { delete: () => DELETE_FIELD }
        }),
        error => error instanceof ApiError
            && error.statusCode === 422
            && error.issues.length === 3
    );
    assert.equal(destinationDb.writes.length, 0);
});

test("sync reports source read failures without leaking source data", async () => {
    const sourceDb = {
        collection() {
            return {
                select() {
                    return { get: async () => { throw new Error("permission denied"); } };
                }
            };
        }
    };
    const destinationDb = createDestinationDb();

    await assert.rejects(
        syncParticipants({
            sourceDb,
            db: destinationDb,
            Timestamp: { now: () => syncedAt },
            FieldValue: { delete: () => DELETE_FIELD }
        }),
        error => error instanceof ApiError
            && error.statusCode === 503
            && !error.message.includes("permission denied")
    );
    assert.equal(destinationDb.writes.length, 0);
});
