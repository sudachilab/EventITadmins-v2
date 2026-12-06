const fs = require("node:fs");
const path = require("node:path");
const preparePages = require("./prepare-hosting");

const projectRoot = path.resolve(__dirname, "..");
const watchedDirectories = ["html", "css", "js"];
let buildTimer;
let building = false;
let rebuildRequested = false;

async function build() {
    if (building) {
        rebuildRequested = true;
        return;
    }

    building = true;
    do {
        rebuildRequested = false;
        try {
            await preparePages();
            process.exitCode = 0;
        } catch (error) {
            console.error("Could not refresh GitHub Pages files:", error);
            process.exitCode = 1;
        }
    } while (rebuildRequested);
    building = false;
}

function scheduleBuild() {
    clearTimeout(buildTimer);
    buildTimer = setTimeout(() => {
        void build();
    }, 200);
}

const watchers = watchedDirectories.map(directory => {
    const watcher = fs.watch(
        path.join(projectRoot, directory),
        { recursive: true },
        scheduleBuild
    );
    watcher.on("error", error => {
        console.error(`Could not watch ${directory}/:`, error);
        process.exitCode = 1;
    });
    return watcher;
});

console.log("Watching html/, css/, and js/ for GitHub Pages source changes.");
void build();

process.on("SIGINT", () => {
    clearTimeout(buildTimer);
    watchers.forEach(watcher => watcher.close());
});
