import type { IPushSubscription, IRegisterPushSubscriptionRequest } from "@badger/types";
import { fromBase64Url } from "../base64url";
import { describeDevice } from "../deviceLabel";
import { subscriptionUsesKey } from "./pushState";

// Structural stand-ins for the Push API so the logic runs under node tests with fakes.
export interface PushSubscriptionLike {
    endpoint: string;
    options: { applicationServerKey: ArrayBuffer | null };
    toJSON(): { keys?: Record<string, string> };
    unsubscribe(): Promise<boolean>;
}

export interface PushRegistrationLike {
    pushManager: {
        getSubscription(): Promise<PushSubscriptionLike | null>;
        subscribe(options: {
            userVisibleOnly: true;
            applicationServerKey: BufferSource;
        }): Promise<PushSubscriptionLike>;
    };
}

export interface DeviceInfo {
    userAgent: string;
    maxTouchPoints: number;
}

export interface PushSyncDeps {
    permission: NotificationPermission | null;
    getRegistration(): Promise<PushRegistrationLike | undefined>;
    fetchVapidKey(): Promise<string>;
    register(data: IRegisterPushSubscriptionRequest): Promise<IPushSubscription>;
    device: DeviceInfo;
}

export interface PushUnregisterDeps {
    getRegistration(): Promise<PushRegistrationLike | undefined>;
    unregister(endpoint: string): Promise<void>;
}

export interface EnablePushDeps {
    registration: PushRegistrationLike;
    publicKey: string;
    register(data: IRegisterPushSubscriptionRequest): Promise<IPushSubscription>;
    device: DeviceInfo;
}

/** A register answered 410: the user removed this endpoint from their devices, and it must not be re-added. */
export function isRemovedRegistration(error: unknown): boolean {
    return (error as { response?: { status?: number } } | null)?.response?.status === 410;
}

/** Always a new endpoint from the push service, so a removed one is never reused. */
function subscribeFresh(registration: PushRegistrationLike, publicKey: string): Promise<PushSubscriptionLike> {
    return registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: new Uint8Array(fromBase64Url(publicKey)),
    });
}

/** Returns this browser's subscription for the key, replacing one made with a different key. */
export async function ensureSubscription(
    registration: PushRegistrationLike,
    publicKey: string,
): Promise<PushSubscriptionLike> {
    const existing = await registration.pushManager.getSubscription();
    if (existing && subscriptionUsesKey(existing.options.applicationServerKey, publicKey)) return existing;
    if (existing) await existing.unsubscribe();
    return subscribeFresh(registration, publicKey);
}

export function buildRegisterRequest(
    subscription: PushSubscriptionLike,
    device: DeviceInfo,
): IRegisterPushSubscriptionRequest {
    const keys = subscription.toJSON().keys;
    if (!keys?.p256dh || !keys.auth) throw new Error("Push subscription is missing its keys");
    return {
        endpoint: subscription.endpoint,
        keys: { p256dh: keys.p256dh, auth: keys.auth },
        deviceLabel: describeDevice(device.userAgent, device.maxTouchPoints),
    };
}

/**
 * Re-registers an existing subscription (re-keying it if the VAPID key changed). Silent when there is nothing to sync.
 * Resolves with the registered row id, or null when nothing was registered.
 * A removed endpoint is turned off in this browser instead of being re-added: the page then shows "Off".
 */
export async function syncPushSubscription(deps: PushSyncDeps): Promise<string | null> {
    if (deps.permission !== "granted") return null;
    const registration = await deps.getRegistration();
    if (!registration) return null;
    const existing = await registration.pushManager.getSubscription();
    if (!existing) return null;

    const publicKey = await deps.fetchVapidKey();
    const subscription = await ensureSubscription(registration, publicKey);
    try {
        const registered = await deps.register(buildRegisterRequest(subscription, deps.device));
        return registered.id;
    } catch (error) {
        if (!isRemovedRegistration(error)) throw error;
        await subscription.unsubscribe();
        return null;
    }
}

/**
 * The deliberate Turn on. A removed endpoint (the browser still holds it) is dropped and replaced by a new one,
 * so an explicit enable never leaves the device stuck.
 */
export async function enablePushSubscription(deps: EnablePushDeps): Promise<string> {
    const subscription = await ensureSubscription(deps.registration, deps.publicKey);
    try {
        const registered = await deps.register(buildRegisterRequest(subscription, deps.device));
        return registered.id;
    } catch (error) {
        if (!isRemovedRegistration(error)) throw error;
    }

    await subscription.unsubscribe();
    const fresh = await subscribeFresh(deps.registration, deps.publicKey);
    const registered = await deps.register(buildRegisterRequest(fresh, deps.device));
    return registered.id;
}

/** Best-effort removal of this browser's subscription on logout. Never rejects, and resolves within timeoutMs. */
export async function unregisterThisBrowser(deps: PushUnregisterDeps, timeoutMs = 3000): Promise<void> {
    const work = (async () => {
        const registration = await deps.getRegistration();
        const subscription = await registration?.pushManager.getSubscription();
        if (!subscription) return;
        try {
            await deps.unregister(subscription.endpoint);
        } catch {
            // Unsubscribe anyway: the browser must stop receiving pushes for the signed-out user.
        }
        await subscription.unsubscribe();
    })().catch(() => undefined);

    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
    });
    try {
        await Promise.race([work, timeout]);
    } finally {
        clearTimeout(timer);
    }
}
