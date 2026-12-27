import { beforeEach, describe, expect, it, vi } from "vitest";
import type { IAutoSyncStatus } from "@badger/types";
import type { ApiClient } from "@badger/api-client";
import type { RepairResult } from "../../utils/push/autoSyncRepair";
import { AUTO_SYNC_ERROR_MESSAGES, AutoSyncError, autoSyncErrorMessage, useAutoSync } from "./useAutoSync";
import { REPAIR_CARD_WAIT_MS, runRepair, useAutoSyncRepair } from "./useAutoSyncRepair";

const { api, pushDevice, keyStore, repairAutoSync } = vi.hoisted(() => ({
    api: {
        getAutoSync: vi.fn(),
        enableAutoSync: vi.fn(),
        attachAutoSync: vi.fn(),
        updateAutoSyncSchedule: vi.fn(),
        disableAutoSync: vi.fn(),
    },
    pushDevice: { enable: vi.fn(), state: { value: "off" as string }, error: { value: null as Error | null } },
    keyStore: { save: vi.fn(), load: vi.fn(), clear: vi.fn() },
    repairAutoSync: vi.fn(),
}));

vi.mock("../useApiClient", () => ({ useApiClient: () => api }));
vi.mock("../notifications/usePushDevice", () => ({ usePushDevice: () => pushDevice }));
vi.mock("../../utils/push/autoSyncRepair", () => ({
    repairAutoSync: (...args: unknown[]) => repairAutoSync(...args),
}));
vi.mock("../../utils/push/autoSyncKeyStore", () => ({
    saveAutoSyncKey: (...args: unknown[]) => keyStore.save(...args),
    loadAutoSyncKey: (...args: unknown[]) => keyStore.load(...args),
    clearAutoSyncKey: (...args: unknown[]) => keyStore.clear(...args),
}));

const HOURS_STATUS: IAutoSyncStatus = {
    id: "grant-1",
    intervalUnit: "hours",
    intervalCount: 4,
    windowStartMinute: 420,
    windowEndMinute: 1320,
    runAtMinute: null,
    timeZone: "America/New_York",
    deviceLabel: "Chrome on Windows",
    pushSubscriptionId: "sub-1",
    durationDays: 30,
    expiresAt: "2026-12-12T00:00:00.000Z",
    nextRunAt: "2026-11-12T12:00:00.000Z",
    lastRunAt: null,
    missedRuns: 0,
    unreachable: false,
    createdAt: "2026-11-12T00:00:00.000Z",
    includedConnections: [],
    notIncludedConnections: [],
};

const DAYS_STATUS: IAutoSyncStatus = {
    ...HOURS_STATUS,
    id: "grant-2",
    intervalUnit: "days",
    intervalCount: 3,
    windowStartMinute: null,
    windowEndMinute: null,
    runAtMinute: 540,
    durationDays: 90,
};

const HOURS_SCHEDULE = {
    intervalUnit: "hours",
    intervalCount: 4,
    windowStartMinute: 420,
    windowEndMinute: 1320,
} as const;
const DAYS_SCHEDULE = { intervalUnit: "days", intervalCount: 3, runAtMinute: 540 } as const;

beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 Chrome/120.0 (Windows NT 10.0)", maxTouchPoints: 0 });
    vi.stubGlobal("useRuntimeConfig", () => ({ public: { apiBaseUrl: "https://api.test/api/v1" } }));
    pushDevice.enable.mockResolvedValue("sub-1");
    pushDevice.state.value = "on";
    pushDevice.error.value = null;
    api.enableAutoSync.mockImplementation((body: { intervalUnit: string }) =>
        Promise.resolve(body.intervalUnit === "hours" ? HOURS_STATUS : DAYS_STATUS),
    );
    api.updateAutoSyncSchedule.mockResolvedValue(HOURS_STATUS);
    api.disableAutoSync.mockResolvedValue(undefined);
    keyStore.save.mockResolvedValue(undefined);
    keyStore.clear.mockResolvedValue(undefined);
    keyStore.load.mockResolvedValue(null);
});

