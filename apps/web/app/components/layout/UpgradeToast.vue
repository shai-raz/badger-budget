<script setup lang="ts">
import { useToast } from "primevue/usetoast";
import type { ToastMessageOptions } from "primevue/toast";
import { UPGRADE_TOAST_GROUP, useUpgrade } from "~/composables/useUpgrade";
import { useSystemInfo } from "~/composables/useSystemInfo";
import { useAuthStore } from "~/stores/auth";
import { BELOW_MD } from "~/utils/breakpoints";
import {
    closingStalledToastDismisses,
    stalledToastIsStale,
    upgradePollInterval,
    type DisplayPhase,
} from "~/utils/upgradeTracking";

type UpgradeToastKind = "ready" | "stalled";
interface UpgradeToastData {
    kind: UpgradeToastKind;
    /** The upgrade a stalled toast was raised for, so closing it cannot clear a newer upgrade. */
    startedAt?: number;
}

// AppBottomBar measured about 53px at 320 and 375px; 3.75rem leaves room for a wrapped label on top of the
// 0.5rem gap. Below md the toast sits above the bar; the bar is in flow, so this value is the only thing keeping
// the two apart.
const BOTTOM_BAR_HEIGHT = "3.75rem";

const upgradeToastBreakpoints = {
    [BELOW_MD]: {
        width: "calc(100vw - 2rem)",
        left: "1rem",
        right: "1rem",
        top: "auto",
        bottom: `calc(${BOTTOM_BAR_HEIGHT} + env(safe-area-inset-bottom) + 0.5rem)`,
    },
};

const ICONS: Record<string, string> = {
    success: "pi pi-check",
    info: "pi pi-info-circle",
    warn: "pi pi-exclamation-triangle",
    error: "pi pi-times-circle",
};

const kindOf = (message: ToastMessageOptions) =>
    (message as ToastMessageOptions & { data?: UpgradeToastData }).data?.kind;

// Module scope: the ready toast shows once per page load, even after its close button was used.
let readyToastShown = false;

const toast = useToast();
const authStore = useAuthStore();
const { phase, serverPhase, pending, targetVersion, reloadNow, clear, claimDoneToast } = useUpgrade();
const reloading = ref(false);

// Polls only while the server is still rolling the upgrade out; the query is shared with useUpdateNotice, so no extra
// request is made.
useSystemInfo(() => authStore.isAuthenticated, {
    refetchInterval: computed(() => upgradePollInterval(serverPhase.value)),
});

const onReload = async () => {
    reloading.value = true;
    try {
        await reloadNow();
    } finally {
        reloading.value = false;
    }
};

// Closing the stalled toast dismisses the tracked upgrade it was raised for. Removing a group does not emit close,
// so the done/ready transitions below never trigger this.
const onClose = (event: { message: ToastMessageOptions }) => {
    const data = (event.message as ToastMessageOptions & { data?: UpgradeToastData }).data;
    if (closingStalledToastDismisses(data, pending.value)) clear();
};

const announce = (next: DisplayPhase | null, prev: DisplayPhase | null | undefined) => {
    // A re-trigger in another tab moves a stalled upgrade back to upgrading; this tab's stalled toast is stale.
    if (stalledToastIsStale(prev, next)) toast.removeGroup(UPGRADE_TOAST_GROUP);
    if (next === "ready") {
        if (readyToastShown) return;
        readyToastShown = true;
        toast.removeGroup(UPGRADE_TOAST_GROUP);
        toast.add({
            group: UPGRADE_TOAST_GROUP,
            severity: "success",
            summary: targetVersion.value ? `v${targetVersion.value} is ready` : "The new version is ready",
            detail: "Reload to start using it.",
            data: { kind: "ready" },
        } as ToastMessageOptions & { data: UpgradeToastData });
    } else if (next === "stalled") {
        const from = pending.value?.fromVersion ?? null;
        toast.removeGroup(UPGRADE_TOAST_GROUP);
        toast.add({
            group: UPGRADE_TOAST_GROUP,
            severity: "warn",
            summary: "Upgrade stalled",
            detail: from
                ? `Still on v${from}. Check your host's deployment logs.`
                : "The new version has not started. Check your host's deployment logs.",
            data: { kind: "stalled", startedAt: pending.value?.startedAt },
        } as ToastMessageOptions & { data: UpgradeToastData });
    }
};

// Follows the server, not the display phase: a newer version waiting on a finished upgrade must not hide its completion.
const announceDone = () => {
    const finished = claimDoneToast();
    if (!finished) return;
    toast.removeGroup(UPGRADE_TOAST_GROUP);
    toast.add({
        group: UPGRADE_TOAST_GROUP,
        severity: "success",
        summary: finished.version ? `Upgraded to v${finished.version}` : "Upgrade complete",
        life: 5000,
    });
};

watch(phase, announce);
watch(serverPhase, (next) => {
    if (next === "done") announceDone();
});
// Runs once the <Toast> in this template has mounted and subscribed to the toast bus. An immediate watcher would run
// during setup, where toast.add goes nowhere, and claimDoneToast would already have cleared the entry, so a fresh load
// that is ready or done would lose its announcement. Done goes first, so a ready toast replaces it.
onMounted(() => {
    if (serverPhase.value === "done") announceDone();
    announce(phase.value, null);
});
</script>

<template>
    <Toast
        :group="UPGRADE_TOAST_GROUP"
        :breakpoints="upgradeToastBreakpoints"
        @close="onClose"
    >
        <template #message="{ message }">
            <div class="flex min-w-0 flex-1 items-start gap-2">
                <i
                    :class="ICONS[message.severity as string] ?? 'pi pi-info-circle'"
                    class="p-toast-message-icon"
                    aria-hidden="true"
                />
                <div class="flex min-w-0 flex-1 flex-col items-start gap-2">
                    <span class="p-toast-summary">{{ message.summary }}</span>
                    <span
                        v-if="message.detail"
                        class="p-toast-detail"
                        >{{ message.detail }}</span
                    >
                    <Button
                        v-if="kindOf(message) === 'ready'"
                        label="Reload"
                        severity="success"
                        outlined
                        size="small"
                        :loading="reloading"
                        @click="onReload"
                    />
                </div>
            </div>
        </template>
    </Toast>
</template>
