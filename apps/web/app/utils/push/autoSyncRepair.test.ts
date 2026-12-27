import { describe, expect, it, vi } from "vitest";
import type { IAutoSyncStatus } from "@badger/types";
import { REPAIR_WORKER_WAIT_MS, repairAutoSync, type AutoSyncRepairDeps } from "./autoSyncRepair";

const status = (overrides: Partial<IAutoSyncStatus> = {}): IAutoSyncStatus =>
    ({
        id: "grant-1",
        pushSubscriptionId: "sub-old",
        deviceLabel: "Chrome on Windows",
        ...overrides,
    }) as IAutoSyncStatus;

const KEY = { grantId: "grant-1", key: "key-material" };

function repairDeps(overrides: Partial<AutoSyncRepairDeps> = {}) {
    const order: string[] = [];
    const deps: AutoSyncRepairDeps = {
        syncPush: vi.fn(() => {
            order.push("syncPush");
            return Promise.resolve("sub-1");
        }),
        permission: vi.fn(() => "granted" as NotificationPermission),
        readKey: vi.fn(() => Promise.resolve(KEY)),
        getStatus: vi.fn(() => Promise.resolve(status())),
        waitForActiveWorker: vi.fn(() => Promise.resolve(true)),
        subscribeAndRegister: vi.fn(() => Promise.resolve("sub-new")),
        attach: vi.fn(() => {
            order.push("attach");
            return Promise.resolve(status({ pushSubscriptionId: "sub-1" }));
        }),
        ...overrides,
    };
    return { deps, order };
}

describe("repairAutoSync", () => {
    it("skips without notification permission", async () => {
        const { deps } = repairDeps({ permission: vi.fn(() => "default" as NotificationPermission) });
        expect(await repairAutoSync(deps)).toEqual({ outcome: "skipped", subscriptionId: "sub-1" });
        expect(deps.attach).not.toHaveBeenCalled();
    });

    it("skips when permission is unsupported", async () => {
        const { deps } = repairDeps({ permission: vi.fn(() => "unsupported" as const) });
        expect(await repairAutoSync(deps)).toEqual({ outcome: "skipped", subscriptionId: "sub-1" });
        expect(deps.attach).not.toHaveBeenCalled();
    });

    it("skips without a stored key", async () => {
        const { deps } = repairDeps({ readKey: vi.fn(() => Promise.resolve(null)) });
        expect(await repairAutoSync(deps)).toEqual({ outcome: "skipped", subscriptionId: "sub-1" });
        expect(deps.attach).not.toHaveBeenCalled();
    });

    it("skips without an auto-sync grant", async () => {
        const { deps } = repairDeps({ getStatus: vi.fn(() => Promise.resolve(null)) });
        expect(await repairAutoSync(deps)).toEqual({ outcome: "skipped", subscriptionId: "sub-1" });
        expect(deps.attach).not.toHaveBeenCalled();
    });

    it("skips a key that belongs to a different grant, and creates no subscription", async () => {
        const { deps } = repairDeps({
            readKey: vi.fn(() => Promise.resolve({ grantId: "grant-other", key: "key-material" })),
            syncPush: vi.fn(() => Promise.resolve(null)),
        });
        expect(await repairAutoSync(deps)).toEqual({ outcome: "skipped", subscriptionId: null });
        expect(deps.waitForActiveWorker).not.toHaveBeenCalled();
        expect(deps.subscribeAndRegister).not.toHaveBeenCalled();
        expect(deps.attach).not.toHaveBeenCalled();
    });

    it("reports already-attached when the grant holds this subscription", async () => {
        const { deps } = repairDeps({
            getStatus: vi.fn(() => Promise.resolve(status({ pushSubscriptionId: "sub-1" }))),
        });
        expect(await repairAutoSync(deps)).toEqual({ outcome: "already-attached", subscriptionId: "sub-1" });
        expect(deps.attach).not.toHaveBeenCalled();
    });

    it("attaches the grant to an existing subscription that it does not hold yet", async () => {
        const { deps } = repairDeps();
        expect(await repairAutoSync(deps)).toEqual({ outcome: "attached", subscriptionId: "sub-1" });
        expect(deps.attach).toHaveBeenCalledWith("key-material", "sub-1");
        expect(deps.waitForActiveWorker).not.toHaveBeenCalled();
        expect(deps.subscribeAndRegister).not.toHaveBeenCalled();
    });

    it("waits for an active worker, subscribes, then attaches when there is no subscription", async () => {
        const { deps, order } = repairDeps({
            syncPush: vi.fn(() => Promise.resolve(null)),
            subscribeAndRegister: vi.fn(() => {
                order.push("subscribe");
                return Promise.resolve("sub-new");
            }),
        });
        expect(await repairAutoSync(deps)).toEqual({ outcome: "attached", subscriptionId: "sub-new" });
        expect(deps.waitForActiveWorker).toHaveBeenCalledWith(REPAIR_WORKER_WAIT_MS);
        expect(deps.attach).toHaveBeenCalledWith("key-material", "sub-new");
        expect(order).toEqual(["subscribe", "attach"]);
    });

    it("fails without subscribing when the worker never becomes active", async () => {
        const { deps } = repairDeps({
            syncPush: vi.fn(() => Promise.resolve(null)),
            waitForActiveWorker: vi.fn(() => Promise.resolve(false)),
        });
        expect(await repairAutoSync(deps)).toEqual({ outcome: "failed", subscriptionId: null });
        expect(deps.subscribeAndRegister).not.toHaveBeenCalled();
        expect(deps.attach).not.toHaveBeenCalled();
    });

    it("fails when subscribing yields no subscription", async () => {
        const { deps } = repairDeps({
            syncPush: vi.fn(() => Promise.resolve(null)),
            subscribeAndRegister: vi.fn(() => Promise.resolve(null)),
        });
        expect(await repairAutoSync(deps)).toEqual({ outcome: "failed", subscriptionId: null });
        expect(deps.attach).not.toHaveBeenCalled();
    });

    it("fails and keeps the subscription id when attach throws, without rejecting", async () => {
        const { deps } = repairDeps({ attach: vi.fn(() => Promise.reject(new Error("grant turned off"))) });
        expect(await repairAutoSync(deps)).toEqual({ outcome: "failed", subscriptionId: "sub-1" });
    });

    it("fails without rejecting when syncPush throws", async () => {
        const { deps } = repairDeps({ syncPush: vi.fn(() => Promise.reject(new Error("offline"))) });
        expect(await repairAutoSync(deps)).toEqual({ outcome: "failed", subscriptionId: null });
        expect(deps.attach).not.toHaveBeenCalled();
    });

    it("syncs the push subscription before any attach", async () => {
        const { deps, order } = repairDeps();
        await repairAutoSync(deps);
        expect(order).toEqual(["syncPush", "attach"]);
    });
});