describe("useAutoSync.enable", () => {
    it("uses a push subscription id taken earlier in the tap without asking for push again", async () => {
        const autoSync = useAutoSync();
        const pushSubscriptionId = await autoSync.ensurePushSubscriptionId();
        pushDevice.enable.mockClear();

        await autoSync.enable({
            pin: "1234",
            schedule: { ...HOURS_SCHEDULE },
            durationDays: 30,
            pushSubscriptionId,
        });

        expect(pushDevice.enable).not.toHaveBeenCalled();
        expect(api.enableAutoSync.mock.calls[0]?.[0]).toMatchObject({ pushSubscriptionId: "sub-1" });
    });

    it("sends the hours window and omits the run time", async () => {
        const autoSync = useAutoSync();

        await autoSync.enable({ pin: "1234", schedule: { ...HOURS_SCHEDULE }, durationDays: 30 });

        const body = api.enableAutoSync.mock.calls[0]?.[0];
        expect(body).toEqual({
            intervalUnit: "hours",
            intervalCount: 4,
            windowStartMinute: 420,
            windowEndMinute: 1320,
            timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
            pin: "1234",
            key: expect.any(String),
            deviceLabel: "Chrome on Windows",
            pushSubscriptionId: "sub-1",
            durationDays: 30,
        });
        expect(body).not.toHaveProperty("runAtMinute");
    });

    it("sends the run time and omits the window for a daily schedule", async () => {
        const autoSync = useAutoSync();

        await autoSync.enable({ pin: "1234", schedule: { ...DAYS_SCHEDULE }, durationDays: 90 });

        const body = api.enableAutoSync.mock.calls[0]?.[0];
        expect(body).toMatchObject({ intervalUnit: "days", intervalCount: 3, runAtMinute: 540, durationDays: 90 });
        expect(body).not.toHaveProperty("windowStartMinute");
        expect(body).not.toHaveProperty("windowEndMinute");
    });

    it("stores a 32-byte device key under the granted id only after the API accepted it", async () => {
        const autoSync = useAutoSync();

        await autoSync.enable({ pin: "1234", schedule: { ...HOURS_SCHEDULE }, durationDays: 30 });

        const sentKey: string = api.enableAutoSync.mock.calls[0]?.[0].key;
        expect(sentKey).toHaveLength(43);
        expect(keyStore.save).toHaveBeenCalledWith({
            grantId: "grant-1",
            key: sentKey,
            apiBaseUrl: "https://api.test/api/v1",
        });
        expect(api.enableAutoSync.mock.invocationCallOrder[0] ?? 0).toBeLessThan(
            keyStore.save.mock.invocationCallOrder[0] ?? 0,
        );
        expect(autoSync.status.value).toEqual(HOURS_STATUS);
        expect(autoSync.holdsGrant.value).toBe(true);
    });

    it("stores nothing when the API call fails", async () => {
        api.enableAutoSync.mockRejectedValueOnce(new Error("wrong PIN"));
        const autoSync = useAutoSync();

        await expect(
            autoSync.enable({ pin: "0000", schedule: { ...HOURS_SCHEDULE }, durationDays: 30 }),
        ).rejects.toThrow("wrong PIN");

        expect(keyStore.save).not.toHaveBeenCalled();
        expect(autoSync.status.value).toBeNull();
        expect(autoSync.holdsGrant.value).toBe(false);
    });

    it("throws a typed denied error and makes no API call when push permission is refused", async () => {
        pushDevice.enable.mockResolvedValueOnce(null);
        pushDevice.state.value = "denied";
        const autoSync = useAutoSync();

        const attempt = autoSync.enable({ pin: "1234", schedule: { ...HOURS_SCHEDULE }, durationDays: 30 });

        await expect(attempt).rejects.toBeInstanceOf(AutoSyncError);
        await expect(attempt).rejects.toMatchObject({ reason: "push-denied" });
        expect(api.enableAutoSync).not.toHaveBeenCalled();
        expect(keyStore.save).not.toHaveBeenCalled();
    });

    it("throws a typed unavailable error when this device cannot get a push subscription", async () => {
        pushDevice.enable.mockResolvedValueOnce(null);
        pushDevice.state.value = "unsupported";
        const autoSync = useAutoSync();

        await expect(
            autoSync.enable({ pin: "1234", schedule: { ...HOURS_SCHEDULE }, durationDays: 30 }),
        ).rejects.toMatchObject({
            reason: "push-unavailable",
        });
        expect(api.enableAutoSync).not.toHaveBeenCalled();
    });

    it("throws a typed denied error when the permission prompt was dismissed (state off)", async () => {
        pushDevice.enable.mockResolvedValueOnce(null);
        pushDevice.state.value = "off";
        const autoSync = useAutoSync();

        await expect(
            autoSync.enable({ pin: "1234", schedule: { ...HOURS_SCHEDULE }, durationDays: 30 }),
        ).rejects.toMatchObject({ reason: "push-denied" });
        expect(api.enableAutoSync).not.toHaveBeenCalled();
    });

    it("rethrows an API push failure so the server's message shows", async () => {
        const failure = Object.assign(new Error("register failed: 500"), {
            response: { status: 500, data: { message: "Push registration is unavailable" } },
        });
        pushDevice.enable.mockResolvedValueOnce(null);
        pushDevice.state.value = "off";
        pushDevice.error.value = failure;
        const autoSync = useAutoSync();

        const attempt = autoSync.enable({ pin: "1234", schedule: { ...HOURS_SCHEDULE }, durationDays: 30 });

        await expect(attempt).rejects.toBe(failure);
        await expect(attempt).rejects.not.toBeInstanceOf(AutoSyncError);
        expect(api.enableAutoSync).not.toHaveBeenCalled();
    });

    it("wraps a browser push failure as push-failed and keeps the browser error as its cause", async () => {
        const failure = new DOMException("Registration failed - push service error", "AbortError");
        pushDevice.enable.mockResolvedValueOnce(null);
        pushDevice.state.value = "off";
        pushDevice.error.value = failure;
        const autoSync = useAutoSync();

        const attempt = autoSync.enable({ pin: "1234", schedule: { ...HOURS_SCHEDULE }, durationDays: 30 });

        await expect(attempt).rejects.toMatchObject({ reason: "push-failed", cause: failure });
        expect(api.enableAutoSync).not.toHaveBeenCalled();
    });

    it("keeps push-unavailable for an unsupported device even when a push error was recorded", async () => {
        pushDevice.enable.mockResolvedValueOnce(null);
        pushDevice.state.value = "unsupported";
        pushDevice.error.value = new Error("Push is not available in this browser");
        const autoSync = useAutoSync();

        await expect(
            autoSync.enable({ pin: "1234", schedule: { ...HOURS_SCHEDULE }, durationDays: 30 }),
        ).rejects.toMatchObject({ reason: "push-unavailable" });
        expect(api.enableAutoSync).not.toHaveBeenCalled();
    });
});

