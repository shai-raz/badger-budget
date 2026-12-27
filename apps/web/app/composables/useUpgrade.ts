import { computed, ref, watch } from "vue";
import { useMutation } from "@tanstack/vue-query";
import { useToast } from "primevue/usetoast";
import { useApiClient } from "./useApiClient";
import { useUpdateNotice } from "./useUpdateNotice";
import type { ISystemInfo } from "@badger/types";
import { useAuthStore } from "~/stores/auth";
import { getApiErrorMessage } from "~/utils/apiError";
import { controllerChangedWithin, reloadNow as runReloadNow } from "~/utils/reloadNow";
import {
    PENDING_UPGRADE_KEY,
    displayPhase,
    parsePendingUpgrade,
    plainReloadBlocked,
    tabView,
    upgradeActionState,
    type PendingUpgrade,
} from "~/utils/upgradeTracking";
import { activateWaiting, checkForUpdate, setUpdateContext, useSwUpdate } from "./useSwUpdate";

export const UPGRADE_TOAST_GROUP = "upgrade";

export type StartUpgradeResult = "started" | "in-progress" | "failed";

// This tab's own copy of the upgrade it last saw ready. Module scope, so every consumer in the tab (toast, dialog,
// nav items, each page header) reads the same copy. In memory only: it keeps Reload working after another tab
// reached done and cleared the shared entry.
const held = ref<PendingUpgrade | null>(null);

const sameUpgrade = (a: PendingUpgrade | null, b: PendingUpgrade | null): boolean =>
    a === b || (a !== null && b !== null && JSON.stringify(a) === JSON.stringify(b));

