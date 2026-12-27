import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IAutoSyncStatus } from "@badger/types";
import type { ApiClient } from "@badger/api-client";
import type { RepairOutcome, RepairResult } from "../../utils/push/autoSyncRepair";
import { REPAIR_CARD_WAIT_MS, runRepair, useAutoSyncRepair } from "./useAutoSyncRepair";

const { repairAutoSync, api, pushDeps } = vi.hoisted(() => ({
    repairAutoSync: vi.fn(),
    api: {
        getAutoSync: vi.fn(),
        attachAutoSync: vi.fn(),
    },
    pushDeps: {
        syncThisBrowserPush: vi.fn(),
        getPushRegistration: vi.fn(),
        waitForActiveRegistration: vi.fn(),
    },
}));

vi.mock("../../utils/push/autoSyncRepair", () => ({
    repairAutoSync: (...args: unknown[]) => repairAutoSync(...args),
}));
vi.mock("../../utils/push/pushDeps", () => pushDeps);

const apiClient = api as unknown as ApiClient;

function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((r) => {
        resolve = r;
    });
    return { promise, resolve };
}

/** The next repair stays in flight until the test resolves it. */
function holdNextRepair() {
    const run = deferred<RepairResult>();
    repairAutoSync.mockReturnValueOnce(run.promise);
    return run;
}

const STATUS = { id: "grant-1", pushSubscriptionId: null } as unknown as IAutoSyncStatus;

beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
});

afterEach(() => {
    vi.useRealTimers();
});

describe("runRepair", () => {
    it("runs one repair at a time: a call while one is in flight shares its outcome", async () => {
        const run = holdNextRepair();

        const first = runRepair(apiClient);
        const second = runRepair(apiClient);
        expect(repairAutoSync).toHaveBeenCalledTimes(1);

        run.resolve({ outcome: "attached", subscriptionId: "sub-1" });
        const outcomes: RepairOutcome[] = await Promise.all([first, second]);
        expect(outcomes).toEqual(["attached", "attached"]);
    });

    it("starts a new repair once the previous one has finished", async () => {
        repairAutoSync.mockResolvedValueOnce({ outcome: "skipped", subscriptionId: null });
        await runRepair(apiClient);

        repairAutoSync.mockResolvedValueOnce({ outcome: "already-attached", subscriptionId: "sub-1" });
        await expect(runRepair(apiClient)).resolves.toBe("already-attached");
        expect(repairAutoSync).toHaveBeenCalledTimes(2);
    });

    it("stays running for the card for 20 s, then stops counting as running", async () => {
        const { runningForCard, state } = useAutoSyncRepair();
        const run = holdNextRepair();

        const pending = runRepair(apiClient);
        expect(runningForCard.value).toBe(true);

        vi.advanceTimersByTime(REPAIR_CARD_WAIT_MS - 1);
        expect(runningForCard.value).toBe(true);

        vi.advanceTimersByTime(1);
        expect(runningForCard.value).toBe(false);
        expect(state.value).toBe("running");

        run.resolve({ outcome: "failed", subscriptionId: null });
        await pending;
        expect(state.value).toBe("done");
        expect(runningForCard.value).toBe(false);
    });

    it("stops running for the card as soon as the repair finishes early", async () => {
        const { runningForCard } = useAutoSyncRepair();
        repairAutoSync.mockResolvedValueOnce({ outcome: "attached", subscriptionId: "sub-2" });

        await runRepair(apiClient);

        expect(runningForCard.value).toBe(false);
    });

    it("bumps fixedCount and records the subscription when the repair attaches", async () => {
        const { fixedCount, subscriptionId } = useAutoSyncRepair();
        const before = fixedCount.value;
        repairAutoSync.mockResolvedValueOnce({ outcome: "attached", subscriptionId: "sub-3" });

        await runRepair(apiClient);

        expect(fixedCount.value).toBe(before + 1);
        expect(subscriptionId.value).toBe("sub-3");
    });

    it("does not bump fixedCount when nothing was attached, and records the subscription it found", async () => {
        const { fixedCount, subscriptionId } = useAutoSyncRepair();
        const before = fixedCount.value;
        repairAutoSync.mockResolvedValueOnce({ outcome: "skipped", subscriptionId: null });

        await runRepair(apiClient);

        expect(fixedCount.value).toBe(before);
        expect(subscriptionId.value).toBeNull();
    });
});

describe("runRepair dependencies", () => {
    async function depsFromRun() {
        repairAutoSync.mockResolvedValueOnce({ outcome: "skipped", subscriptionId: null });
        await runRepair(apiClient);
        return repairAutoSync.mock.calls[0]?.[0] as Parameters<typeof repairAutoSync>[0];
    }

    it("maps the stored status and attaches with the key and the subscription id", async () => {
        const deps = await depsFromRun();
        api.getAutoSync.mockResolvedValueOnce({ autoSync: STATUS });
        api.attachAutoSync.mockResolvedValueOnce(STATUS);

        await expect(deps.getStatus()).resolves.toEqual(STATUS);
        await deps.attach("key-material", "sub-9");

        expect(api.attachAutoSync).toHaveBeenCalledWith({ key: "key-material", pushSubscriptionId: "sub-9" });
    });

    it("reports the notification permission as unsupported where Notification does not exist", async () => {
        const deps = await depsFromRun();
        expect(deps.permission()).toBe("unsupported");
    });

    it("waits for the worker through the bounded wait and reports whether it became active", async () => {
        const deps = await depsFromRun();
        pushDeps.waitForActiveRegistration.mockResolvedValueOnce({});
        pushDeps.waitForActiveRegistration.mockResolvedValueOnce(null);

        await expect(deps.waitForActiveWorker(1000)).resolves.toBe(true);
        await expect(deps.waitForActiveWorker(1000)).resolves.toBe(false);
        expect(pushDeps.waitForActiveRegistration).toHaveBeenCalledWith(1000);
    });
});
