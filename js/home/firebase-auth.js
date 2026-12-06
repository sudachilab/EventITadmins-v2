import { appPath } from "./site-path.js";

const SDK_VERSION = "12.6.0";
const ADMIN_COLLECTION = "adminUsers";
const EMULATOR_SESSION_KEY = "eventit_use_firebase_emulators";

let firebasePromise;

function useLocalEmulators() {
    const localHosts = new Set(["localhost", "127.0.0.1"]);
    const requested = new URLSearchParams(location.search).get("emulator") === "1";
    if (requested && !localHosts.has(location.hostname)) {
        throw new Error("Firebase Emulator接続はローカルホストでのみ利用できます。");
    }
    if (requested) sessionStorage.setItem(EMULATOR_SESSION_KEY, "1");
    const enabled = sessionStorage.getItem(EMULATOR_SESSION_KEY) === "1";
    if (enabled && !localHosts.has(location.hostname)) {
        sessionStorage.removeItem(EMULATOR_SESSION_KEY);
        throw new Error("Firebase Emulator接続はローカルホストでのみ利用できます。");
    }
    return enabled;
}

async function loadFirebase() {
    if (!firebasePromise) {
        firebasePromise = (async () => {
            const useEmulators = useLocalEmulators();
            let config;
            if (useEmulators) {
                const response = await fetch("/__/firebase/init.json", { cache: "no-store" });
                if (!response.ok) {
                    throw new Error("Firebase Emulatorのアプリ設定を取得できません。");
                }
                config = await response.json();
            } else {
                const configModule = await import("./firebase-config.js");
                config = configModule.firebaseConfig;
            }
            if (!config || !config.projectId || !config.apiKey) {
                const message = useEmulators
                    ? "Firebase Emulatorのアプリ設定が正しくありません。"
                    : "Firebase Web設定がありません。GitHub Actions Variablesを設定してください。";
                throw new Error(message);
            }

            const [appSdk, authSdk, firestoreSdk] = await Promise.all([
                import(`https://www.gstatic.com/firebasejs/${SDK_VERSION}/firebase-app.js`),
                import(`https://www.gstatic.com/firebasejs/${SDK_VERSION}/firebase-auth.js`),
                import(`https://www.gstatic.com/firebasejs/${SDK_VERSION}/firebase-firestore.js`)
            ]);
            const app = appSdk.getApps().length ? appSdk.getApp() : appSdk.initializeApp(config);
            const auth = authSdk.getAuth(app);
            const db = firestoreSdk.getFirestore(app);
            if (useEmulators) {
                authSdk.connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
                firestoreSdk.connectFirestoreEmulator(db, "127.0.0.1", 8080);
            }
            await authSdk.setPersistence(auth, authSdk.browserSessionPersistence);
            return { app, auth, authSdk, firestoreSdk, db, useEmulators };
        })();
    }
    return firebasePromise;
}

async function waitForUser(auth, authSdk) {
    if (auth.currentUser) return auth.currentUser;
    return new Promise((resolve, reject) => {
        let unsubscribe = () => {};
        unsubscribe = authSdk.onAuthStateChanged(auth, user => {
            unsubscribe();
            resolve(user);
        }, error => {
            unsubscribe();
            reject(error);
        });
    });
}

async function inspectAdminRegistration(user, db, firestoreSdk) {
    if (!user || !user.email || !user.emailVerified) {
        return { allowed: false, registrationRequired: false };
    }
    const snapshot = await firestoreSdk.getDoc(
        firestoreSdk.doc(db, ADMIN_COLLECTION, user.uid)
    );
    if (!snapshot.exists()) {
        return { allowed: false, registrationRequired: true };
    }
    return {
        allowed: snapshot.get("active") === true
            && snapshot.get("email") === user.email,
        registrationRequired: false
    };
}

async function verifyAdmin(user, db, firestoreSdk) {
    return (await inspectAdminRegistration(user, db, firestoreSdk)).allowed;
}

export async function initializeFirebaseAuth() {
    const context = await loadFirebase();
    return context;
}

export async function getAdminFirestore() {
    const context = await loadFirebase();
    const user = await waitForUser(context.auth, context.authSdk);
    if (!await verifyAdmin(user, context.db, context.firestoreSdk)) {
        throw new Error("有効な管理者として登録されていません。管理者へ確認してください。");
    }
    return { ...context, user };
}

export async function signInAndVerify() {
    const { auth, authSdk, db, firestoreSdk } = await loadFirebase();
    const provider = new authSdk.GoogleAuthProvider();
    provider.setCustomParameters({ prompt: "select_account" });
    const result = await authSdk.signInWithPopup(auth, provider);
    if (!result.user.email || !result.user.emailVerified) {
        await authSdk.signOut(auth);
        throw new Error("Googleで確認済みメールアドレスを使用してください。");
    }

    let registrationStatus;
    try {
        registrationStatus = await inspectAdminRegistration(result.user, db, firestoreSdk);
    } catch (error) {
        await authSdk.signOut(auth);
        throw error;
    }
    if (!registrationStatus.allowed) {
        if (!registrationStatus.registrationRequired) {
            await authSdk.signOut(auth);
            throw new Error("管理者登録が無効です。EventITadminsの管理者へ確認してください。");
        }
        const setup = {
            uid: result.user.uid,
            email: result.user.email
        };
        await authSdk.signOut(auth);
        return { setup_required: true, setup };
    }
    return { redirect_url: appPath("html/home/main.html") };
}

export async function watchAdminSession() {
    const { auth, authSdk, db, firestoreSdk } = await loadFirebase();
    authSdk.onIdTokenChanged(auth, async user => {
        if (!user) {
            window.location.replace(appPath("html/home/index.html"));
            return;
        }
        try {
            if (!await verifyAdmin(user, db, firestoreSdk)) {
                await authSdk.signOut(auth);
                window.location.replace(appPath("html/home/index.html"));
            }
        } catch (error) {
            console.error("管理者権限を確認できません:", error);
            window.location.replace(appPath("html/home/index.html"));
        }
    });
}

export async function signOutAdmin() {
    const { auth, authSdk } = await loadFirebase();
    await authSdk.signOut(auth);
}
