"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const emulatorAvailable = Boolean(process.env.FIRESTORE_EMULATOR_HOST);

test("Firestore rules protect QR issuance and registration state", {
    skip: !emulatorAvailable
}, async t => {
    const {
        assertFails,
        assertSucceeds,
        initializeTestEnvironment
    } = require("@firebase/rules-unit-testing");
    const {
        Timestamp,
        doc,
        getDoc,
        getDocs,
        collection,
        runTransaction,
        serverTimestamp,
        setDoc,
        updateDoc,
        deleteDoc,
        writeBatch
    } = require("firebase/firestore");

    const environment = await initializeTestEnvironment({
        projectId: "demo-eventitadmins",
        firestore: {
            host: "127.0.0.1",
            port: 8080,
            rules: fs.readFileSync(path.resolve(__dirname, "../../firestore.rules"), "utf8")
        }
    });

    try {
        await environment.clearFirestore();
        const expiry = Timestamp.fromDate(new Date("2035-01-01T00:00:00.000Z"));
        const email = "admin@example.test";

        await environment.withSecurityRulesDisabled(async context => {
            const db = context.firestore();
            await setDoc(doc(db, "adminUsers", "admin1"), { active: true, email });
            await setDoc(doc(db, "adminUsers", "admin2"), { active: true, email: "other@example.test" });
            await setDoc(doc(db, "adminUsers", "owner1"), {
                active: true,
                email: "owner@example.test",
                role: "owner"
            });
            await setDoc(doc(db, "cards", "card1"), {
                name: "Card",
                eventDate: null,
                status: "active",
                activeSessionId: "session1",
                createdAt: Timestamp.now(),
                updatedAt: Timestamp.now()
            });
            await setDoc(doc(db, "sessions", "session1"), {
                cardId: "card1",
                name: "Session",
                startsAt: null,
                endsAt: expiry,
                status: "active",
                attendanceSequence: 0,
                lastAttendanceSlotId: null,
                createdAt: Timestamp.now(),
                updatedAt: Timestamp.now()
            });
            for (const participantId of ["p1", "p2", "p3"]) {
                await setDoc(doc(db, "participants", participantId), {
                    name: participantId,
                    creatorName: "Creator"
                });
                await setDoc(doc(db, "cards", "card1", "participants", participantId), {
                    participantId,
                    checkedInAt: null,
                    createdAt: Timestamp.now(),
                    updatedAt: Timestamp.now()
                });
            }
            for (const [participantId, qrId, tokenHash] of [
                ["p1", "q1", "h1"],
                ["p2", "q2", "h2"],
                ["p3", "q3", "h3"]
            ]) {
                await setDoc(doc(db, "qrs", qrId), {
                    cardId: "card1",
                    participantId,
                    sessionId: "session1",
                    tokenHash,
                    expiresAt: expiry,
                    isActive: true,
                    issuedAt: Timestamp.now(),
                    updatedAt: Timestamp.now()
                });
                await setDoc(doc(db, "qrTokens", tokenHash), {
                    qrId,
                    cardId: "card1",
                    participantId,
                    sessionId: "session1",
                    expiresAt: expiry,
                    isActive: true,
                    createdAt: Timestamp.now()
                });
            }
        });

        const anonymous = environment.unauthenticatedContext().firestore();
        const unregistered = environment.authenticatedContext("outsider", {
            email: "outsider@example.test",
            email_verified: true
        }).firestore();
        const inactiveAdmin = environment.authenticatedContext("admin2", {
            email: "other@example.test",
            email_verified: false
        }).firestore();
        const admin = environment.authenticatedContext("admin1", {
            email,
            email_verified: true
        }).firestore();
        const owner = environment.authenticatedContext("owner1", {
            email: "owner@example.test",
            email_verified: true
        }).firestore();
        const memberRef = doc(admin, "cards", "card1", "participants", "p1");
        const sessionRef = doc(admin, "sessions", "session1");

        await t.test("anonymous and unregistered users cannot read managed data", async () => {
            await assertFails(getDoc(doc(anonymous, "qrs", "q1")));
            await assertFails(getDoc(doc(unregistered, "participants", "p1")));
            await assertFails(getDoc(doc(inactiveAdmin, "cards", "card1")));
        });

        await t.test("an admin can access only their own admin registry entry", async () => {
            await assertSucceeds(getDoc(doc(admin, "adminUsers", "admin1")));
            await assertFails(getDoc(doc(admin, "adminUsers", "admin2")));
            await assertFails(getDocs(collection(admin, "adminUsers")));
            await assertFails(setDoc(doc(admin, "adminUsers", "outsider"), {
                active: true,
                email: "outsider@example.test"
            }));
        });

        await t.test("an unregistered user can read their own registry but cannot self-register as owner", async () => {
            await assertSucceeds(getDoc(doc(unregistered, "adminUsers", "outsider")));
            await assertFails(setDoc(doc(unregistered, "adminUsers", "outsider"), {
                active: true,
                email: "outsider@example.test",
                role: "owner",
                createdAt: serverTimestamp(),
                updatedAt: serverTimestamp(),
                createdBy: "outsider"
            }));
        });

        await t.test("only an owner can add or deactivate admin accounts", async () => {
            await assertSucceeds(getDocs(collection(owner, "adminUsers")));
            await assertSucceeds(setDoc(doc(owner, "adminUsers", "admin3"), {
                active: true,
                email: "new-admin@example.test",
                role: "admin",
                createdAt: serverTimestamp(),
                updatedAt: serverTimestamp(),
                createdBy: "owner1"
            }));
            await assertFails(setDoc(doc(owner, "adminUsers", "owner2"), {
                active: true,
                email: "another-owner@example.test",
                role: "owner",
                createdAt: serverTimestamp(),
                updatedAt: serverTimestamp(),
                createdBy: "owner1"
            }));
            await assertSucceeds(updateDoc(doc(owner, "adminUsers", "admin3"), {
                active: false,
                role: "admin",
                updatedAt: serverTimestamp()
            }));
            await assertFails(updateDoc(doc(owner, "adminUsers", "owner1"), {
                active: false,
                updatedAt: serverTimestamp()
            }));
            await assertFails(deleteDoc(doc(owner, "adminUsers", "admin3")));
            await assertFails(setDoc(doc(admin, "adminUsers", "admin3"), {
                active: true,
                email: "new-admin@example.test",
                role: "admin",
                createdAt: serverTimestamp(),
                updatedAt: serverTimestamp(),
                createdBy: "admin1"
            }));
        });

        await t.test("system settings are admin-only and schema constrained", async () => {
            await assertSucceeds(setDoc(doc(admin, "settings", "general"), {
                defaultSessionName: "標準セッション",
                defaultSessionDurationMinutes: 60,
                updatedAt: serverTimestamp(),
                updatedBy: "admin1"
            }));
            await assertFails(updateDoc(doc(admin, "settings", "general"), {
                defaultSessionDurationMinutes: 5,
                updatedAt: serverTimestamp(),
                updatedBy: "admin1"
            }));
            await assertFails(updateDoc(doc(admin, "settings", "general"), {
                defaultSessionDurationMinutes: 60,
                updatedAt: serverTimestamp(),
                updatedBy: "owner1"
            }));
            await assertFails(getDoc(doc(unregistered, "settings", "general")));
            await assertFails(setDoc(doc(admin, "settings", "other"), {
                defaultSessionName: "不正",
                defaultSessionDurationMinutes: 60,
                updatedAt: serverTimestamp(),
                updatedBy: "admin1"
            }));
        });

        await t.test("unregistered users cannot write QR documents", async () => {
            await assertFails(setDoc(doc(unregistered, "qrs", "forged"), { isActive: true }));
            await assertFails(setDoc(doc(unregistered, "qrTokens", "forged"), { isActive: true }));
        });

        await t.test("QR issue requires matching QR and token writes and an unexpired active session", async () => {
            const issue = writeBatch(admin);
            issue.set(doc(admin, "qrs", "q4"), {
                cardId: "card1",
                participantId: "p1",
                sessionId: "session1",
                tokenHash: "h4",
                expiresAt: expiry,
                isActive: true,
                issuedAt: serverTimestamp(),
                updatedAt: serverTimestamp()
            });
            issue.set(doc(admin, "qrTokens", "h4"), {
                qrId: "q4",
                cardId: "card1",
                participantId: "p1",
                sessionId: "session1",
                expiresAt: expiry,
                isActive: true,
                createdAt: serverTimestamp()
            });
            await assertSucceeds(issue.commit());

            const inactiveSessionIssue = writeBatch(admin);
            inactiveSessionIssue.update(doc(admin, "cards", "card1"), {
                activeSessionId: null,
                updatedAt: serverTimestamp()
            });
            inactiveSessionIssue.set(doc(admin, "qrs", "q5"), {
                cardId: "card1",
                participantId: "p1",
                sessionId: "session1",
                tokenHash: "h5",
                expiresAt: expiry,
                isActive: true,
                issuedAt: serverTimestamp(),
                updatedAt: serverTimestamp()
            });
            inactiveSessionIssue.set(doc(admin, "qrTokens", "h5"), {
                qrId: "q5",
                cardId: "card1",
                participantId: "p1",
                sessionId: "session1",
                expiresAt: expiry,
                isActive: true,
                createdAt: serverTimestamp()
            });
            await assertFails(inactiveSessionIssue.commit());

            const orphan = writeBatch(admin);
            orphan.set(doc(admin, "qrs", "orphan"), {
                cardId: "card1",
                participantId: "p1",
                sessionId: "session1",
                tokenHash: "missing",
                expiresAt: expiry,
                isActive: true,
                issuedAt: serverTimestamp(),
                updatedAt: serverTimestamp()
            });
            await assertFails(orphan.commit());

            const expired = Timestamp.fromDate(new Date("2020-01-01T00:00:00.000Z"));
            const expiredIssue = writeBatch(admin);
            expiredIssue.set(doc(admin, "qrs", "expired"), {
                cardId: "card1",
                participantId: "p1",
                sessionId: "session1",
                tokenHash: "hexpired",
                expiresAt: expired,
                isActive: true,
                issuedAt: serverTimestamp(),
                updatedAt: serverTimestamp()
            });
            expiredIssue.set(doc(admin, "qrTokens", "hexpired"), {
                qrId: "expired",
                cardId: "card1",
                participantId: "p1",
                sessionId: "session1",
                expiresAt: expired,
                isActive: true,
                createdAt: serverTimestamp()
            });
            await assertFails(expiredIssue.commit());
        });

        await t.test("reissue atomically disables the old token", async () => {
            await assertSucceeds(runTransaction(admin, async transaction => {
                const qrRef = doc(admin, "qrs", "q1");
                const oldTokenRef = doc(admin, "qrTokens", "h1");
                const [qr, oldToken] = await Promise.all([
                    transaction.get(qrRef),
                    transaction.get(oldTokenRef)
                ]);
                assert.ok(qr.exists() && oldToken.exists());
                transaction.update(oldTokenRef, {
                    isActive: false,
                    updatedAt: serverTimestamp()
                });
                transaction.update(qrRef, {
                    tokenHash: "h1-new",
                    expiresAt: expiry,
                    isActive: true,
                    issuedAt: serverTimestamp(),
                    updatedAt: serverTimestamp()
                });
                transaction.set(doc(admin, "qrTokens", "h1-new"), {
                    qrId: "q1",
                    cardId: "card1",
                    participantId: "p1",
                    sessionId: "session1",
                    expiresAt: expiry,
                    isActive: true,
                    createdAt: serverTimestamp()
                });
            }));
            const oldToken = await getDoc(doc(admin, "qrTokens", "h1"));
            assert.equal(oldToken.get("isActive"), false);
        });

        await t.test("reception is one-time and bound to the QR participant", async () => {
            const attemptReception = () => runTransaction(admin, async transaction => {
                const member = await transaction.get(memberRef);
                if (!member.exists() || member.get("checkedInAt")) {
                    throw new Error("reception already recorded");
                }
                transaction.update(memberRef, {
                    checkedInAt: serverTimestamp(),
                    receptionQrId: "q1",
                    updatedAt: serverTimestamp()
                });
            });
            const concurrentAttempts = await Promise.allSettled([
                attemptReception(),
                attemptReception()
            ]);
            assert.equal(
                concurrentAttempts.filter(result => result.status === "fulfilled").length,
                1
            );
            await assertFails(updateDoc(memberRef, {
                checkedInAt: serverTimestamp(),
                receptionQrId: "q1",
                updatedAt: serverTimestamp()
            }));
            await assertFails(updateDoc(doc(admin, "cards", "card1", "participants", "p2"), {
                checkedInAt: serverTimestamp(),
                receptionQrId: "q1",
                updatedAt: serverTimestamp()
            }));
        });

        await t.test("attendance requires reception and reserves a unique sequence slot atomically", async () => {
            const direct = doc(admin, "sessions", "session1", "attendances", "p1");
            await assertFails(setDoc(direct, { attendanceOrder: 1 }));
            await assertFails(setDoc(doc(admin, "sessions", "session1", "rollcalls", "p1"), {
                cardId: "card1",
                participantId: "p1",
                sessionId: "session1",
                checkedAt: serverTimestamp(),
                requestId: "too-early",
                qrId: "q1"
            }));

            const attendance = writeBatch(admin);
            attendance.set(doc(admin, "sessions", "session1", "attendanceSlots", "slot-one"), {
                participantId: "p1",
                attendanceOrder: 1,
                qrId: "q1",
                registeredAt: serverTimestamp(),
                requestId: "request-one"
            });
            attendance.set(direct, {
                cardId: "card1",
                participantId: "p1",
                sessionId: "session1",
                attendanceOrder: 1,
                registeredAt: serverTimestamp(),
                requestId: "request-one",
                qrId: "q1",
                slotId: "slot-one"
            });
            attendance.update(sessionRef, {
                attendanceSequence: 1,
                lastAttendanceSlotId: "slot-one",
                updatedAt: serverTimestamp()
            });
            await assertSucceeds(attendance.commit());

            const collision = writeBatch(admin);
            collision.set(doc(admin, "sessions", "session1", "attendanceSlots", "slot-two"), {
                participantId: "p2",
                attendanceOrder: 2,
                qrId: "q2",
                registeredAt: serverTimestamp(),
                requestId: "request-two"
            });
            collision.set(doc(admin, "sessions", "session1", "attendances", "p2"), {
                cardId: "card1",
                participantId: "p2",
                sessionId: "session1",
                attendanceOrder: 2,
                registeredAt: serverTimestamp(),
                requestId: "request-two",
                qrId: "q2",
                slotId: "slot-two"
            });
            collision.set(doc(admin, "sessions", "session1", "attendanceSlots", "slot-attack"), {
                participantId: "p3",
                attendanceOrder: 2,
                qrId: "q3",
                registeredAt: serverTimestamp(),
                requestId: "request-attack"
            });
            collision.set(doc(admin, "sessions", "session1", "attendances", "p3"), {
                cardId: "card1",
                participantId: "p3",
                sessionId: "session1",
                attendanceOrder: 2,
                registeredAt: serverTimestamp(),
                requestId: "request-attack",
                qrId: "q3",
                slotId: "slot-attack"
            });
            collision.update(sessionRef, {
                attendanceSequence: 2,
                lastAttendanceSlotId: "slot-two",
                updatedAt: serverTimestamp()
            });
            await assertFails(collision.commit());

            await assertSucceeds(updateDoc(doc(admin, "cards", "card1", "participants", "p2"), {
                checkedInAt: serverTimestamp(),
                receptionQrId: "q2",
                updatedAt: serverTimestamp()
            }));
            await assertSucceeds(updateDoc(doc(admin, "cards", "card1", "participants", "p3"), {
                checkedInAt: serverTimestamp(),
                receptionQrId: "q3",
                updatedAt: serverTimestamp()
            }));

            const concurrentAdmin = environment.authenticatedContext("admin1", {
                email,
                email_verified: true
            }).firestore();
            await assertSucceeds(getDoc(doc(concurrentAdmin, "adminUsers", "admin1")));
            await assertSucceeds(getDoc(doc(concurrentAdmin, "cards", "card1", "participants", "p3")));
            const commitAttendance = (db, participantId, qrId) => {
                const slotId = `slot-${participantId}`;
                const requestId = `request-${participantId}`;
                const currentSessionRef = doc(db, "sessions", "session1");
                let retryCount = 0;
                const attempt = async () => {
                    let attemptedAttendanceSequence = null;
                    try {
                        return await runTransaction(db, async transaction => {
                            const attendeeRef = doc(db, "sessions", "session1", "attendances", participantId);
                            const [session, member, existing] = await Promise.all([
                                transaction.get(currentSessionRef),
                                transaction.get(doc(db, "cards", "card1", "participants", participantId)),
                                transaction.get(attendeeRef)
                            ]);
                            assert.ok(session.exists() && member.exists() && !existing.exists());
                            const attendanceOrder = session.get("attendanceSequence") + 1;
                            attemptedAttendanceSequence = session.get("attendanceSequence");
                            transaction.set(doc(db, "sessions", "session1", "attendanceSlots", slotId), {
                                participantId,
                                attendanceOrder,
                                qrId,
                                registeredAt: serverTimestamp(),
                                requestId
                            });
                            transaction.set(attendeeRef, {
                                cardId: "card1",
                                participantId,
                                sessionId: "session1",
                                attendanceOrder,
                                registeredAt: serverTimestamp(),
                                requestId,
                                qrId,
                                slotId
                            });
                            transaction.update(currentSessionRef, {
                                attendanceSequence: attendanceOrder,
                                lastAttendanceSlotId: slotId,
                                updatedAt: serverTimestamp()
                            });
                            return attendanceOrder;
                        });
                    } catch (error) {
                        if (error.code !== "permission-denied" || attemptedAttendanceSequence === null || retryCount >= 2) {
                            throw error;
                        }
                        const latestSession = await getDoc(currentSessionRef);
                        if (
                            !latestSession.exists()
                            || latestSession.get("attendanceSequence") <= attemptedAttendanceSequence
                        ) {
                            throw error;
                        }
                        retryCount += 1;
                        return attempt();
                    }
                };
                return attempt();
            };
            const orders = await Promise.all([
                commitAttendance(admin, "p2", "q2"),
                commitAttendance(concurrentAdmin, "p3", "q3")
            ]);
            assert.deepEqual([...orders].sort((a, b) => a - b), [2, 3]);
            const records = await Promise.all([
                getDoc(doc(admin, "sessions", "session1", "attendances", "p2")),
                getDoc(doc(admin, "sessions", "session1", "attendances", "p3"))
            ]);
            assert.notEqual(records[0].get("attendanceOrder"), records[1].get("attendanceOrder"));
        });

        await t.test("rollcall requires attendance and cannot be duplicated", async () => {
            const rollcallRef = doc(admin, "sessions", "session1", "rollcalls", "p1");
            const rollcall = {
                cardId: "card1",
                participantId: "p1",
                sessionId: "session1",
                checkedAt: serverTimestamp(),
                requestId: "request-rollcall",
                qrId: "q1"
            };
            await assertSucceeds(setDoc(rollcallRef, rollcall));
            await assertFails(setDoc(rollcallRef, rollcall));
        });

        await t.test("QR revocation must disable its token in the same batch", async () => {
            const revokeAndRegister = writeBatch(admin);
            revokeAndRegister.update(doc(admin, "qrs", "q2"), {
                isActive: false,
                updatedAt: serverTimestamp()
            });
            revokeAndRegister.update(doc(admin, "qrTokens", "h2"), {
                isActive: false,
                updatedAt: serverTimestamp()
            });
            revokeAndRegister.update(doc(admin, "cards", "card1", "participants", "p2"), {
                checkedInAt: serverTimestamp(),
                receptionQrId: "q2",
                updatedAt: serverTimestamp()
            });
            await assertFails(revokeAndRegister.commit());

            const revoke = writeBatch(admin);
            revoke.update(doc(admin, "qrs", "q1"), {
                isActive: false,
                updatedAt: serverTimestamp()
            });
            revoke.update(doc(admin, "qrTokens", "h1-new"), {
                isActive: false,
                updatedAt: serverTimestamp()
            });
            await assertSucceeds(revoke.commit());
            await assertFails(updateDoc(doc(admin, "cards", "card1", "participants", "p2"), {
                checkedInAt: serverTimestamp(),
                receptionQrId: "q1",
                updatedAt: serverTimestamp()
            }));
        });
    } finally {
        await environment.cleanup();
    }
});
