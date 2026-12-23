<script setup lang="ts">
import { useToast } from "primevue/usetoast";

import type { IScraperConnectionResponse, IScraperJob } from "@badger/types";
import { useSyncRunDialog } from "~/composables/bankSync/useSyncRunDialog";
import { useBankSyncFlow } from "~/composables/bankSync/useBankSyncFlow";
import { useSyncJobQuery, useScraperConnectionsQuery } from "~/composables/bankSync/useBankSync";
import { useConnectionEditor } from "~/composables/bankSync/useConnectionEditor";
import { providerName } from "~/utils/bankConnections";
import { syncErrorCopy } from "~/utils/syncErrors";
import type { SyncErrorAction } from "~/utils/syncErrors";
import {
    formatDuration,
    initialExpanded,
    jobHasImportedList,
    jobIsExpandable,
    jobNewCount,
    newCountLabel,
    runPredatesImportLinks,
    runResult,
    runScope,
    runSyncedCount,
} from "~/utils/syncRuns";

// Mounted once in layouts/app.vue. Shows one run's per-connection results; failed rows expand to explain the error.
const { state, visible, visibleJobId, openIds, close, setOpenIds } = useSyncRunDialog();
const toast = useToast();
const { busy, requestSync } = useBankSyncFlow();
const { openEdit } = useConnectionEditor();

const { data: run, isError } = useSyncJobQuery(computed(() => state.value.jobId));
const { data: connections } = useScraperConnectionsQuery();

const MIDDOT = " \u00b7 ";

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

const dateTimeFormat = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short" });
const title = computed(() => (run.value ? `Sync on ${dateTimeFormat.format(new Date(run.value.startedAt))}` : "Sync"));

const summary = computed(() => {
    const current = run.value;
    if (!current) return null;

    const { synced, total } = runSyncedCount(current);
    const parts = [
        runScope(current),
        `${synced} of ${total} synced`,
        plural(current.transactionsSynced, "new transaction"),
    ];
    const duration = formatDuration(current.startedAt, current.finishedAt);
    if (duration) parts.push(duration);

    return { tag: runResult(current.status), text: parts.join(MIDDOT) };
});

// A refresh or back with `?sync=` reopens the dialog on that job. Technical details are not in the URL, so they close.
const technicalOpen = ref(new Set<string>());
watch(
    visibleJobId,
    (id) => {
        if (id) state.value.jobId = id;
        technicalOpen.value = new Set();
    },
    { immediate: true },
);

// Expanded failed rows are in the URL (`open`). A connection to expand from an entry point is written there once its
// run has loaded, since only then are its scraper job ids known.
watch([() => run.value?.id, () => state.value.expandConnectionId], () => {
    const expandConnectionId = state.value.expandConnectionId;
    if (!run.value || run.value.id !== visibleJobId.value || !expandConnectionId) return;

    const toExpand = initialExpanded(run.value, expandConnectionId);
    if (toExpand.size > 0) setOpenIds([...openIds.value, ...toExpand]);
    state.value.expandConnectionId = null;
});

const withToggled = (set: ReadonlySet<string>, id: string): Set<string> => {
    const next = new Set(set);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
};
const toggleExpanded = (id: string) => {
    setOpenIds(withToggled(openIds.value, id));
};
const toggleTechnical = (id: string) => {
    technicalOpen.value = withToggled(technicalOpen.value, id);
};

const connectionFor = (job: IScraperJob): IScraperConnectionResponse | undefined =>
    job.scraperConnectionId ? connections.value?.find((c) => c.id === job.scraperConnectionId) : undefined;

// Update login stays available on a paused connection. Retry is not, since a paused connection never syncs.
const actionFor = (job: IScraperJob): SyncErrorAction | null => {
    const connection = connectionFor(job);
    const action = syncErrorCopy(job.errorCode).action;
    if (!connection || !action) return null;
    if (action === "retry" && !connection.isActive) return null;
    return action;
};

