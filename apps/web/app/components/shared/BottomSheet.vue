<script setup lang="ts">
import { useVirtualKeyboard } from "~/composables/useVirtualKeyboard";
import { isTextEntry, keyboardAwareSheetStyle } from "~/utils/virtualKeyboard";
/**
 * The bottom-sheet shell: a PrimeVue `Drawer` from the bottom with a drag handle that dismisses it, a visible title
 * row (with an optional `actions` slot at its right), a scrolling body and an optional pinned footer.
 *
 * `title` is always the dialog's accessible name, even when `hideTitle` drops the visible row, for a body that
 * supplies its own heading.
 */
interface Props {
    title: string;
    hideTitle?: boolean;
    /**
     * Sizes the sheet around the virtual keyboard. Rests at 60% of the viewport. While a text input inside has focus
     * and the keyboard is open, it fills the visible area above the keyboard.
     */
    keyboardAware?: boolean;
}

const props = withDefaults(defineProps<Props>(), { hideTitle: false, keyboardAware: false });

const visible = defineModel<boolean>("visible", { default: false });

// Drag-to-dismiss on the handle. The drag target is resolved per drag through the `data-bottom-sheet` marker on the
// Drawer root, because PrimeVue mounts a fresh root on every open.
const handleEl = ref<HTMLElement | null>(null);

useDragToDismiss(handleEl, () => (handleEl.value?.closest("[data-bottom-sheet]") as HTMLElement | null) ?? null, {
    onDismiss: () => {
        visible.value = false;
    },
});

// Keyboard-aware sizing: whether a text field inside the sheet holds focus.
const keyboard = useVirtualKeyboard();
const wrapperEl = ref<HTMLElement | null>(null);
const textFocused = ref(false);

function onFocusIn(e: FocusEvent) {
    textFocused.value = isTextEntry(e.target);
}

function onFocusOut(e: FocusEvent) {
    textFocused.value =
        isTextEntry(e.relatedTarget) && wrapperEl.value !== null && wrapperEl.value.contains(e.relatedTarget as Node);
}

watch(visible, (open) => {
    if (!open) textFocused.value = false;
});

const pt = computed(() => ({
    root: {
        class: props.keyboardAware
            ? "rounded-t-[20px] transition-[height,margin-bottom] duration-150 ease-out"
            : "rounded-t-[20px]",
        "data-bottom-sheet": "",
        "aria-label": props.title,
        style: props.keyboardAware
            ? keyboardAwareSheetStyle({
                  textFocused: textFocused.value,
                  keyboardOpen: keyboard.isOpen.value,
                  overlap: keyboard.overlap.value,
                  visibleHeight: keyboard.visibleHeight.value,
              })
            : { height: "auto", maxHeight: "80vh" },
    },
    header: { class: "hidden" },
    content: { class: "flex flex-col overflow-hidden p-0" },
}));
</script>

<template>
    <Drawer
        v-model:visible="visible"
        position="bottom"
        :show-close-icon="false"
        :block-scroll="true"
        :pt="pt"
    >
        <div
            ref="wrapperEl"
            class="flex min-h-0 flex-1 flex-col"
            @focusin="onFocusIn"
            @focusout="onFocusOut"
        >
            <!-- Handle and title row: fixed at the top. The handle's padded wrapper is the only gesture hit area. -->
            <div class="shrink-0 px-4 pt-1">
                <div
                    ref="handleEl"
                    class="mx-auto mb-3 flex w-full cursor-grab touch-none justify-center py-2 active:cursor-grabbing"
                >
                    <div class="h-[5px] w-10 rounded-full bg-surface-300 dark:bg-surface-600"></div>
                </div>
                <div
                    v-if="!hideTitle"
                    class="mb-4 flex items-center justify-between gap-2"
                >
                    <span class="text-base font-semibold text-surface-900 dark:text-surface-0">{{ title }}</span>
                    <slot name="actions" />
                </div>
            </div>

            <!-- The only scrolling region. -->
            <div class="min-h-0 flex-1 overflow-y-auto px-4">
                <slot />
            </div>

            <div
                v-if="$slots.footer"
                class="shrink-0 px-4 pt-3 pb-[calc(1rem+env(safe-area-inset-bottom))]"
            >
                <slot name="footer" />
            </div>
        </div>
    </Drawer>
</template>