describe("useAutoSync.refresh and holdsGrant", () => {
    it("holds the grant when the stored key belongs to the current status", async () => {
        api.getAutoSync.mockResolvedValueOnce({ autoSync: HOURS_STATUS });
        keyStore.load.mockResolvedValueOnce({ grantId: "grant-1", key: "k", apiBaseUrl: "/api/v1" });
        const autoSync = useAutoSync();

        await autoSync.refresh();

        expect(autoSync.status.value).toEqual(HOURS_STATUS);
        expect(autoSync.holdsGrant.value).toBe(true);
        expect(autoSync.loading.value).toBe(false);
    });

    it("does not hold the grant when the stored key belongs to another grant", async () => {
        api.getAutoSync.mockResolvedValueOnce({ autoSync: HOURS_STATUS });
        keyStore.load.mockResolvedValueOnce({ grantId: "older", key: "k", apiBaseUrl: "/api/v1" });
        const autoSync = useAutoSync();

        await autoSync.refresh();

        expect(autoSync.holdsGrant.value).toBe(false);
    });

    it("reloads quietly without raising the loading flag", async () => {
        api.getAutoSync.mockResolvedValueOnce({ autoSync: HOURS_STATUS });
        const autoSync = useAutoSync();

        const pending = autoSync.refresh({ quiet: true });
        expect(autoSync.loading.value).toBe(false);
        await pending;

        expect(autoSync.status.value).toEqual(HOURS_STATUS);
        expect(autoSync.loading.value).toBe(false);
    });

    it("does not hold a grant when auto-sync is off", async () => {
        api.getAutoSync.mockResolvedValueOnce({ autoSync: null });
        keyStore.load.mockResolvedValueOnce({ grantId: "grant-1", key: "k", apiBaseUrl: "/api/v1" });
        const autoSync = useAutoSync();

        await autoSync.refresh();

        expect(autoSync.status.value).toBeNull();
        expect(autoSync.holdsGrant.value).toBe(false);
    });
});

describe("useAutoSync.updateSchedule", () => {
    it("sends the new schedule with the browser time zone and keeps the returned status", async () => {
        const autoSync = useAutoSync();

        await autoSync.updateSchedule({ ...DAYS_SCHEDULE });

        expect(api.updateAutoSyncSchedule).toHaveBeenCalledWith({
            intervalUnit: "days",
            intervalCount: 3,
            runAtMinute: 540,
            timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        });
        expect(autoSync.status.value).toEqual(HOURS_STATUS);
    });
});

