import { type MaybeRefOrGetter, toValue, watch } from "vue";
import { useVirtualKeyboard } from "./useVirtualKeyboard";

/**
 * Blurs `target` when the on-screen keyboard closes while it still has focus.
 *
 * Android Back hides the keyboard but leaves focus and fires no event, so the
 * input is blurred to let focus-driven UI (the keyboard-aware sheet) settle.
 */
export function useBlurOnKeyboardHide(target: MaybeRefOrGetter<HTMLElement | null | undefined>): void {
    const { isOpen } = useVirtualKeyboard();

    watch(isOpen, (open, wasOpen) => {
        const el = toValue(target);
        if (wasOpen && !open && el && el === document.activeElement) el.blur();
    });
}
