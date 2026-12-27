import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
    afterPageSettles,
    applySwEvent,
    autoSwitchDecision,
    displayedSwUpdate,
    OPEN_SWITCH_SETTLE_MS,
    deriveSwState,
    initialSwUpdate,
    nextUpdateCheck,
    RETRY_DELAYS_MS,
    retryDelayMs,
    shouldReloadOnControllerChange,
    type SwRegistrationLike,
    type SwUpdate,
} from "./swUpdate";

const idle: SwRegistrationLike = { installing: null, waiting: null };
const installing: SwRegistrationLike = { installing: {}, waiting: null };
const installingOverActive: SwRegistrationLike = { installing: {}, waiting: null, active: {} };
const waiting: SwRegistrationLike = { installing: null, waiting: {} };

const sw = (overrides: Partial<SwUpdate> = {}): SwUpdate => ({
    state: "current",
    checkStartedAt: null,
    checkEndedAt: null,
    fruitless: 0,
    ...overrides,
});

const NO_LIVE = { serverLive: false, liveAt: null, plainReloadBlocked: false };

describe("initialSwUpdate", () => {
    it("starts checking when a service worker is supported, none when not", () => {
        expect(initialSwUpdate(true)).toEqual({
            state: "checking",
            checkStartedAt: null,
            checkEndedAt: null,
            fruitless: 0,
        });
        expect(initialSwUpdate(false).state).toBe("none");
    });
});

describe("deriveSwState", () => {
    it("is waiting whenever a worker is waiting, whatever the event", () => {
        expect(deriveSwState(waiting, "check-resolved", true, true)).toBe("waiting");
        expect(deriveSwState(waiting, "check-rejected", true, true)).toBe("waiting");
        expect(deriveSwState(waiting, "redundant", true, true)).toBe("waiting");
    });

    it("is downloading whenever a worker is installing over an active one and none is waiting", () => {
        expect(deriveSwState(installing, "check-resolved", true, true)).toBe("downloading");
        expect(deriveSwState(installing, "redundant", true, true)).toBe("downloading");
        expect(deriveSwState(installing, "installed", true, true)).toBe("downloading");
    });

    it("is checking when a check starts with nothing waiting or installing", () => {
        expect(deriveSwState(idle, "check-start", true, true)).toBe("checking");
    });

    it("is current when a check resolves with nothing new", () => {
        expect(deriveSwState(idle, "check-resolved", true, true)).toBe("current");
    });

    it("is failed when a check is rejected with nothing waiting or installing", () => {
        expect(deriveSwState(idle, "check-rejected", true, true)).toBe("failed");
    });

    it("is failed when a download turns redundant with nothing waiting or installing", () => {
        expect(deriveSwState(idle, "redundant", true, true)).toBe("failed");
    });

    it("is downloading, not failed, when a download turns redundant while a newer worker installs", () => {
        expect(deriveSwState(installing, "redundant", true, true)).toBe("downloading");
    });

    it("is failed when registering fails and a worker already controls the page", () => {
        expect(deriveSwState(null, "register-failed", true, true)).toBe("failed");
    });

    it("is none when registering fails and no worker controls the page", () => {
        expect(deriveSwState(null, "register-failed", false, false)).toBe("none");
    });

    it("is waiting after an install finishes with a worker waiting", () => {
        expect(deriveSwState(waiting, "installed", true, true)).toBe("waiting");
    });

    it("is current when a worker finishes installing and nothing is waiting (first install)", () => {
        expect(deriveSwState(idle, "installed", false, false)).toBe("current");
    });

    it("is downloading when an installing event arrives before the registration shows it", () => {
        expect(deriveSwState(idle, "installing", true, true)).toBe("downloading");
    });

    it("is not downloading during a first install, with no worker active at load or now", () => {
        expect(deriveSwState(installing, "check-resolved", true, false)).toBe("current");
        expect(deriveSwState(installing, "redundant", true, false)).toBe("failed");
        expect(deriveSwState(idle, "installing", true, false)).toBe("current");
    });

    it("is downloading when a worker became active after the page loaded without one", () => {
        expect(deriveSwState(installingOverActive, "installing", true, false)).toBe("downloading");
    });
});

