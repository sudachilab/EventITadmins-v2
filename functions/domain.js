"use strict";

const crypto = require("node:crypto");

class ApiError extends Error {
    constructor(statusCode, message, issues = null) {
        super(message);
        this.statusCode = statusCode;
        this.issues = issues;
    }
}

function documentId(value, label) {
    if (typeof value !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(value)) {
        throw new ApiError(400, `${label}が正しくありません。`);
    }
    return value;
}

function requiredText(body, key, label, maximum = 255) {
    const value = body[key];
    if (typeof value !== "string" || !value.trim() || value.length > maximum) {
        throw new ApiError(400, `${label}を入力してください。`);
    }
    return value.trim();
}

function optionalDate(value, label) {
    if (value === undefined || value === null || value === "") {
        return null;
    }
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        throw new ApiError(400, `${label}の日付が正しくありません。`);
    }
    const parsed = new Date(`${value}T00:00:00.000Z`);
    if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
        throw new ApiError(400, `${label}の日付が正しくありません。`);
    }
    return value;
}

function optionalDateTime(value, label, required = false) {
    if (value === undefined || value === null || value === "") {
        if (required) {
            throw new ApiError(400, `${label}を入力してください。`);
        }
        return null;
    }
    if (typeof value !== "string" || !/(Z|[+-]\d{2}:\d{2})$/i.test(value)) {
        throw new ApiError(400, `${label}の日時が正しくありません。`);
    }
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) {
        throw new ApiError(400, `${label}の日時が正しくありません。`);
    }
    return parsed;
}

function requestId(value) {
    if (
        typeof value !== "string"
        || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
    ) {
        throw new ApiError(400, "リクエストIDが正しくありません。");
    }
    return value.toLowerCase();
}

function nextStep({ checkedInAt, hasAttendance, hasRollcall }) {
    if (!checkedInAt) {
        return "reception";
    }
    if (!hasAttendance) {
        return "attendance";
    }
    if (!hasRollcall) {
        return "rollcall";
    }
    return "complete";
}

function validateExpectedStep(value) {
    if (!["reception", "attendance", "rollcall"].includes(value)) {
        throw new ApiError(400, "登録内容を再確認してください。");
    }
    return value;
}

function assertExpectedStep(actual, expected) {
    if (actual !== "complete" && actual !== expected) {
        throw new ApiError(409, "登録状況が更新されました。内容を再確認してください。");
    }
}

function sha256(value) {
    return crypto.createHash("sha256").update(value, "utf8").digest("hex");
}

function createToken() {
    const token = crypto.randomBytes(32).toString("base64url");
    return { token, tokenHash: sha256(token) };
}

module.exports = {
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
};
