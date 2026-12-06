"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createAdminVerifier } = require("../admin-auth");
const { handleQrRoute } = require("../qr-routes");

function makeRequest(method, path, authorization) {
    return {
        method,
        path,
        get(name) {
            return name === "Authorization" ? authorization || "" : "";
        }
    };
}

function makeResponse() {
    return {
        statusCode: null,
        body: null,
        status(status) {
            this.statusCode = status;
            return this;
        },
        json(body) {
            this.body = body;
        }
    };
}

function makeVerifier(tokenClaims, adminUsers = {}) {
    return createAdminVerifier({
        verifyIdToken: async token => {
            if (!tokenClaims[token]) throw new Error("invalid token");
            return tokenClaims[token];
        },
        getAdminUser: async uid => adminUsers[uid] || null
    });
}

test("QR registration rejects requests without an ID token", async () => {
    let processed = false;
    const req = makeRequest("POST", "/api/public/qr/process");
    await assert.rejects(
        handleQrRoute(req, makeResponse(), {}, {
            verifyAdmin: makeVerifier({}),
            previewQr: async () => ({}),
            processQr: async () => { processed = true; },
            sendJson: () => {}
        }),
        error => error.statusCode === 401
    );
    assert.equal(processed, false);
});

test("QR registration rejects a verified non-admin token", async () => {
    let processed = false;
    const req = makeRequest("POST", "/api/public/qr/process", "Bearer attendee");
    await assert.rejects(
        handleQrRoute(req, makeResponse(), {}, {
            verifyAdmin: makeVerifier({
                attendee: { uid: "attendee", email: "attendee@example.com", email_verified: true }
            }),
            previewQr: async () => ({}),
            processQr: async () => { processed = true; },
            sendJson: () => {}
        }),
        error => error.statusCode === 403
    );
    assert.equal(processed, false);
});

test("QR registration continues for an active Firebase admin registry user", async () => {
    const response = makeResponse();
    let receivedBody;
    const req = makeRequest("POST", "/api/public/qr/process", "Bearer administrator");
    const handled = await handleQrRoute(req, response, { token: "qr-token" }, {
        verifyAdmin: makeVerifier({
            administrator: { uid: "admin", email: "admin@example.com", email_verified: true }
        }, {
            admin: { active: true, email: "admin@example.com", role: "owner" }
        }),
        previewQr: async () => ({}),
        processQr: async body => {
            receivedBody = body;
            return { step: "reception" };
        },
        sendJson(res, status, body) {
            res.status(status).json(body);
        }
    });
    assert.equal(handled, true);
    assert.deepEqual(receivedBody, { token: "qr-token" });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.body, { step: "reception" });
});

test("QR registration rejects inactive or email-mismatched admin registry users", async t => {
    const cases = [
        {
            name: "inactive",
            admin: { active: false, email: "admin@example.com" }
        },
        {
            name: "email mismatch",
            admin: { active: true, email: "other@example.com" }
        }
    ];

    for (const { name, admin } of cases) {
        await t.test(name, async () => {
            let processed = false;
            await assert.rejects(
                handleQrRoute(
                    makeRequest("POST", "/api/public/qr/process", "Bearer administrator"),
                    makeResponse(),
                    { token: "qr-token" },
                    {
                        verifyAdmin: makeVerifier({
                            administrator: {
                                uid: "admin",
                                email: "admin@example.com",
                                email_verified: true
                            }
                        }, { admin }),
                        previewQr: async () => ({}),
                        processQr: async () => { processed = true; },
                        sendJson: () => {}
                    }
                ),
                error => error.statusCode === 403
            );
            assert.equal(processed, false);
        });
    }
});

test("QR preview remains public and read-only", async () => {
    const response = makeResponse();
    let verified = false;
    let processed = false;
    let receivedBody;
    const handled = await handleQrRoute(
        makeRequest("POST", "/api/public/qr/preview"),
        response,
        { token: "qr-token" },
        {
            verifyAdmin: async () => { verified = true; },
            previewQr: async body => {
                receivedBody = body;
                return { next_step: "reception" };
            },
            processQr: async () => { processed = true; },
            sendJson(res, status, body) {
                res.status(status).json(body);
            }
        }
    );
    assert.equal(handled, true);
    assert.equal(verified, false);
    assert.equal(processed, false);
    assert.deepEqual(receivedBody, { token: "qr-token" });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.body, { next_step: "reception" });
});
