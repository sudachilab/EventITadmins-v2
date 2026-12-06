"use strict";

async function handleQrRoute(req, res, body, { verifyAdmin, previewQr, processQr, sendJson }) {
    const path = req.path || new URL(req.url, "https://localhost").pathname;
    if (req.method === "POST" && path === "/api/public/qr/preview") {
        sendJson(res, 200, await previewQr(body));
        return true;
    }
    if (req.method === "POST" && path === "/api/public/qr/process") {
        await verifyAdmin(req);
        sendJson(res, 200, await processQr(body));
        return true;
    }
    return false;
}

module.exports = { handleQrRoute };
