<script setup lang="ts">
/**
 * The host for a transaction row's quick category picker: a popover at md+, a bottom sheet below. The rows open it
 * through `open(event, tx)`; a pick closes the picker first, then the change runs through useCategoryQuickChange.
 */
import type { ITransactionResponse } from "@badger/types";
import { useCategoryQuickChange } from "../../composables/transactions/useCategoryQuickChange";

const quick = useCategoryQuickChange();
const isDesktop = useIsDesktop();

interface PopoverHandle {
    show: (event: Event, target?: HTMLElement | null) => void;
    hide: () => void;
}

const current = ref<ITransactionResponse | null>(null);
// Captured synchronously in open(): the event's currentTarget is gone once the tick has passed.
let anchorEl: HTMLElement | null = null;

const popover = ref<PopoverHandle | null>(null);
const popoverOpen = ref(false);
const sheetOpen = ref(false);
const panelEl = ref<HTMLElement | null>(null);
// Vue clears a template ref as the content starts to leave, before onHide runs, so keep the panel the popover showed.
let shownPanel: HTMLElement | null = null;

const activeTransactionId = computed(() => (popoverOpen.value || sheetOpen.value ? (current.value?.id ?? null) : null));

// PrimeVue takes its outside-click target from the event's currentTarget, which the browser clears once the event
// has dispatched. A deferred show therefore passes the anchor through this stand-in, or the click that opened it
// reads as outside and closes it straight away.
const anchorEvent = (anchor: HTMLElement) => ({ currentTarget: anchor }) as unknown as Event;

function open(event: Event, tx: ITransactionResponse) {
    if (isDesktop.value) {
        if (popoverOpen.value) {
            const sameRow = current.value?.id === tx.id;
            popover.value?.hide();
            if (sameRow) return;
            // Re-anchor on the next tick, once the popover has finished hiding for the previous row.
            current.value = tx;
            anchorEl = event.currentTarget as HTMLElement;
            const anchor = anchorEl;
            nextTick(() => popover.value?.show(anchorEvent(anchor), anchor));
            return;
        }
        current.value = tx;
        anchorEl = event.currentTarget as HTMLElement;
        popover.value?.show(event, anchorEl);
        return;
    }
    current.value = tx;
    anchorEl = event.currentTarget as HTMLElement;
    sheetOpen.value = true;
}

function onShow() {
    popoverOpen.value = true;
    shownPanel = panelEl.value;
}

// A close from outside the popover (a click on its padding, or Escape) can leave focus on <body>, where the next
// Escape reaches no handler. Hand focus back to the avatar that opened it.
function onHide() {
    popoverOpen.value = false;
    const active = document.activeElement;
    if (!active || active === document.body || shownPanel?.contains(active)) anchorEl?.focus();
}

// The sheet has no focus return of its own, so hand focus back to the avatar once it closes, however it closed.
watch(sheetOpen, (isOpen, wasOpen) => {
    if (wasOpen && !isOpen) nextTick(() => anchorEl?.focus());
});

// Close first, then run the change with the row captured before the close.
function closePicker() {
    if (isDesktop.value) popover.value?.hide();
    else sheetOpen.value = false;
}

function onPick(id: string | null) {
    const tx = current.value;
    closePicker();
    if (tx) void quick.pick(tx, id);
}

function onCreate(name: string) {
    const tx = current.value;
    closePicker();
    if (tx) void quick.create(tx, name);
}

defineExpose({ open, activeTransactionId });
</script>

<template>
    <Popover
        v-if="isDesktop"
        ref="popover"
        :pt="{ root: { class: 'w-80' }, content: { class: 'p-3' } }"
        @show="onShow"
        @hide="onHide"
    >
        <div
            ref="panelEl"
            class="flex flex-col"
        >
            <CategoriesCategoryPicker
                v-if="current"
                :selected-id="current.categoryId ?? null"
                :keep-id="current.categoryId ?? undefined"
                creatable
                :clearable="!!current.categoryId"
                autofocus
                variant="popover"
                @select="onPick"
                @clear="onPick(null)"
                @create="onCreate"
                @close="popover?.hide()"
            />
        </div>
    </Popover>

    <SharedBottomSheet
        v-else
        v-model:visible="sheetOpen"
        title="Category"
        hide-title
        keyboard-aware
        flush
    >
        <CategoriesCategoryPicker
            v-if="current"
            :selected-id="current.categoryId ?? null"
            :keep-id="current.categoryId ?? undefined"
            creatable
            :clearable="!!current.categoryId"
            variant="sheet"
            @select="onPick"
            @clear="onPick(null)"
            @create="onCreate"
            @close="sheetOpen = false"
        />
    </SharedBottomSheet>
</template>
