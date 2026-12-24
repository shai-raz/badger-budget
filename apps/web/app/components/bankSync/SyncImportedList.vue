<script setup lang="ts">
import { useResizeObserver, useScroll } from "@vueuse/core";
import { resolveComponent } from "vue";
import { transactionSign } from "~/components/transactions/formatters";
import { useSyncImportedTransactionsQuery } from "~/composables/bankSync/useBankSync";
import { formatCurrency } from "~/utils/currency";
import { formatImportedDate, importedAmountClass } from "~/utils/syncImported";

// The transactions one connection's sync imported. Mounted only while its row is expanded, so the query runs on demand.
const props = defineProps<{
    jobId: string;
    scraperJobId: string;
    syncStartedAt: string | Date;
    /** The connection's imported count, used for the skeleton line count. */
    expectedCount: number;
}>();

const LiveLine = resolveComponent("NuxtLink");

const MAX_SKELETON_LINES = 7;
const skeletonLines = computed(() => Math.min(Math.max(props.expectedCount, 1), MAX_SKELETON_LINES));

const { data, isPending, isError } = useSyncImportedTransactionsQuery(
    toRef(props, "jobId"),
    toRef(props, "scraperJobId"),
    ref(true),
);

// The bottom fade shows only while the list overflows and more lines are below the visible ones.
const scrollEl = ref<HTMLElement | null>(null);
const { arrivedState } = useScroll(scrollEl);
const overflowing = ref(false);
const updateOverflow = () => {
    const el = scrollEl.value;
    overflowing.value = !!el && el.scrollHeight > el.clientHeight;
};
useResizeObserver(scrollEl, updateOverflow);
watch(data, () => nextTick(updateOverflow), { flush: "post" });
const showFade = computed(() => overflowing.value && !arrivedState.bottom);
</script>

<template>
    <div
        v-if="isPending"
        class="flex flex-col"
    >
        <div
            v-for="line in skeletonLines"
            :key="line"
            class="flex h-10 items-center max-md:h-[46px]"
        >
            <Skeleton
                width="100%"
                height="1rem"
            />
        </div>
    </div>

    <!-- Only when nothing is cached: a failed background refetch keeps the loaded list on screen. -->
    <p
        v-else-if="isError && !data"
        class="text-sm text-[var(--p-sync-error-color)]"
    >
        Couldn't load these transactions.
    </p>

    <div
        v-else
        class="relative"
    >
        <!-- The cap is seven lines plus their hairlines: 7 × 40px + 6px = 286px on desktop, 7 × 46px + 6px = 328px on mobile.
             A smaller cap makes a seven-line list scroll and show the fade. -->
        <div
            ref="scrollEl"
            class="max-h-[288px] overflow-y-auto overscroll-contain max-md:max-h-[328px]"
        >
            <ul class="divide-y divide-surface-200 dark:divide-surface-700">
                <li
                    v-for="t in data"
                    :key="t.id"
                >
                    <!-- Live lines are links; deleted lines are plain divs, since their transaction no longer exists. -->
                    <component
                        :is="t.deleted ? 'div' : LiveLine"
                        :to="t.deleted ? undefined : `/transactions/${t.id}`"
                        class="flex h-10 items-center gap-4 max-md:h-[46px] max-md:gap-3"
                        :class="
                            t.deleted
                                ? 'text-muted-color'
                                : 'rounded-sm outline-none transition-colors hover:bg-surface-50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary dark:hover:bg-surface-800'
                        "
                    >
                        <span
                            class="min-w-0 flex-1 truncate text-sm"
                            :class="{ 'line-through': t.deleted }"
                        >
                            {{ t.description }}
                        </span>

                        <!-- A PrimeVue Tag can't size down to this without restyling, so this is a plain span
                             with the neutral SharedStatusTag colours. -->
                        <span
                            v-if="t.deleted"
                            class="shrink-0 rounded bg-surface-100 px-1.5 py-px text-[11px] font-semibold leading-4 text-surface-600 dark:bg-surface-800 dark:text-surface-300"
                        >
                            Deleted
                        </span>

                        <span class="shrink-0 text-xs text-muted-color">
                            {{ formatImportedDate(t.transactionDate, syncStartedAt) }}
                        </span>

                        <span
                            class="min-w-[92px] shrink-0 whitespace-nowrap text-right text-sm font-semibold tabular-nums max-md:min-w-[88px]"
                            :class="t.deleted ? 'line-through' : importedAmountClass(t)"
                        >
                            {{ transactionSign(t) }}{{ formatCurrency(t.amount, t.currencyCode) }}
                        </span>
                    </component>
                </li>
            </ul>
        </div>

        <div
            v-if="showFade"
            class="pointer-events-none absolute inset-x-0 bottom-0 h-7 bg-gradient-to-b from-transparent to-surface-0 dark:to-surface-900"
            aria-hidden="true"
        />
    </div>
</template>
