"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
    ApiError,
    assertExpectedStep,
    createToken,
    documentId,
    nextStep,
    optionalDate,
    optionalDateTime,
    requestId,
    validateExpectedStep
} = require("../domain");

test("QR workflow advances by persisted state and stops after rollcall", () => {
    assert.equal(nextStep({ checkedInAt: null, hasAttendance: false, hasRollcall: false }), "reception");
    assert.equal(nextStep({ checkedInAt: "now", hasAttendance: false, hasRollcall: false }), "attendance");
    assert.equal(nextStep({ checkedInAt: "now", hasAttendance: true, hasRollcall: false }), "rollcall");
    assert.equal(nextStep({ checkedInAt: "now", hasAttendance: true, hasRollcall: true }), "complete");
});

test("QR confirmation rejects stale steps and accepts an already completed QR", () => {
    assert.equal(validateExpectedStep("attendance"), "attendance");
    assert.throws(() => validateExpectedStep("complete"), error => error.statusCode === 400);
    assert.throws(
        () => assertExpectedStep("attendance", "reception"),
        error => error.statusCode === 409
    );
    assert.doesNotThrow(() => assertExpectedStep("complete", "rollcall"));
});

test("Firestore document IDs reject path separators and invalid values", () => {
    assert.equal(documentId("session_123", "セッションID"), "session_123");
    assert.throws(() => documentId("../cards", "カードID"), ApiError);
    assert.throws(() => documentId(12, "カードID"), ApiError);
});

test("date validators reject impossible dates and datetimes without a timezone", () => {
    assert.equal(optionalDate("2026-12-06", "イベント"), "2026-12-06");
    assert.throws(() => optionalDate("2026-02-30", "イベント"), ApiError);
    assert.throws(() => optionalDateTime("2026-12-06T09:00:00", "開始"), ApiError);
});

test("request IDs are UUIDs and QR tokens are random URL-safe values stored as hashes", () => {
    const id = "550e8400-e29b-41d4-a716-446655440000";
    assert.equal(requestId(id), id);
    assert.throws(() => requestId("not-a-uuid"), ApiError);
    const first = createToken();
    const second = createToken();
    assert.match(first.token, /^[A-Za-z0-9_-]{40,64}$/);
    assert.match(first.tokenHash, /^[a-f0-9]{64}$/);
    assert.notEqual(first.token, second.token);
});