describe("useAutoSync.disable", () => {
    it("turns auto-sync off on the API and clears the device key", async () => {
        api.getAutoSync.mockResolvedValueOnce({ autoSync: HOURS_STATUS });
        keyStore.load.mockResolvedValueOnce({ grantId: "grant-1", key: "k", apiBaseUrl: "/api/v1" });
        const autoSync = useAutoSync();
        await autoSync.refresh();
        expect(autoSync.holdsGrant.value).toBe(true);

        await autoSync.disable();

        expect(api.disableAutoSync).toHaveBeenCalledTimes(1);
        expect(keyStore.clear).toHaveBeenCalledTimes(1);
        expect(autoSync.status.value).toBeNull();
        expect(autoSync.holdsGrant.value).toBe(false);
    });

    it("keeps the device key when the API call fails", async () => {
        api.disableAutoSync.mockRejectedValueOnce(new Error("offline"));
        const autoSync = useAutoSync();

        await expect(autoSync.disable()).rejects.toThrow("offline");
        expect(keyStore.clear).not.toHaveBeenCalled();
    });
});

describe("useAutoSync.renew", () => {
    it("re-enables with the current hours schedule and duration", async () => {
        api.getAutoSync.mockResolvedValueOnce({ autoSync: HOURS_STATUS });
        const autoSync = useAutoSync();
        await autoSync.refresh();

        await autoSync.renew("1234");

        expect(api.enableAutoSync).toHaveBeenCalledWith(
            expect.objectContaining({
                intervalUnit: "hours",
                intervalCount: 4,
                windowStartMinute: 420,
                windowEndMinute: 1320,
                durationDays: 30,
                pin: "1234",
            }),
        );
    });

    it("re-enables with the current daily schedule and duration", async () => {
        api.getAutoSync.mockResolvedValueOnce({ autoSync: DAYS_STATUS });
        const autoSync = useAutoSync();
        await autoSync.refresh();

        await autoSync.renew("1234");

        const body = api.enableAutoSync.mock.calls[0]?.[0];
        expect(body).toMatchObject({ intervalUnit: "days", intervalCount: 3, runAtMinute: 540, durationDays: 90 });
        expect(body).not.toHaveProperty("windowStartMinute");
    });

    it("refuses to renew when auto-sync is not on", async () => {
        const autoSync = useAutoSync();

        await expect(autoSync.renew("1234")).rejects.toThrow("Auto-sync is not on");
        expect(api.enableAutoSync).not.toHaveBeenCalled();
    });
});

describe("useAutoSync.enable when the key cannot be stored", () => {
    it("turns the new grant off on the API and rethrows the storage error", async () => {
        keyStore.save.mockRejectedValueOnce(new Error("quota exceeded"));
        const autoSync = useAutoSync();

        await expect(
            autoSync.enable({ pin: "1234", schedule: { ...HOURS_SCHEDULE }, durationDays: 30 }),
        ).rejects.toThrow("quota exceeded");

        expect(api.disableAutoSync).toHaveBeenCalledTimes(1);
        expect(autoSync.status.value).toBeNull();
        expect(autoSync.holdsGrant.value).toBe(false);
    });

    it("turns a silently renewed grant off too, and does not keep the old key", async () => {
        api.getAutoSync.mockResolvedValueOnce({ autoSync: HOURS_STATUS });
        const autoSync = useAutoSync();
        await autoSync.refresh();
        keyStore.save.mockRejectedValueOnce(new Error("quota exceeded"));

        await expect(autoSync.renew("1234")).rejects.toThrow("quota exceeded");

        expect(api.disableAutoSync).toHaveBeenCalledTimes(1);
        expect(keyStore.clear).toHaveBeenCalled();
    });

    it("still rethrows the storage error when turning the grant off also fails", async () => {
        keyStore.save.mockRejectedValueOnce(new Error("quota exceeded"));
        api.disableAutoSync.mockRejectedValueOnce(new Error("offline"));
        const autoSync = useAutoSync();

        await expect(
            autoSync.enable({ pin: "1234", schedule: { ...HOURS_SCHEDULE }, durationDays: 30 }),
        ).rejects.toThrow("quota exceeded");
    });
});

