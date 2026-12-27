/**
 * Cache Storage cache the page creates on startup. Its presence tells the service worker that this app build can send
 * SKIP_WAITING; an app installed before this release never does. Read by sw/sw-push.ts. Never delete it.
 */
export const UPDATE_FLOW_MARKER = "update-flow-v2";

export type SwState = "none" | "checking" | "downloading" | "waiting" | "current" | "failed";

export interface SwUpdate {
    state: SwState;
    checkStartedAt: number | null;
    checkEndedAt: number | null;
    /** Consecutive checks that ended `current` or `failed`; reset when a download starts. Drives the retry backoff. */
    fruitless: number;
}

export function initialSwUpdate(supported: boolean): SwUpdate {
    return { state: supported ? "checking" : "none", checkStartedAt: null, checkEndedAt: null, fruitless: 0 };
}

/** The parts of a service worker registration the update rules read. */
export interface SwRegistrationLike {
    readonly installing: unknown;
    readonly waiting: unknown;
    readonly active?: unknown;
}

export type SwEvent =
    | "check-start"
    | "check-resolved"
    | "check-rejected"
    | "installing"
    | "installed"
    | "redundant"
    | "register-failed";

/** Events that end an update check, and so count toward `fruitless`. */
const CHECK_ENDING_EVENTS: ReadonlySet<SwEvent> = new Set([
    "check-resolved",
    "check-rejected",
    "redundant",
    "register-failed",
]);

/**
 * Derives the state from the registration as it is now, plus the event that just happened. An install is a download
 * only when there is a worker to update from (active at load, or active now). A first install is not: the page already
 * runs that build, so it reads as current.
 */
export function deriveSwState(
    reg: SwRegistrationLike | null,
    event: SwEvent,
    hasController: boolean,
    hadActiveAtLoad: boolean,
): SwState {
    if (reg?.waiting) return "waiting";
    const updating = hadActiveAtLoad || Boolean(reg?.active);
    if (reg?.installing && updating) return "downloading";
    switch (event) {
        case "check-start":
            return "checking";
        case "check-resolved":
            return "current";
        case "check-rejected":
        case "redundant":
            return "failed";
        case "register-failed":
            return hasController ? "failed" : "none";
        case "installing":
            return updating ? "downloading" : "current";
        case "installed":
            return "current";
    }
}

/** Applies one event to the update state, keeping the check timestamps and the fruitless count. */
export function applySwEvent(
    prev: SwUpdate,
    reg: SwRegistrationLike | null,
    event: SwEvent,
    hasController: boolean,
    now: number,
    hadActiveAtLoad: boolean,
): SwUpdate {
    const state = deriveSwState(reg, event, hasController, hadActiveAtLoad);
    const next: SwUpdate = { ...prev, state };
    if (event === "check-start") next.checkStartedAt = now;
    if (CHECK_ENDING_EVENTS.has(event) && (state === "current" || state === "failed")) {
        next.checkEndedAt = now;
        next.fruitless = prev.fruitless + 1;
    }
    if (state === "downloading" || state === "waiting") next.fruitless = 0;
    return next;
}

/**
 * Whether a controller change reloads this page. `isSwap` is true when a worker was active at load or the page has
 * already seen a controller change: a swap under this page. The first install's claim is not a swap, so the page stays
 * put (AC7). A page reloads at most once. A hard reload has no controller but does have an active worker, so it reloads.
 */
export function shouldReloadOnControllerChange(isSwap: boolean, alreadyReloading: boolean): boolean {
    return isSwap && !alreadyReloading;
}

/**
 * Whether a waiting worker is switched to at once. A version waiting when the app opens is always switched to (A3).
 * One that finishes downloading later is switched to only while the user has not touched the page (A4).
 */
export function autoSwitchDecision(waitingAtOpen: boolean, interacted: boolean): "switch" | "toast" {
    return waitingAtOpen || !interacted ? "switch" : "toast";
}

/**
 * How long after the page loads an at-open switch waits. Chromium never activates a worker when SKIP_WAITING arrives
 * while the page is still starting up (its first API calls are in flight); it leaves the worker waiting, and later
 * messages do not free it. A second or so after load is clear of that window.
 */
export const OPEN_SWITCH_SETTLE_MS = 2_000;

/**
 * The state the page shows. A waiting worker that is about to be switched to reads as downloading, so the page does not
 * offer a Reload (or the ready toast) for a moment before it switches on its own.
 */
export function displayedSwUpdate(sw: SwUpdate, switchPending: boolean): SwUpdate {
    return switchPending && sw.state === "waiting" ? { ...sw, state: "downloading" } : sw;
}

/** The parts of the page's window that afterPageSettles reads. */
export interface PageWindowLike {
    readonly document: { readonly readyState: string };
    addEventListener(type: "load", listener: () => void, options: { once: true }): void;
}

/** Runs `run` once the page has loaded and settled for OPEN_SWITCH_SETTLE_MS. */
export function afterPageSettles(run: () => void, win: PageWindowLike): void {
    const settle = () => setTimeout(run, OPEN_SWITCH_SETTLE_MS);
    if (win.document.readyState === "complete") settle();
    else win.addEventListener("load", settle, { once: true });
}

export const RETRY_DELAYS_MS = [10_000, 30_000, 60_000, 120_000, 300_000] as const;

/** Backoff after `fruitless` consecutive unsuccessful checks, capped at the last delay. */
export function retryDelayMs(fruitless: number): number {
    const index = Math.min(Math.max(fruitless, 1), RETRY_DELAYS_MS.length) - 1;
    return RETRY_DELAYS_MS[index] ?? RETRY_DELAYS_MS[RETRY_DELAYS_MS.length - 1]!;
}

/** What the upgrade flow knows about the server, fed in by the next slice's upgrade tracking. */
export interface UpdateCheckContext {
    /** The target version is live on the server. */
    serverLive: boolean;
    /** When the server became live, from the upgrade's shared record. */
    liveAt: number | null;
    /** A plain reload from a live upgrade landed on the same build, so it cannot finish the upgrade. */
    plainReloadBlocked: boolean;
}

export type UpdateCheckPlan = { kind: "none" } | { kind: "now" } | { kind: "at"; at: number };

/**
 * When the page should look for a new worker again. Never a foreground or resume check: only a failed download, a
 * check older than the server going live, or a blocked plain reload retries.
 */
export function nextUpdateCheck(sw: SwUpdate, ctx: UpdateCheckContext, now: number): UpdateCheckPlan {
    if (sw.state === "checking" || sw.state === "downloading" || sw.state === "waiting" || sw.state === "none") {
        return { kind: "none" };
    }
    if (sw.state === "current" && ctx.serverLive && (sw.checkStartedAt ?? 0) < (ctx.liveAt ?? 0)) {
        return { kind: "now" };
    }
    const retryAt = (sw.checkEndedAt ?? now) + retryDelayMs(sw.fruitless);
    if (sw.state === "failed") return { kind: "at", at: retryAt };
    if (sw.state === "current" && ctx.serverLive && ctx.plainReloadBlocked) return { kind: "at", at: retryAt };
    return { kind: "none" };
}
