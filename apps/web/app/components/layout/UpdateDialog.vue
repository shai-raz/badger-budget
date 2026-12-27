<script setup lang="ts">
import { useToast } from "primevue/usetoast";
import { updateStatusLabel } from "../../utils/about";
import { RESTORE_GUIDE_URL, UPGRADE_GUIDE_URL } from "../../utils/updateNotice";
import { updateDialogMode } from "../../utils/upgradeTracking";

interface HttpError {
    response?: { data?: { message?: string } };
}

// Mounted once in layouts/app.vue. Opened from the nav's "Update available" item, which is shown only while
// useUpdateNotice reports a release this browser has not dismissed.
const toast = useToast();
const { open, closeDialog, confirming, confirmOnly } = useUpdateDialog();
const { info, dismiss } = useUpdateNotice();
const checkMutation = useCheckForUpdates();
const { phase, targetVersion, actionState, startUpgrade, triggerPending } = useUpgrade();

// Set by "Upgrade now" (shared through useUpdateDialog); the confirm step replaces the body until the user
// confirms or cancels.
watch(open, (isOpen) => {
    if (!isOpen) {
        confirming.value = false;
        confirmOnly.value = false;
    }
});

const mode = computed(() => updateDialogMode(info.value, phase.value, confirming.value));

// After a manual check that finds nothing newer, the body shows the status line instead of the update text.
const upToDate = computed(() => checkMutation.isSuccess.value && !!info.value && !info.value.updateAvailable);
const upToDateLabel = computed(() => (info.value ? updateStatusLabel(info.value) : null));

const header = computed(() => {
    if (mode.value === "upgrading") return "Upgrading…";
    if (mode.value === "normal" && upToDate.value) return "No update available";
    return "Update available";
});

const upgradingCopy = computed(() => {
    const subject = targetVersion.value ? `Upgrading to v${targetVersion.value}.` : "Upgrading.";
    return `${subject} Keep working; you'll get a notice when it's ready.`;
});

const downloadingCopy = computed(() => {
    const subject = targetVersion.value ? `Downloading v${targetVersion.value}.` : "Downloading the new version.";
    return `${subject} Keep working; Reload appears here when it's ready.`;
});

const dismissAndClose = () => {
    dismiss();
    closeDialog();
};

const handleCheck = async () => {
    try {
        await checkMutation.mutateAsync();
    } catch (err: unknown) {
        toast.add({
            severity: "error",
            summary: "Error",
            detail: (err as HttpError).response?.data?.message || "Could not check for updates",
            life: 5000,
        });
    }
};

const startConfirm = () => {
    confirmOnly.value = false;
    confirming.value = true;
};

// A confirm opened from About has no body to return to, so Cancel closes the dialog.
const cancelConfirm = () => {
    if (confirmOnly.value) closeDialog();
    else confirming.value = false;
};

const handleUpgrade = async () => {
    const result = await startUpgrade();
    confirming.value = false;
    // "failed" has already shown its error toast; the other results are tracked, so the dialog gives way to the progress.
    if (result !== "failed") closeDialog();
};
</script>

<template>
    <Dialog
        v-model:visible="open"
        class="dialog-compact max-w-[95vw]"
        modal
        :draggable="false"
        :header="header"
        :style="{ width: '28rem' }"
    >
        <div
            v-if="mode === 'upgrading'"
            class="flex flex-col gap-3"
        >
            <p role="status">{{ upgradingCopy }}</p>
        </div>
        <div
            v-else-if="mode === 'confirm' && info"
            class="flex flex-col gap-3"
        >
            <p>Upgrade to v{{ info.latest }} now? The app restarts and may be unavailable for a minute.</p>
            <p class="text-sm text-muted-color">
                Daily backups run through the backup service.
                <a
                    :href="RESTORE_GUIDE_URL"
                    target="_blank"
                    rel="noopener"
                    class="text-primary hover:underline"
                    >How to restore a backup</a
                >
            </p>
        </div>
        <div
            v-else-if="info"
            class="flex flex-col gap-3"
        >
            <p
                v-if="upToDate"
                role="status"
            >
                {{ upToDateLabel }}
            </p>
            <p v-else>You're running version {{ info.version }}. Version {{ info.latest }} is available.</p>
            <p
                v-if="phase === 'downloading'"
                role="status"
                class="text-sm text-muted-color"
            >
                {{ downloadingCopy }}
            </p>
            <p
                v-if="phase === 'stalled'"
                class="text-sm text-amber-600 dark:text-amber-500"
            >
                The last upgrade didn't finish. Check your host's deployment logs.
            </p>
            <div
                v-if="!upToDate"
                class="flex flex-col gap-1 text-sm"
            >
                <a
                    v-if="info.releaseUrl"
                    :href="info.releaseUrl"
                    target="_blank"
                    rel="noopener"
                    class="text-primary hover:underline"
                    >Release notes</a
                >
                <a
                    :href="UPGRADE_GUIDE_URL"
                    target="_blank"
                    rel="noopener"
                    class="text-primary hover:underline"
                    >How to upgrade</a
                >
            </div>
        </div>

        <template #footer>
            <div
                v-if="mode === 'confirm'"
                class="flex w-full flex-wrap items-center justify-end gap-2"
            >
                <Button
                    label="Cancel"
                    severity="secondary"
                    text
                    @click="cancelConfirm"
                />
                <Button
                    v-if="actionState !== 'hidden'"
                    label="Upgrade now"
                    icon="pi pi-arrow-circle-up"
                    :loading="triggerPending"
                    @click="handleUpgrade"
                />
            </div>
            <div
                v-else
                class="flex w-full flex-wrap items-center justify-between gap-2"
            >
                <Button
                    v-if="mode === 'normal' && !upToDate"
                    label="Dismiss for this version"
                    severity="secondary"
                    text
                    @click="dismissAndClose"
                />
                <div class="ml-auto flex flex-wrap items-center justify-end gap-2">
                    <Button
                        label="Check again"
                        icon="pi pi-refresh"
                        severity="secondary"
                        :loading="checkMutation.isPending.value"
                        @click="handleCheck"
                    />
                    <Button
                        v-if="actionState !== 'hidden'"
                        :label="actionState === 'disabled' ? 'Upgrading…' : 'Upgrade now'"
                        icon="pi pi-arrow-circle-up"
                        :disabled="actionState === 'disabled'"
                        @click="startConfirm"
                    />
                </div>
            </div>
        </template>
    </Dialog>
</template>