describe("autoSyncErrorMessage", () => {
    it("maps an AutoSyncError to its copy, a server message to itself, and anything else to the fallback", () => {
        expect(autoSyncErrorMessage(new AutoSyncError("push-failed"), "Fallback")).toBe(
            AUTO_SYNC_ERROR_MESSAGES["push-failed"],
        );
        const apiError = Object.assign(new Error("Unauthorized"), { response: { data: { message: "Sign in again" } } });
        expect(autoSyncErrorMessage(apiError, "Fallback")).toBe("Sign in again");
        expect(autoSyncErrorMessage(new Error("Failed to fetch"), "Fallback")).toBe("Fallback");
    });
});

describe("useAutoSync.attach", () => {
    beforeEach(() => {
        useAutoSyncRepair().subscriptionId.value = null;
    });

    it("takes the push subscription first, before reading the key or calling the API", async () => {
        keyStore.load.mockResolvedValueOnce({ grantId: "grant-1", key: "k", apiBaseUrl: "/api/v1" });
        api.attachAutoSync.mockResolvedValueOnce(HOURS_STATUS);
        api.getAutoSync.mockResolvedValueOnce({ autoSync: HOURS_STATUS });

        await useAutoSync().attach();

        expect(pushDevice.enable).toHaveBeenCalled();
        expect(keyStore.load).toHaveBeenCalled();
        expect(Math.min(...pushDevice.enable.mock.invocationCallOrder)).toBeLessThan(
            Math.min(...keyStore.load.mock.invocationCallOrder),
        );
        expect(Math.min(...pushDevice.enable.mock.invocationCallOrder)).toBeLessThan(
            Math.min(...api.attachAutoSync.mock.invocationCallOrder),
        );
    });

    it("re-links the stored key to the tapped subscription and records it for the repair state", async () => {
        keyStore.load.mockResolvedValueOnce({ grantId: "grant-1", key: "stored-key", apiBaseUrl: "/api/v1" });
        api.attachAutoSync.mockResolvedValueOnce(HOURS_STATUS);
        api.getAutoSync.mockResolvedValueOnce({ autoSync: HOURS_STATUS });
        const autoSync = useAutoSync();

        const result = await autoSync.attach();

        expect(api.attachAutoSync).toHaveBeenCalledWith({ key: "stored-key", pushSubscriptionId: "sub-1" });
        expect(useAutoSyncRepair().subscriptionId.value).toBe("sub-1");
        expect(result).toEqual(HOURS_STATUS);
        expect(autoSync.status.value).toEqual(HOURS_STATUS);
        expect(autoSync.loading.value).toBe(false);
    });

    it("throws a key-missing error and makes no attach call when this device holds no key", async () => {
        keyStore.load.mockResolvedValueOnce(null);

        await expect(useAutoSync().attach()).rejects.toMatchObject({ reason: "key-missing" });
        expect(api.attachAutoSync).not.toHaveBeenCalled();
    });

    it("maps a refused push permission to push-denied and makes no further calls", async () => {
        pushDevice.enable.mockResolvedValueOnce(null);
        pushDevice.state.value = "denied";

        await expect(useAutoSync().attach()).rejects.toMatchObject({ reason: "push-denied" });
        expect(keyStore.load).not.toHaveBeenCalled();
        expect(api.attachAutoSync).not.toHaveBeenCalled();
    });
});

describe("useAutoSync.paused", () => {
    beforeEach(() => {
        useAutoSyncRepair().subscriptionId.value = null;
    });

    async function holdingGrant(status: IAutoSyncStatus) {
        api.getAutoSync.mockResolvedValueOnce({ autoSync: status });
        keyStore.load.mockResolvedValueOnce({ grantId: status.id, key: "k", apiBaseUrl: "/api/v1" });
        const autoSync = useAutoSync();
        await autoSync.refresh();
        return autoSync;
    }

    it("is paused when this device holds the key but the grant has no push subscription", async () => {
        const autoSync = await holdingGrant({ ...HOURS_STATUS, pushSubscriptionId: null });
        expect(autoSync.paused.value).toBe(true);
    });

    it("is paused when the grant is on a subscription other than this browser's", async () => {
        useAutoSyncRepair().subscriptionId.value = "sub-2";
        const autoSync = await holdingGrant(HOURS_STATUS);
        expect(autoSync.paused.value).toBe(true);
    });

    it("is not paused when the grant is on this browser's subscription", async () => {
        useAutoSyncRepair().subscriptionId.value = "sub-1";
        const autoSync = await holdingGrant(HOURS_STATUS);
        expect(autoSync.paused.value).toBe(false);
    });

    it("is not paused without the key, since the card then shows the plain On state", async () => {
        api.getAutoSync.mockResolvedValueOnce({ autoSync: { ...HOURS_STATUS, pushSubscriptionId: null } });
        keyStore.load.mockResolvedValueOnce(null);
        const autoSync = useAutoSync();
        await autoSync.refresh();

        expect(autoSync.paused.value).toBe(false);
    });

    it("is not paused while the repair is still running for the card, and is once the wait is over", async () => {
        vi.useFakeTimers();
        try {
            const autoSync = await holdingGrant({ ...HOURS_STATUS, pushSubscriptionId: null });
            let finish!: (value: unknown) => void;
            repairAutoSync.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));

            const pending = runRepair(api as unknown as ApiClient);
            expect(autoSync.paused.value).toBe(false);

            vi.advanceTimersByTime(REPAIR_CARD_WAIT_MS);
            expect(autoSync.paused.value).toBe(true);

            finish({ outcome: "failed", subscriptionId: null });
            await pending;
        } finally {
            vi.useRealTimers();
        }
    });
});

