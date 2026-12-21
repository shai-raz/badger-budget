import { createSharedComposable, useEventListener } from "@vueuse/core";
import { computed, readonly, ref } from "vue";
import {
    isTextEntry,
    layoutShrink,
    visualViewportKeyboardHeight,
    visualViewportOverlap,
} from "~/utils/virtualKeyboard";

type Orientation = "portrait" | "landscape";

/**
 * Last measured lift per orientation, kept for the page session. Module state so it outlives the shared
 * composable's listeners; in memory only, never persisted.
 */
const rememberedLifts: Partial<Record<Orientation, number>> = {};

const orientationOf = (width: number, height: number): Orientation => (width > height ? "landscape" : "portrait");

/** Clears the remembered lifts. For tests. */
export function forgetKeyboardLifts(): void {
    rememberedLifts.portrait = undefined;
    rememberedLifts.landscape = undefined;
}

/**
 * Tracks the on-screen keyboard from two sources, because browsers disagree:
 *
 * - **Overlay** (iOS, and Android when it overlays): the keyboard covers part of
 *   the page, and `visualViewport` reports the uncovered height. Detected from the
 *   zoom-corrected gap; `overlap` is the bottom-anchored lift.
 * - **Resizes-content** (Android Chrome with `resizes-content`): the layout
 *   viewport itself shrinks, so `visualViewport` tracks it and reports no overlap.
 *   The shrink is measured against a baseline taken while no text field had focus.
 *
 * Gaps under {@link KEYBOARD_THRESHOLD_PX} are ignored, so browser chrome
 * (URL bar, toolbars) doesn't read as a keyboard.
 *
 * `height` is the larger of the two sources; `isOpen` is `height > 0`. `rememberedLift()` is the lift
 * last measured open in the current orientation, or null before any measurement.
 */
export function createVirtualKeyboard() {
    const overlap = ref(0);
    const visibleHeight = ref(0);
    const overlayPx = ref(0);
    const layoutShrinkPx = ref(0);
    const height = computed(() => Math.max(overlayPx.value, layoutShrinkPx.value));
    const isOpen = computed(() => height.value > 0);

    const hasWindow = typeof window !== "undefined";
    let baseline = hasWindow ? window.innerHeight : 0;
    let lastWidth = hasWindow ? window.innerWidth : 0;

    function update() {
        if (typeof window === "undefined") return;
        const { innerHeight, innerWidth, visualViewport: vv } = window;

        const overlay = visualViewportKeyboardHeight(innerHeight, vv);
        const ovl = visualViewportOverlap(innerHeight, vv);
        const focusedTextEntry = isTextEntry(document.activeElement);
        const rotated = innerWidth !== lastWidth;
        lastWidth = innerWidth;
        // Re-baseline only while no text field is focused, so an open keyboard
        // doesn't become the new "no keyboard" height. Rotation invalidates it.
        // A taller viewport is never a keyboard, so it always becomes the baseline.
        // Without this, a baseline taken while a keyboard was open never recovers while focus stays.
        if (rotated || innerHeight > baseline || (!focusedTextEntry && overlay === 0)) baseline = innerHeight;

        overlayPx.value = overlay;
        overlap.value = ovl;
        layoutShrinkPx.value = layoutShrink(baseline, innerHeight);
        visibleHeight.value = vv ? vv.height : innerHeight;
        if (isOpen.value) rememberedLifts[orientationOf(innerWidth, innerHeight)] = ovl;
    }

    function rememberedLift(): number | null {
        if (typeof window === "undefined") return null;
        return rememberedLifts[orientationOf(window.innerWidth, window.innerHeight)] ?? null;
    }

    const getWindow = () => (typeof window === "undefined" ? undefined : window);
    const getVisualViewport = () => (typeof window === "undefined" ? undefined : (window.visualViewport ?? undefined));

    useEventListener(getVisualViewport, ["resize", "scroll"], update, { passive: true });
    useEventListener(getWindow, "resize", update, { passive: true });
    update();

    return {
        /** Keyboard height in px, from whichever source reports more. 0 when closed. */
        height,
        /** True while a software keyboard is open. */
        isOpen,
        /** Px from the bottom of the visual viewport to the bottom of the layout viewport: the sheet's lift. */
        overlap: readonly(overlap),
        /** Height of the visible area: `visualViewport.height`, else `innerHeight`. */
        visibleHeight: readonly(visibleHeight),
        rememberedLift,
    };
}

/** Shared across consumers, so every caller reuses one set of listeners. */
export const useVirtualKeyboard = createSharedComposable(createVirtualKeyboard);
