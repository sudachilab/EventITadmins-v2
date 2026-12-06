"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const dataModule = import("../../js/home/spark-data.mjs");

test("QR workflow steps advance only after each persisted state", async () => {
    const { nextStep } = await dataModule;
    assert.equal(nextStep({ checkedInAt: null, hasAttendance: false, hasRollcall: false }), "reception");
    assert.equal(nextStep({ checkedInAt: "checked", hasAttendance: false, hasRollcall: false }), "attendance");
    assert.equal(nextStep({ checkedInAt: "checked", hasAttendance: true, hasRollcall: false }), "rollcall");
    assert.equal(nextStep({ checkedInAt: "checked", hasAttendance: true, hasRollcall: true }), "complete");
});

test("Firestore timestamp-like values serialize to ISO without exposing SDK objects", async () => {
    const { toIsoValues } = await dataModule;
    const value = toIsoValues({
        at: { toDate: () => new Date("2026-01-02T03:04:05.000Z") },
        nested: [new Date("2026-01-03T00:00:00.000Z")]
    });
    assert.deepEqual(value, {
        at: "2026-01-02T03:04:05.000Z",
        nested: ["2026-01-03T00:00:00.000Z"]
    });
});

test("participant name falls back to creatorName when the source has no name field", async () => {
    const { participantResponse } = await dataModule;
    const participant = participantResponse("participant-1", { creatorName: "登録者名" });
    assert.equal(participant.name, "登録者名");
    assert.equal(participant.creator_name, "登録者名");
});

test("QR entry URLs preserve local emulator mode without exposing the token in the request path", async () => {
    const { createQrEntryUrl } = await dataModule;
    const token = "local-test-token";
    const emulatorUrl = new URL(createQrEntryUrl("http://127.0.0.1:5000", token, true));
    const productionUrl = new URL(createQrEntryUrl("https://admins.example", token));

    assert.equal(emulatorUrl.searchParams.get("emulator"), "1");
    assert.equal(new URLSearchParams(emulatorUrl.hash.slice(1)).get("t"), token);
    assert.equal(emulatorUrl.searchParams.has("t"), false);
    assert.equal(productionUrl.searchParams.has("emulator"), false);
    assert.equal(new URLSearchParams(productionUrl.hash.slice(1)).get("t"), token);
});
