"use strict";

const { ApiError } = require("./domain");

function createAdminVerifier({ verifyIdToken, getAdminUser }) {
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

        if (
            typeof decoded.uid !== "string"
            || !decoded.uid
            || typeof decoded.email !== "string"
            || decoded.email_verified !== true
        ) {
            throw new ApiError(401, "確認済みのアカウントが必要です。");
        }

        const admin = await getAdminUser(decoded.uid);
        if (
            !admin
            || admin.active !== true
            || admin.email !== decoded.email
        ) {
            throw new ApiError(403, "この操作を行う権限がありません。");
        }

        return {
            uid: decoded.uid,
            email: decoded.email,
            name: typeof decoded.name === "string" ? decoded.name : "",
            picture: typeof decoded.picture === "string" ? decoded.picture : ""
        };
    };
}

module.exports = { createAdminVerifier };
