<script setup lang="ts">
import { useVirtualKeyboard } from "~/composables/useVirtualKeyboard";
import {
    KEYBOARD_LIFT_FALLBACK_MS,
    isTextEntry,
    isTouchPointer,
    keyboardAwareSheetStyle,
} from "~/utils/virtualKeyboard";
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
     * Sizes the sheet around the virtual keyboard. Rests at 60% of the viewport. While a text input inside has focus,
     * it fills the visible area above the keyboard: from focus on touch devices, else once the keyboard is open.
     */
    keyboardAware?: boolean;
    /**
     * Renders the body without padding and without scrolling, so a child with its own scroller (a search list) fills
     * the sheet, keeps its header pinned and owns its gutters.
     */
    flush?: boolean;
}

const props = withDefaults(defineProps<Props>(), { hideTitle: false, keyboardAware: false, flush: false });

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
// Focus on a touch device grows the sheet at once. Android Chrome reports the keyboard only after its slide
// animation, so waiting for `isOpen` grows the sheet after the keyboard is already up.
const touchFocus = ref(false);
// Set once the keyboard is measured open during this focus. From then on the sheet follows the measured keyboard.
const sawKeyboard = ref(false);
// Set when a remembered lift wasn't confirmed by a keyboard within the fallback. Cleared on the next focus.
const liftExpired = ref(false);
let liftTimer: ReturnType<typeof setTimeout> | undefined;

const earlyGrow = computed(() => touchFocus.value && !sawKeyboard.value);
const sheetGrow = computed(() => textFocused.value && (keyboard.isOpen.value || earlyGrow.value));
const sheetLift = computed(() => {
    if (keyboard.isOpen.value) return keyboard.overlap.value;
    if (!earlyGrow.value || liftExpired.value) return 0;
    return keyboard.rememberedLift() ?? 0;
});

// Height and lift animate only for the grow or shrink itself, which focus or the keyboard closing starts. Keyboard
// measurements that land while the sheet holds its size apply on the frame they arrive, so a visual-viewport pan is
// countered at once instead of sliding back over the transition.
const SHEET_ANIMATION_MS = 150;
const animate = ref(false);
let animateTimer: ReturnType<typeof setTimeout> | undefined;
watch(sheetGrow, () => {
    animate.value = true;
    clearTimeout(animateTimer);
    // The timer starts before the style recalc that starts the CSS transition, so it gets a few frames of slack;
    // ending at exactly SHEET_ANIMATION_MS would cut the transition's last pixels.
    animateTimer = setTimeout(() => {
        animate.value = false;
    }, SHEET_ANIMATION_MS + 50);
});

function setTextFocused(focused: boolean) {
    if (focused === textFocused.value) return;
    textFocused.value = focused;
    clearTimeout(liftTimer);
    // An already-open keyboard won't fire the `isOpen` watcher again, so count it as seen here.
    sawKeyboard.value = focused && keyboard.isOpen.value;
    liftExpired.value = false;
    touchFocus.value = focused && isTouchPointer();
    if (!touchFocus.value || keyboard.isOpen.value || keyboard.rememberedLift() === null) return;
    liftTimer = setTimeout(() => {
        liftExpired.value = true;
    }, KEYBOARD_LIFT_FALLBACK_MS);
}

// Only the measured keyboard counts here; the early grow never touches `isOpen`, so blur-on-hide ignores it.
watch(
    () => keyboard.isOpen.value,
    (open) => {
        if (!open || !textFocused.value) return;
        sawKeyboard.value = true;
        clearTimeout(liftTimer);
    },
);

function onFocusIn(e: FocusEvent) {
    setTextFocused(isTextEntry(e.target));
}

function onFocusOut(e: FocusEvent) {
    setTextFocused(
        isTextEntry(e.relatedTarget) && wrapperEl.value !== null && wrapperEl.value.contains(e.relatedTarget as Node),
    );
}

watch(visible, (open) => {
    if (!open) setTextFocused(false);
});

onBeforeUnmount(() => {
    clearTimeout(liftTimer);
    clearTimeout(animateTimer);
});

const rootClass = computed(() => {
    if (!props.keyboardAware) return "rounded-t-[20px]";
    return animate.value
        ? "rounded-t-[20px] transition-[height,margin-bottom] duration-150 ease-out"
        : "rounded-t-[20px] transition-none";
});

const pt = computed(() => ({
    root: {
        class: rootClass.value,
        "data-bottom-sheet": "",
        "aria-label": props.title,
        style: props.keyboardAware
            ? keyboardAwareSheetStyle({
                  grow: sheetGrow.value,
                  lift: sheetLift.value,
                  // Before the keyboard is measured, the remembered lift is where its top will sit, so the
                  // visible area above it is what the sheet fills.
                  visibleHeight: keyboard.isOpen.value
                      ? keyboard.visibleHeight.value
                      : keyboard.visibleHeight.value - sheetLift.value,
              })
            : { height: "auto", maxHeight: "80vh" },
    },
    header: { class: "hidden" },
    content: { class: "flex flex-col overflow-hidden p-0" },
}));

const bodyClass = computed(() =>
    props.flush ? "flex min-h-0 flex-1 flex-col overflow-hidden" : "min-h-0 flex-1 overflow-y-auto px-4",
);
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

            <!-- The only scrolling region, unless `flush` hands scrolling to the body's child. -->
            <div :class="bodyClass">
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