// requestSync does nothing while a sync runs, so Retry is disabled then, as it is on the failure strip.
const actionDisabledFor = (job: IScraperJob): boolean => actionFor(job) === "retry" && busy.value;

// The row's right-hand label for a job that isn't failed: its state while it is still going, else its new count.
const rowRight = (job: IScraperJob): string => {
    if (job.status === "pending") return "Waiting";
    if (job.status === "running") return "Syncing\u2026";
    return newCountLabel(jobNewCount(job));
};

// Actions close the dialog first and run once it has hidden, so two dialogs never stack.
const afterHide = ref<(() => void) | null>(null);
const closeThen = (next: () => void) => {
    afterHide.value = next;
    close();
};
const onAfterHide = () => {
    // Stop polling the run once hidden. Only if still closed: open() can run during the hide animation.
    if (!visible.value) state.value = { jobId: null, expandConnectionId: null };
    const next = afterHide.value;
    afterHide.value = null;
    next?.();
};

const onAction = (job: IScraperJob) => {
    const connection = connectionFor(job);
    const action = actionFor(job);
    if (!connection || !action) return;
    if (action === "update-login") closeThen(() => openEdit(connection, { updateLogin: true }));
    else closeThen(() => requestSync({ connectionId: connection.id }));
};

const copyTechnical = async (text: string) => {
    try {
        await navigator.clipboard.writeText(text);
        toast.add({
            severity: "success",
            summary: "Copied",
            detail: "Technical details copied to clipboard",
            life: 2000,
        });
    } catch {
        toast.add({ severity: "error", summary: "Error", detail: "Could not copy to clipboard", life: 4000 });
    }
};

const onVisibleChange = (value: boolean) => {
    if (!value) close();
};
</script>

