export function appPath(relativePath, moduleUrl = import.meta.url) {
    if (typeof relativePath !== "string" || !relativePath.trim()) {
        throw new Error("アプリ内のパスが正しくありません。");
    }

    const appRoot = new URL("../../", moduleUrl).pathname.replace(/\/+$/, "");
    const path = relativePath.replace(/^\/+/, "");
    if (path.split("/").includes("..")) {
        throw new Error("アプリ内のパスが正しくありません。");
    }
    return `${appRoot}/${path}`;
}