/** Shared upgrade state for this browser: the pending upgrade, its phase, and the start/reload actions. */
export const useUpgrade = () => {
    const apiClient = useApiClient();
    const authStore = useAuthStore();
    const toast = useToast();
    const buildId = useRuntimeConfig().app.buildId;
    const { info } = useUpdateNotice();
    // The shared entry: the upgrade this browser started, keyed by user. The server stays the source of truth.
    const stored = useLocalStorage<string | null>(PENDING_UPGRADE_KEY, null);
    const now = useNow({ interval: 15_000 });

    const { state: swState } = useSwUpdate();

    const view = computed(() => {
        const userId = authStore.user?.id ?? null;
        // The copy is module scope, so it outlives a sign-out. Another user in the same tab must not inherit it.
        const ownHeld = held.value?.userId === userId ? held.value : null;
        return tabView(parsePendingUpgrade(stored.value, userId), ownHeld, info.value, buildId, now.value.getTime());
    });
    const pending = computed(() => view.value.entry);
    // The server phase (`live` while this page still runs the old build) and what the user sees: `live` becomes
    // downloading or ready depending on this page's service worker.
    const serverPhase = computed(() => view.value.phase);
    const phase = computed(() =>
        displayPhase(serverPhase.value, swState.value, {
            liveAt: pending.value?.liveAt ?? null,
            plainReloadBlocked: plainReloadBlocked(pending.value, buildId),
        }),
    );
    const actionState = computed(() => upgradeActionState(info.value, serverPhase.value));
    // Without a record of the upgrade, a waiting or downloading worker comes from the running server, so it names
    // info.version. `latest` is the newest release, which may be past what is running: only the upgrade headline uses it.
    const targetVersion = computed(
        () =>
            pending.value?.targetVersion ??
            (phase.value === "upgrading" ? info.value?.latest : info.value?.version) ??
            null,
    );

    // Tells the service-worker scheduler when the upgrade went live or a plain reload was blocked, so it checks at once
    // or retries. Only the changes matter: the view re-derives every tick, and setUpdateContext ignores repeats.
    watch(
        () => ({
            serverLive: serverPhase.value === "live",
            liveAt: pending.value?.liveAt ?? null,
            plainReloadBlocked: plainReloadBlocked(pending.value, buildId),
        }),
        (ctx) => setUpdateContext(ctx),
        { immediate: true },
    );

    // Records what this tab learned: its own copy, and the live stamp on the shared entry. Immediate, so a fresh load
    // runs it at setup. `held` is written only on a real change: the shared entry is re-parsed on every read, so a
    // plain assignment would re-trigger this watcher forever.
    watch(
        view,
        (next) => {
            if (!sameUpgrade(held.value, next.held)) held.value = next.held;
            if (next.stamp) stored.value = JSON.stringify(next.stamp);
        },
        { immediate: true },
    );

    // Writes the shared entry for an upgrade this browser is tracking, whether it started it or the server reported
    // one already running (409).
    const recordStarted = (targetVersion: string | null, current: ISystemInfo | null): PendingUpgrade => {
        const userId = authStore.user?.id;
        if (!userId) throw new Error("Not signed in");
        const started: PendingUpgrade = {
            userId,
            targetVersion,
            fromVersion: current?.version ?? null,
            fromBuildId: buildId,
            startedAt: Date.now(),
        };
        stored.value = JSON.stringify(started);
        return started;
    };

    const triggerMutation = useMutation({
        mutationFn: async (): Promise<PendingUpgrade> => {
            if (!authStore.user?.id) throw new Error("Not signed in");
            const current = info.value;
            const response = await apiClient.triggerUpgrade();
            return recordStarted(response.targetVersion ?? current?.latest ?? null, current);
        },
    });

    const clear = () => {
        stored.value = null;
    };

    // Written before a plain reload from a live upgrade, so the reloaded page does not take the same build as ready.
    // Only the shared entry is stamped: a held copy whose shared entry is gone must not bring it back.
    const markPlainReload = () => {
        const shared = parsePendingUpgrade(stored.value, authStore.user?.id ?? null);
        if (shared) stored.value = JSON.stringify({ ...shared, plainReloadFrom: buildId });
    };

    const controllerChanged = (ms: number) => controllerChangedWithin(navigator.serviceWorker, ms);

    /** The user's Reload action. See utils/reloadNow.ts; the registration is never removed. */
    const reloadNow = () =>
        runReloadNow({
            state: swState.value.state,
            activateWaiting,
            checkForUpdate,
            controllerChanged,
            markPlainReload: serverPhase.value === "live" ? markPlainReload : undefined,
            reload: () => window.location.reload(),
        });

    // The first tab that sees the finished upgrade takes the done toast and clears the shared entry. Other tabs keep
    // their own copy, so they still show Reload until they reload; later loads and new tabs find nothing to announce.
    const claimDoneToast = (): { version: string | null } | null => {
        const done = view.value.done;
        if (!done) return null;
        clear();
        return done;
    };

    const showStarted = (targetVersion: string | null) => {
        toast.add({
            group: UPGRADE_TOAST_GROUP,
            severity: "info",
            summary: targetVersion ? `Upgrading to v${targetVersion}` : "Upgrading",
            detail: "Keep working. The app may be briefly unavailable while it restarts.",
            life: 6000,
        });
    };

    /**
     * Asks the host to start the upgrade and tracks it. "in-progress" means the server already had one running (409):
     * it is tracked the same way. "failed" has already shown its error toast.
     */
    const startUpgrade = async (): Promise<StartUpgradeResult> => {
        try {
            const started = await triggerMutation.mutateAsync();
            // A new attempt replaces any stalled or ready toast left from the last one.
            toast.removeGroup(UPGRADE_TOAST_GROUP);
            showStarted(started.targetVersion);
            return "started";
        } catch (err: unknown) {
            if ((err as { response?: { status?: number } })?.response?.status === 409) {
                const current = info.value;
                const tracked = recordStarted(current?.latest ?? null, current);
                toast.removeGroup(UPGRADE_TOAST_GROUP);
                showStarted(tracked.targetVersion);
                return "in-progress";
            }
            toast.add({
                group: UPGRADE_TOAST_GROUP,
                severity: "error",
                summary: "Upgrade failed",
                detail: getApiErrorMessage(err, "Could not start the upgrade"),
                life: 6000,
            });
            return "failed";
        }
    };

    return {
        info,
        pending,
        phase,
        serverPhase,
        targetVersion,
        actionState,
        startUpgrade,
        triggerPending: triggerMutation.isPending,
        clear,
        claimDoneToast,
        reloadNow,
        showStarted,
    };
};