describe("applySwEvent", () => {
    it("records the check start time", () => {
        const next = applySwEvent(initialSwUpdate(true), idle, "check-start", true, 1_000, true);
        expect(next).toMatchObject({ state: "checking", checkStartedAt: 1_000 });
    });

    it("records the end time and counts a fruitless check when nothing is new", () => {
        const next = applySwEvent(
            sw({ state: "checking", checkStartedAt: 1_000 }),
            idle,
            "check-resolved",
            true,
            2_000,
            true,
        );
        expect(next).toEqual({ state: "current", checkStartedAt: 1_000, checkEndedAt: 2_000, fruitless: 1 });
    });

    it("counts each failed check, so the backoff grows", () => {
        const first = applySwEvent(sw({ state: "checking" }), idle, "check-rejected", true, 1_000, true);
        const second = applySwEvent(first, idle, "check-rejected", true, 2_000, true);
        expect(first).toMatchObject({ state: "failed", checkEndedAt: 1_000, fruitless: 1 });
        expect(second).toMatchObject({ state: "failed", checkEndedAt: 2_000, fruitless: 2 });
    });

    it("resets the fruitless count when a download starts", () => {
        const next = applySwEvent(sw({ state: "failed", fruitless: 3 }), installing, "installing", true, 1_000, true);
        expect(next).toMatchObject({ state: "downloading", fruitless: 0 });
    });

    it("does not show a first install as a download", () => {
        const next = applySwEvent(sw({ state: "checking" }), installing, "installing", true, 1_000, false);
        expect(next.state).toBe("current");
    });

    it("resets the fruitless count when a version is waiting", () => {
        const next = applySwEvent(sw({ state: "downloading", fruitless: 2 }), waiting, "installed", true, 1_000, true);
        expect(next).toMatchObject({ state: "waiting", fruitless: 0 });
    });

    it("does not count a check that is still running", () => {
        const checking = applySwEvent(sw({ fruitless: 2 }), idle, "check-start", true, 1_000, true);
        expect(checking).toMatchObject({ state: "checking", fruitless: 2 });
    });

    it("counts a download superseded by a newer worker as downloading, not failed", () => {
        const superseded = applySwEvent(sw({ fruitless: 2 }), installing, "redundant", true, 1_000, true);
        expect(superseded).toMatchObject({ state: "downloading", fruitless: 0, checkEndedAt: null });
    });

    it("keeps the previous timestamps for states that end no check", () => {
        const prev = sw({ checkStartedAt: 500, checkEndedAt: 600, fruitless: 1 });
        expect(applySwEvent(prev, installing, "installing", true, 1_000, true)).toMatchObject({
            state: "downloading",
            checkStartedAt: 500,
            checkEndedAt: 600,
        });
    });
});

describe("shouldReloadOnControllerChange", () => {
    it("reloads when a worker was active at load and the page is not reloading yet", () => {
        expect(shouldReloadOnControllerChange(true, false)).toBe(true);
    });

    it("never reloads on the first install, when no worker was active at load (AC7)", () => {
        expect(shouldReloadOnControllerChange(false, false)).toBe(false);
    });

    it("does not reload a second time once a reload is underway", () => {
        expect(shouldReloadOnControllerChange(true, true)).toBe(false);
    });
});

describe("autoSwitchDecision", () => {
    it("switches when a version was waiting at open, even with the page touched (A3)", () => {
        expect(autoSwitchDecision(true, false)).toBe("switch");
        expect(autoSwitchDecision(true, true)).toBe("switch");
    });

    it("switches when a download finishes after open and the page is untouched (A4)", () => {
        expect(autoSwitchDecision(false, false)).toBe("switch");
    });

    it("shows the toast when a download finishes after open and the user has interacted (A4)", () => {
        expect(autoSwitchDecision(false, true)).toBe("toast");
    });
});

describe("displayedSwUpdate", () => {
    const waiting: SwUpdate = { state: "waiting", checkStartedAt: 1, checkEndedAt: 2, fruitless: 0 };

    it("shows a waiting worker as downloading while its switch is pending", () => {
        expect(displayedSwUpdate(waiting, true).state).toBe("downloading");
    });

    it("shows a waiting worker as waiting once no switch is pending", () => {
        expect(displayedSwUpdate(waiting, false)).toBe(waiting);
    });

    it("leaves other states alone", () => {
        const downloading: SwUpdate = { ...waiting, state: "downloading" };
        expect(displayedSwUpdate(downloading, true)).toBe(downloading);
    });
});

