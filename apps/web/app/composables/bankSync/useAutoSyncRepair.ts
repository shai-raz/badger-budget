import { computed, ref } from "vue";
import type { ApiClient } from "@badger/api-client";
import { loadAutoSyncKey } from "../../utils/push/autoSyncKeyStore";
import { repairAutoSync, type AutoSyncRepairDeps, type RepairOutcome } from "../../utils/push/autoSyncRepair";
import { enablePushSubscription } from "../../utils/push/pushSync";
import { getPushRegistration, syncThisBrowserPush, waitForActiveRegistration } from "../../utils/push/pushDeps";

/** How long the Auto-sync card shows "running" before it may show Paused while a repair continues in the background. */
export const REPAIR_CARD_WAIT_MS = 20_000;

// Module scope: the app-start repair, every useAutoSync instance and the card read and write the same state.
const state = ref<"idle" | "running" | "done">("idle");
/** This browser's push subscription row id, as of the last repair. */
const subscriptionId = ref<string | null>(null);
/** Bumped each time the subscription is recorded outside a repair, so an older repair's result does not overwrite it. */
let recordedGeneration = 0;
/** Bumped each time a repair attaches the grant, so the card can quiet-refresh. */
const fixedCount = ref(0);
const cardWaitElapsed = ref(false);
const runningForCard = computed(() => state.value === "running" && !cardWaitElapsed.value);

let inFlight: Promise<RepairOutcome> | null = null;
let cardTimer: ReturnType<typeof setTimeout> | undefined;

/** Records the subscription this browser just attached (Fix or enable). A repair still in flight then keeps it. */
function recordSubscription(id: string): void {
    subscriptionId.value = id;
    recordedGeneration += 1;
}

async function subscribeAndRegister(apiClient: ApiClient): Promise<string | null> {
    try {
        const registration = await getPushRegistration();
        if (!registration) return null;
        const { publicKey } = await apiClient.getVapidPublicKey();
        return await enablePushSubscription({
            registration,
            publicKey,
            register: (data) => apiClient.registerPushSubscription(data),
            device: { userAgent: navigator.userAgent, maxTouchPoints: navigator.maxTouchPoints },
        });
    } catch {
        return null;
    }
}

function repairDeps(apiClient: ApiClient): AutoSyncRepairDeps {
    return {
        syncPush: () => syncThisBrowserPush(apiClient),
        permission: () => (typeof Notification === "undefined" ? "unsupported" : Notification.permission),
        readKey: () => loadAutoSyncKey(),
        getStatus: async () => (await apiClient.getAutoSync()).autoSync,
        waitForActiveWorker: async (timeoutMs) => (await waitForActiveRegistration(timeoutMs)) !== null,
        subscribeAndRegister: () => subscribeAndRegister(apiClient),
        attach: (key, pushSubscriptionId) => apiClient.attachAutoSync({ key, pushSubscriptionId }),
    };
}

/**
 * Runs the silent repair once at a time: a call while one is in flight returns that run's outcome.
 * Never rejects. Start it after the session is restored, so the signed-in user is known.
 */
export function runRepair(apiClient: ApiClient): Promise<RepairOutcome> {
    if (inFlight) return inFlight;
    state.value = "running";
    cardWaitElapsed.value = false;
    clearTimeout(cardTimer);
    cardTimer = setTimeout(() => {
        cardWaitElapsed.value = true;
    }, REPAIR_CARD_WAIT_MS);

    const generation = recordedGeneration;
    inFlight = repairAutoSync(repairDeps(apiClient))
        .then((result) => {
            clearTimeout(cardTimer);
            state.value = "done";
            // A manual attach or enable during this run recorded a newer subscription; keep it over this run's result.
            if (generation === recordedGeneration) subscriptionId.value = result.subscriptionId;
            if (result.outcome === "attached") fixedCount.value += 1;
            return result.outcome;
        })
        .finally(() => {
            inFlight = null;
        });
    return inFlight;
}

export function useAutoSyncRepair() {
    return { state, subscriptionId, fixedCount, runningForCard, recordSubscription };
}
