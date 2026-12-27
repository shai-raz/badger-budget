import { computed, readonly, ref, watch } from "vue";
import {
    afterPageSettles,
    applySwEvent,
    autoSwitchDecision,
    displayedSwUpdate,
    initialSwUpdate,
    nextUpdateCheck,
    shouldReloadOnControllerChange,
    type SwEvent,
    type SwUpdate,
    type UpdateCheckContext,
} from "~/utils/swUpdate";

// Module scope: one service worker per page, so every consumer reads the same copy. The registration itself is made
// by plugins/sw-update.client.ts, the only code that registers the worker or reloads for a new one.
const INTERACTION_EVENTS = ["pointerdown", "touchstart", "wheel", "keydown"] as const;

const isSupported = (): boolean => typeof navigator !== "undefined" && "serviceWorker" in navigator;
const hasController = (): boolean => isSupported() && navigator.serviceWorker.controller !== null;

const sw = ref<SwUpdate>(initialSwUpdate(isSupported()));
/** A waiting worker is due to be switched to once the page settles; see switchWhenSettled. */
const switchPending = ref(false);
const shown = computed(() => displayedSwUpdate(sw.value, switchPending.value));
const liveContext = ref<UpdateCheckContext>({ serverLive: false, liveAt: null, plainReloadBlocked: false });

let registration: ServiceWorkerRegistration | null = null;
let hadControllerAtLoad = false;
let reloading = false;
let interacted = false;
let trackingInteraction = false;
let schedulerStarted = false;

/** Records one event from the registration and derives the new state. */
export function recordSwEvent(event: SwEvent): void {
    sw.value = applySwEvent(sw.value, registration, event, hasController(), Date.now());
}

/** Looks for a new worker now. Sets 'checking' first; a page with no registration has nothing to check. */
export async function checkForUpdate(): Promise<void> {
    const reg = registration;
    if (!reg) return;
    recordSwEvent("check-start");
    try {
        await reg.update();
        recordSwEvent("check-resolved");
    } catch {
        recordSwEvent("check-rejected");
    }
}

/** Asks the waiting worker to take over. Returns false when no worker is waiting. */
export function activateWaiting(): boolean {
    const waiting = registration?.waiting;
    if (!waiting) return false;
    waiting.postMessage({ type: "SKIP_WAITING" });
    return true;
}

export function attachRegistration(reg: ServiceWorkerRegistration, controllerAtLoad: boolean): void {
    registration = reg;
    hadControllerAtLoad = controllerAtLoad;
}

/** Reloads on a controller change, at most once, and only when this page had a controller at load (AC7). */
export function handleControllerChange(reload: () => void): void {
    if (!shouldReloadOnControllerChange(hadControllerAtLoad, reloading)) return;
    reloading = true;
    reload();
}

/**
 * Switches to the waiting worker once the page has settled (afterPageSettles), and only if the rule still allows it
 * then. Not sent inline: a SKIP_WAITING that arrives while the page is starting is never acted on by Chromium.
 */
function switchWhenSettled(waitingAtOpen: boolean): void {
    switchPending.value = true;
    afterPageSettles(() => {
        switchPending.value = false;
        if (autoSwitchDecision(waitingAtOpen, interacted) === "switch") activateWaiting();
    }, window);
}

/** A version waiting when the app opened is switched to (A3). */
export function switchToWaitingAtOpen(): void {
    switchWhenSettled(true);
}

/** A version that finished downloading after opening is switched to only while the page is untouched (A4). */
export function handleDownloaded(): void {
    recordSwEvent("installed");
    if (autoSwitchDecision(false, interacted) === "switch") switchWhenSettled(false);
}

/** Watches the worker being installed, so a finished or failed download updates the state. */
export function watchInstalling(worker: ServiceWorker | null): void {
    if (!worker) return;
    recordSwEvent("installing");
    worker.addEventListener("statechange", () => {
        if (worker.state === "installed") handleDownloaded();
        else if (worker.state === "redundant") recordSwEvent("redundant");
    });
}

/** Marks the page as used after the first pointer, touch, wheel or key input. Idempotent. */
export function trackInteraction(): void {
    if (trackingInteraction || typeof window === "undefined") return;
    trackingInteraction = true;
    const onInput = () => {
        interacted = true;
        for (const type of INTERACTION_EVENTS) window.removeEventListener(type, onInput);
    };
    for (const type of INTERACTION_EVENTS) window.addEventListener(type, onInput, { passive: true });
}

/** Tells the scheduler what the upgrade flow knows about the server. Unchanged context is not re-published. */
export function setUpdateContext(ctx: UpdateCheckContext): void {
    const current = liveContext.value;
    if (
        current.serverLive === ctx.serverLive &&
        current.liveAt === ctx.liveAt &&
        current.plainReloadBlocked === ctx.plainReloadBlocked
    )
        return;
    liveContext.value = ctx;
}

/**
 * Runs the one retry timer. Re-evaluated on every state or context change: a failed download or a blocked plain reload
 * retries with backoff, a stale check runs at once. Never a foreground or resume check.
 */
export function startUpdateScheduler(): void {
    if (schedulerStarted) return;
    schedulerStarted = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    watch(
        [sw, liveContext],
        ([current, ctx]) => {
            clearTimeout(timer);
            const plan = nextUpdateCheck(current, ctx, Date.now());
            if (plan.kind === "now") void checkForUpdate();
            else if (plan.kind === "at")
                timer = setTimeout(() => void checkForUpdate(), Math.max(plan.at - Date.now(), 0));
        },
        { immediate: true },
    );
}

export const useSwUpdate = () => ({
    state: readonly(shown),
    setUpdateContext,
    checkForUpdate,
    activateWaiting,
});