describe("useAutoSync.paused after enable or renew", () => {
    beforeEach(() => {
        useAutoSyncRepair().subscriptionId.value = null;
    });

    it("is not paused right after a first enable, when the app-start repair recorded no subscription", async () => {
        const autoSync = useAutoSync();

        await autoSync.enable({ pin: "1234", schedule: { ...HOURS_SCHEDULE }, durationDays: 30 });

        expect(autoSync.holdsGrant.value).toBe(true);
        expect(useAutoSyncRepair().subscriptionId.value).toBe("sub-1");
        expect(autoSync.paused.value).toBe(false);
    });

    it("is not paused after a renew that moves the grant to a new subscription id", async () => {
        useAutoSyncRepair().subscriptionId.value = "sub-1";
        api.getAutoSync.mockResolvedValueOnce({ autoSync: HOURS_STATUS });
        keyStore.load.mockResolvedValueOnce({ grantId: "grant-1", key: "k", apiBaseUrl: "/api/v1" });
        const autoSync = useAutoSync();
        await autoSync.refresh();
        pushDevice.enable.mockResolvedValueOnce("sub-2");
        api.enableAutoSync.mockResolvedValueOnce({ ...HOURS_STATUS, pushSubscriptionId: "sub-2" });

        await autoSync.renew("1234");

        expect(api.enableAutoSync.mock.calls[0]?.[0]).toMatchObject({ pushSubscriptionId: "sub-2" });
        expect(useAutoSyncRepair().subscriptionId.value).toBe("sub-2");
        expect(autoSync.paused.value).toBe(false);
    });
});

describe("useAutoSync.attach during a background repair", () => {
    it("keeps the subscription from Fix when the in-flight repair then fails with none", async () => {
        useAutoSyncRepair().subscriptionId.value = null;
        let finishRepair!: (value: RepairResult) => void;
        repairAutoSync.mockReturnValueOnce(new Promise<RepairResult>((resolve) => (finishRepair = resolve)));
        const pending = runRepair(api as unknown as ApiClient);
        keyStore.load.mockResolvedValue({ grantId: "grant-1", key: "k", apiBaseUrl: "/api/v1" });
        api.attachAutoSync.mockResolvedValueOnce({ ...HOURS_STATUS, pushSubscriptionId: "sub-1" });
        api.getAutoSync.mockResolvedValueOnce({ autoSync: { ...HOURS_STATUS, pushSubscriptionId: "sub-1" } });
        const autoSync = useAutoSync();

        await autoSync.attach();
        finishRepair({ outcome: "failed", subscriptionId: null });
        await pending;

        expect(useAutoSyncRepair().subscriptionId.value).toBe("sub-1");
        expect(autoSync.paused.value).toBe(false);
    });
});

describe("useAutoSync background repair", () => {
    it("quietly reloads its status when a repair attaches the grant", async () => {
        const autoSync = useAutoSync();
        // Every instance from earlier tests also watches the counter, so the reload must not depend on one call.
        api.getAutoSync.mockResolvedValue({ autoSync: HOURS_STATUS });
        repairAutoSync.mockResolvedValueOnce({ outcome: "attached", subscriptionId: "sub-1" });

        await runRepair(api as unknown as ApiClient);

        await vi.waitFor(() => expect(autoSync.status.value).toEqual(HOURS_STATUS));
        expect(autoSync.loading.value).toBe(false);
    });
});