<template>
    <Dialog
        :visible="visible"
        modal
        :draggable="false"
        :header="title"
        :style="{ width: '35rem' }"
        :pt="{ header: 'max-md:px-4', content: 'max-md:px-4', footer: 'max-md:px-4' }"
        @update:visible="onVisibleChange"
        @after-hide="onAfterHide"
    >
        <div
            v-if="run"
            class="flex flex-col gap-3"
        >
            <div
                v-if="summary"
                class="flex flex-wrap items-center gap-2 text-sm text-muted-color"
            >
                <SharedStatusTag
                    :value="summary.tag.label"
                    :tone="summary.tag.tone"
                />
                <span>{{ summary.text }}</span>
            </div>

            <ul class="flex flex-col divide-y max-md:-mx-4 divide-surface-200 dark:divide-surface-700">
                <li
                    v-for="job in run.scraperJobs"
                    :key="job.id"
                >
                    <!-- Explicit button and div, not a `:is` string: Vue resolves 'button' to PrimeVue's registered Button. -->
                    <button
                        v-if="jobIsExpandable(job)"
                        type="button"
                        :aria-expanded="openIds.has(job.id) ? 'true' : 'false'"
                        :aria-controls="`sync-run-job-${job.id}`"
                        class="flex w-full items-center gap-[10px] py-3 text-left max-md:min-h-[60px] max-md:px-4 max-md:py-[10px]"
                        @click="toggleExpanded(job.id)"
                    >
                        <i
                            class="pi pi-chevron-right w-4 shrink-0 text-muted-color transition-transform"
                            :class="{ 'rotate-90': openIds.has(job.id) }"
                            aria-hidden="true"
                        />
                        <span class="min-w-0 flex-1">
                            <span class="block truncate text-sm font-semibold">{{ job.displayName }}</span>
                            <span class="block truncate text-xs text-muted-color">{{
                                job.status === "failed"
                                    ? syncErrorCopy(job.errorCode).short
                                    : providerName(job.companyId)
                            }}</span>
                        </span>

                        <span
                            v-if="job.status === 'failed'"
                            class="flex shrink-0 items-center gap-2"
                        >
                            <span
                                v-if="jobNewCount(job) > 0"
                                class="text-[13px] text-muted-color"
                                >{{ newCountLabel(jobNewCount(job)) }}</span
                            >
                            <i
                                class="pi pi-exclamation-circle text-[var(--p-sync-error-color)]"
                                aria-hidden="true"
                            />
                        </span>
                        <span
                            v-else
                            class="shrink-0 text-[13px] text-muted-color"
                            >{{ rowRight(job) }}</span
                        >
                    </button>
                    <div
                        v-else
                        class="flex w-full items-center gap-[10px] py-3 text-left max-md:min-h-[60px] max-md:px-4 max-md:py-[10px]"
                    >
                        <span
                            class="w-4 shrink-0"
                            aria-hidden="true"
                        />
                        <span class="min-w-0 flex-1">
                            <span class="block truncate text-sm font-semibold">{{ job.displayName }}</span>
                            <span class="block truncate text-xs text-muted-color">{{
                                providerName(job.companyId)
                            }}</span>
                        </span>
                        <span class="shrink-0 text-[13px] text-muted-color">{{ rowRight(job) }}</span>
                    </div>

                    <!-- The guide line sits on the non-scrolling outer block, so it stays put while the list scrolls. -->
                    <div
                        v-if="openIds.has(job.id) && jobIsExpandable(job)"
                        :id="`sync-run-job-${job.id}`"
                        class="ml-[7px] flex flex-col pb-[14px] max-md:ml-[23px] max-md:mr-4"
                    >
                        <div
                            v-if="job.status === 'failed'"
                            class="flex flex-col gap-3 border-l-2 border-[color:var(--p-sync-error-border)] pl-[17px]"
                            :class="{ 'pb-[14px]': jobHasImportedList(job) }"
                        >
                            <p class="text-sm">{{ syncErrorCopy(job.errorCode).explain }}</p>

                            <div v-if="actionFor(job)">
                                <BankSyncActionButton
                                    :action="actionFor(job) as SyncErrorAction"
                                    :disabled="actionDisabledFor(job)"
                                    @click="onAction(job)"
                                />
                            </div>

                            <div v-if="job.error">
                                <button
                                    type="button"
                                    class="text-sm text-primary hover:underline"
                                    :aria-expanded="technicalOpen.has(job.id) ? 'true' : 'false'"
                                    @click="toggleTechnical(job.id)"
                                >
                                    Technical details
                                </button>
                                <div
                                    v-if="technicalOpen.has(job.id)"
                                    class="relative mt-2"
                                >
                                    <pre
                                        class="whitespace-pre-wrap break-words rounded bg-surface-100 p-2 pr-10 text-xs dark:bg-surface-800"
                                        >{{ job.error }}</pre
                                    >
                                    <Button
                                        icon="pi pi-copy"
                                        severity="secondary"
                                        text
                                        size="small"
                                        class="absolute right-1 top-1"
                                        aria-label="Copy technical details"
                                        @click="copyTechnical(job.error)"
                                    />
                                </div>
                            </div>
                        </div>

                        <div
                            v-if="jobHasImportedList(job)"
                            class="border-l-2 border-[color:var(--p-form-field-border-color)] pl-[17px]"
                        >
                            <BankSyncImportedList
                                :job-id="run.id"
                                :scraper-job-id="job.id"
                                :sync-started-at="run.startedAt"
                                :expected-count="jobNewCount(job)"
                            />
                        </div>
                    </div>
                </li>
            </ul>

            <p
                v-if="runPredatesImportLinks(run)"
                class="flex items-center gap-2 text-sm text-muted-color"
            >
                <i
                    class="pi pi-info-circle"
                    aria-hidden="true"
                />The list of transactions isn't available for this sync.
            </p>
        </div>
        <Message
            v-else-if="isError"
            severity="error"
            :closable="false"
            >Couldn't load this sync.</Message
        >
        <div
            v-else
            class="flex flex-col gap-3"
        >
            <Skeleton height="1.25rem" />
            <Skeleton height="3rem" />
        </div>

        <template #footer>
            <Button
                label="Close"
                severity="secondary"
                class="ml-auto max-md:w-full"
                @click="close"
            />
        </template>
    </Dialog>
</template>
