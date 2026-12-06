"use strict";

const { ApiError } = require("./domain");

function createAdminVerifier({ verifyIdToken, getAdminEmails }) {
    return async function verifyAdmin(req) {
        const authorization = req.get("Authorization") || "";
        if (!authorization.startsWith("Bearer ")) {
            throw new ApiError(401, "認証が必要です。");
        }

        let decoded;
        try {
            decoded = await verifyIdToken(authorization.slice(7).trim());
        } catch {
            throw new ApiError(401, "認証情報が無効または期限切れです。");
        }

        const adminEmails = (getAdminEmails() || "")
            .split(",")
            .map(email => email.trim().toLocaleLowerCase("en-US"))
            .filter(Boolean);
        if (!adminEmails.length) {
            throw new ApiError(503, "管理者許可リストが設定されていません。");
        }
        const email = typeof decoded.email === "string" ? decoded.email.toLocaleLowerCase("en-US") : "";
        if (!email || decoded.email_verified !== true) {
            throw new ApiError(401, "確認済みのアカウントが必要です。");
        }
        if (!adminEmails.includes(email)) {
            throw new ApiError(403, "この操作を行う権限がありません。");
        }

        return {
            uid: decoded.uid,
            email,
            name: typeof decoded.name === "string" ? decoded.name : "",
            picture: typeof decoded.picture === "string" ? decoded.picture : ""
        };
    };
}

module.exports = { createAdminVerifier };
