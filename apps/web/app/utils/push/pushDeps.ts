import type { ApiClient } from "@badger/api-client";
import { syncPushSubscription, unregisterThisBrowser, type PushRegistrationLike } from "./pushSync";

// Never `navigator.serviceWorker.ready`: it never resolves when no worker is registered (e.g. in dev).
export async function getPushRegistration(): Promise<PushRegistrationLike | undefined> {
    if (!("serviceWorker" in navigator)) return undefined;
    return navigator.serviceWorker.getRegistration();
}

/** Structural stand-in for a ServiceWorker, so the wait logic runs under node tests with fakes. */
export interface WorkerLike {
    state: string;
    addEventListener(type: "statechange", listener: () => void): void;
    removeEventListener(type: "statechange", listener: () => void): void;
}

export interface WorkerRegistrationLike extends PushRegistrationLike {
    active: WorkerLike | null;
    installing: WorkerLike | null;
}

export interface ActiveRegistrationDeps {
    getRegistration(): Promise<WorkerRegistrationLike | undefined>;
    ready(): Promise<WorkerRegistrationLike>;
}

// Read lazily: `navigator` is not defined in every runtime that imports this module.
const browserActiveRegistrationDeps: ActiveRegistrationDeps = {
    getRegistration: async () => {
        if (!("serviceWorker" in navigator)) return undefined;
        return navigator.serviceWorker.getRegistration() as Promise<WorkerRegistrationLike | undefined>;
    },
    ready: () => navigator.serviceWorker.ready as Promise<WorkerRegistrationLike>,
};

function waitForActivation(worker: WorkerLike): Promise<void> {
    return new Promise((resolve, reject) => {
        if (worker.state === "activated") return resolve();
        const onStateChange = () => {
            if (worker.state === "activated") {
                worker.removeEventListener("statechange", onStateChange);
                resolve();
            } else if (worker.state === "redundant") {
                worker.removeEventListener("statechange", onStateChange);
                reject(new Error("Service worker became redundant before activating"));
            }
        };
        worker.addEventListener("statechange", onStateChange);
    });
}

// Never rejects: any failure reads as "no active worker".
async function activeRegistration(deps: ActiveRegistrationDeps): Promise<WorkerRegistrationLike | null> {
    try {
        const registration = await deps.getRegistration();
        if (registration?.active) return registration;
        if (registration?.installing) {
            await waitForActivation(registration.installing);
            return registration;
        }
        return await deps.ready();
    } catch {
        return null;
    }
}

/**
 * The registration once its service worker is active, or null when that does not happen within timeoutMs.
 * Never rejects and never waits longer than timeoutMs.
 */
export async function waitForActiveRegistration(
    timeoutMs: number,
    deps: ActiveRegistrationDeps = browserActiveRegistrationDeps,
): Promise<WorkerRegistrationLike | null> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), timeoutMs);
    });
    try {
        return await Promise.race([activeRegistration(deps), timeout]);
    } finally {
        clearTimeout(timer);
    }
}

/**
 * Re-registers this browser's existing push subscription on app start. Silent unless one already exists.
 * Resolves with the registered row id, or null when nothing was registered.
 */
export function syncThisBrowserPush(apiClient: ApiClient): Promise<string | null> {
    return syncPushSubscription({
        permission: typeof Notification === "undefined" ? null : Notification.permission,
        getRegistration: getPushRegistration,
        fetchVapidKey: async () => (await apiClient.getVapidPublicKey()).publicKey,
        register: (data) => apiClient.registerPushSubscription(data),
        device: { userAgent: navigator.userAgent, maxTouchPoints: navigator.maxTouchPoints },
    });
}

/** Removes this browser's push subscription on the server and in the browser. Bounded by a timeout; never rejects. */
export function unregisterThisBrowserPush(apiClient: ApiClient): Promise<void> {
    return unregisterThisBrowser({
        getRegistration: getPushRegistration,
        unregister: (endpoint) => apiClient.unregisterPushSubscription(endpoint),
    });
}