describe("afterPageSettles", () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    const fakeWindow = (readyState: DocumentReadyState) => {
        const listeners: Array<() => void> = [];
        const win = {
            document: { readyState },
            addEventListener: (_type: string, listener: () => void) => listeners.push(listener),
        };
        return { win, load: () => listeners.forEach((listener) => listener()) };
    };

    it("runs once the page has loaded, after the settle delay", () => {
        const { win, load } = fakeWindow("loading");
        const run = vi.fn();
        afterPageSettles(run, win);
        vi.advanceTimersByTime(OPEN_SWITCH_SETTLE_MS * 10);
        expect(run).not.toHaveBeenCalled();

        load();
        vi.advanceTimersByTime(OPEN_SWITCH_SETTLE_MS - 1);
        expect(run).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1);
        expect(run).toHaveBeenCalledTimes(1);
    });

    it("runs after the settle delay at once when the page has already loaded", () => {
        const { win } = fakeWindow("complete");
        const run = vi.fn();
        afterPageSettles(run, win);
        vi.advanceTimersByTime(OPEN_SWITCH_SETTLE_MS);
        expect(run).toHaveBeenCalledTimes(1);
    });
});

describe("retryDelayMs", () => {
    it("follows the backoff sequence 10 s, 30 s, 1 min, 2 min, 5 min", () => {
        expect([1, 2, 3, 4, 5].map(retryDelayMs)).toEqual([10_000, 30_000, 60_000, 120_000, 300_000]);
        expect(RETRY_DELAYS_MS).toEqual([10_000, 30_000, 60_000, 120_000, 300_000]);
    });

    it("caps at 5 min however many checks have failed", () => {
        expect(retryDelayMs(6)).toBe(300_000);
        expect(retryDelayMs(100)).toBe(300_000);
    });

    it("starts at 10 s before any failure is counted", () => {
        expect(retryDelayMs(0)).toBe(10_000);
    });
});

describe("nextUpdateCheck", () => {
    const now = 1_000_000;

    it("does nothing while a check, a download or a waiting version is in progress", () => {
        for (const state of ["checking", "downloading", "waiting", "none"] as const) {
            expect(nextUpdateCheck(sw({ state }), { ...NO_LIVE, serverLive: true, liveAt: now }, now)).toEqual({
                kind: "none",
            });
        }
    });

    it("checks again now when a current check started before the server went live (stale check)", () => {
        const ctx = { serverLive: true, liveAt: 900_000, plainReloadBlocked: false };
        expect(nextUpdateCheck(sw({ checkStartedAt: 800_000 }), ctx, now)).toEqual({ kind: "now" });
    });

    it("retries a failed check after the backoff for its failure count", () => {
        const failed = sw({ state: "failed", checkEndedAt: now, fruitless: 2 });
        expect(nextUpdateCheck(failed, NO_LIVE, now)).toEqual({ kind: "at", at: now + 30_000 });
    });

    it("retries a blocked plain reload after the backoff while the server is live", () => {
        const ctx = { serverLive: true, liveAt: 0, plainReloadBlocked: true };
        const current = sw({ checkStartedAt: 10, checkEndedAt: now, fruitless: 1 });
        expect(nextUpdateCheck(current, ctx, now)).toEqual({ kind: "at", at: now + 10_000 });
    });

    it("does nothing for a current, fresh check", () => {
        const ctx = { serverLive: true, liveAt: 0, plainReloadBlocked: false };
        expect(nextUpdateCheck(sw({ checkStartedAt: 10 }), ctx, now)).toEqual({ kind: "none" });
    });

    it("does nothing for a current check when the server is not live, even if the check is old", () => {
        expect(nextUpdateCheck(sw({ checkStartedAt: 10 }), NO_LIVE, now)).toEqual({ kind: "none" });
    });

    it("does nothing for a current check when the server is not live, even if a plain reload was blocked", () => {
        const ctx = { serverLive: false, liveAt: null, plainReloadBlocked: true };
        expect(nextUpdateCheck(sw({ checkEndedAt: now, fruitless: 1 }), ctx, now)).toEqual({ kind: "none" });
    });
});
