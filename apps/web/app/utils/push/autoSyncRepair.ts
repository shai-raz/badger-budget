import type { IAutoSyncStatus } from "@badger/types";

/** How long a repair waits for this browser's service worker to become active before giving up. */
export const REPAIR_WORKER_WAIT_MS = 10 * 60 * 1000;

export type RepairOutcome = "skipped" | "attached" | "already-attached" | "failed";

export interface AutoSyncRepairDeps {
    /** Re-registers this browser's push subscription; resolves with its row id, or null when there is none. */
    syncPush(): Promise<string | null>;
    permission(): NotificationPermission | "unsupported";
    readKey(): Promise<{ grantId: string; key: string } | null>;
    getStatus(): Promise<IAutoSyncStatus | null>;
    /** Resolves true once the service worker is active, false if that does not happen within the timeout. */
    waitForActiveWorker(timeoutMs: number): Promise<boolean>;
    /** Creates this browser's push subscription; resolves with its row id, or null when that fails. */
    subscribeAndRegister(): Promise<string | null>;
    attach(key: string, subscriptionId: string): Promise<IAutoSyncStatus>;
}

export interface RepairResult {
    outcome: RepairOutcome;
    subscriptionId: string | null;
}

/**
 * Silently re-attaches this device's auto-sync grant to its push subscription, without a PIN.
 * Only a device that holds the grant's key is repaired; any other device is skipped without creating a subscription.
 * Never throws, and never logs the key.
 */
export async function repairAutoSync(deps: AutoSyncRepairDeps): Promise<RepairResult> {
    let subscriptionId: string | null = null;
    try {
        subscriptionId = await deps.syncPush();
        if (deps.permission() !== "granted") return { outcome: "skipped", subscriptionId };

        const key = await deps.readKey();
        const status = await deps.getStatus();
        if (!key || !status || key.grantId !== status.id) return { outcome: "skipped", subscriptionId };

        if (subscriptionId && status.pushSubscriptionId === subscriptionId) {
            return { outcome: "already-attached", subscriptionId };
        }

        if (!subscriptionId) {
            if (!(await deps.waitForActiveWorker(REPAIR_WORKER_WAIT_MS))) {
                return { outcome: "failed", subscriptionId };
            }
            subscriptionId = await deps.subscribeAndRegister();
            if (!subscriptionId) return { outcome: "failed", subscriptionId };
        }

        await deps.attach(key.key, subscriptionId);
        return { outcome: "attached", subscriptionId };
    } catch {
        return { outcome: "failed", subscriptionId };
    }
}
