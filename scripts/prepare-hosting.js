const fs = require("node:fs/promises");
const path = require("node:path");

const projectRoot = path.resolve(__dirname, "..");
const publicRoot = path.join(projectRoot, "pages-public");
const FIREBASE_PROJECT_ID = "eventitadmins-87e10";
const publicFiles = [
    "html/home/index.html",
    "html/home/main.html",
    "html/home/management.html",
    "html/home/management-detail.html",
    "html/home/card-list.html",
    "html/home/participant-list.html",
    "html/home/participant-detail.html",
    "html/home/session-list.html",
    "html/home/session-create.html",
    "html/home/session-detail.html",
    "html/home/qr-generate.html",
    "html/home/qrhixyouzi.html",
    "html/home/qr-entry.html",
    "html/home/sixyugou.html",
    "html/home/rollcall.html",
    "html/home/attendance-detail.html",
    "html/home/qryomitori.html",
    "html/home/module/header/header.html",
    "css/home/login.css",
    "css/home/index.css",
    "css/home/admin-pages.css",
    "css/home/qr-admin.css",
    "css/home/module/header/header.css",
    "js/home/login.js",
    "js/home/firebase-auth.js",
    "js/home/site-path.js",
    "js/home/module/headermodule/headermodule.js",
    "js/home/api-client.js",
    "js/home/spark-data.mjs",
    "js/home/dashboard.js",
    "js/home/admin-pages.js",
    "js/home/management.js",
    "js/home/cards.js",
    "js/home/participants.js",
    "js/home/participant-detail.js",
    "js/home/sessions.js",
    "js/home/session-detail.js",
    "js/home/qr-generate.js",
    "js/home/vendor/qrcode.js",
    "js/home/attendance-list.js",
    "js/home/rollcalls.js",
    "js/home/attendance-detail.js"
];
const rootEntry = [
    "<!doctype html>",
    '<html lang="ja">',
    "<head>",
    '    <meta charset="UTF-8">',
    '    <meta name="viewport" content="width=device-width, initial-scale=1">',
    '    <meta http-equiv="refresh" content="0;url=./html/home/index.html">',
    "    <title>EventITadmins</title>",
    "</head>",
    "<body>",
    '    <p><a href="./html/home/index.html">ログイン画面へ進む</a></p>',
    "</body>",
    "</html>",
    ""
].join("\n");

function createFirebaseConfigModule() {
    const required = ["FIREBASE_API_KEY", "FIREBASE_AUTH_DOMAIN", "FIREBASE_APP_ID"];
    const values = Object.fromEntries(required.map(name => [name, process.env[name]?.trim() || ""]));
    const missing = required.filter(name => !values[name]);

    if (missing.length === required.length && process.env.GITHUB_ACTIONS !== "true") {
        return "export const firebaseConfig = null;\n";
    }
    if (missing.length) {
        throw new Error(`Missing Firebase Actions variables: ${missing.join(", ")}`);
    }

    const config = {
        apiKey: values.FIREBASE_API_KEY,
        authDomain: values.FIREBASE_AUTH_DOMAIN,
        projectId: FIREBASE_PROJECT_ID,
        appId: values.FIREBASE_APP_ID
    };
    return `export const firebaseConfig = Object.freeze(${JSON.stringify(config)});\n`;
}

async function preparePages() {
    if (new Set(publicFiles).size !== publicFiles.length) {
        throw new Error("Pages allowlist contains duplicate paths.");
    }

    for (const relativePath of publicFiles) {
        const source = path.resolve(projectRoot, relativePath);
        if (!source.startsWith(`${projectRoot}${path.sep}`)) {
            throw new Error(`Pages path escapes the project: ${relativePath}`);
        }
        const stat = await fs.stat(source);
        if (!stat.isFile()) {
            throw new Error(`Pages source is not a file: ${relativePath}`);
        }
    }

    const firebaseConfigModule = createFirebaseConfigModule();
    await fs.rm(publicRoot, { recursive: true, force: true });
    await fs.mkdir(publicRoot, { recursive: true });

    for (const relativePath of publicFiles) {
        const source = path.resolve(projectRoot, relativePath);
        const destination = path.join(publicRoot, relativePath);
        await fs.mkdir(path.dirname(destination), { recursive: true });
        await fs.copyFile(source, destination);
    }
    await fs.writeFile(path.join(publicRoot, "index.html"), rootEntry, "utf8");
    await fs.writeFile(
        path.join(publicRoot, "js/home/firebase-config.js"),
        firebaseConfigModule,
        "utf8"
    );

    console.log(`Prepared ${publicFiles.length + 2} GitHub Pages files in pages-public/.`);
    console.log("index.html (generated root fallback)");
    publicFiles.forEach(file => console.log(file));
    console.log("js/home/firebase-config.js (generated Firebase Web config)");
}

module.exports = preparePages;

if (require.main === module) {
    preparePages().catch(error => {
        console.error("Could not prepare GitHub Pages files:", error);
        process.exitCode = 1;
    });
}
