/**
 * Gaps smaller than this are browser chrome (URL bar, toolbars) changing height,
 * not a software keyboard, so they are ignored.
 */
export const KEYBOARD_THRESHOLD_PX = 80;

/** `<input>` types that never take typed text, so they don't raise the keyboard. */
const NON_TEXT_INPUT_TYPES = new Set([
    "checkbox",
    "radio",
    "button",
    "submit",
    "reset",
    "range",
    "color",
    "file",
    "image",
    "hidden",
]);

type VisualViewportLike = { height: number; offsetTop: number; scale?: number };

/**
 * Height of the on-screen keyboard in layout pixels, for detecting whether one is open. 0 when the gap
 * is under {@link KEYBOARD_THRESHOLD_PX} or `visualViewport` is missing.
 *
 * `visualViewport.height` is in zoomed units, so it is scaled back up. Pinch-zoom alone gives
 * `innerHeight / scale`, which reads as 0. `offsetTop` (panning) is ignored, so panning while zoomed
 * never reads an open keyboard as closed.
 */
export function visualViewportKeyboardHeight(innerHeight: number, vv: VisualViewportLike | null | undefined): number {
    if (!vv) return 0;
    const scale = vv.scale && vv.scale > 0 ? vv.scale : 1;
    const height = Math.max(0, Math.round(innerHeight - vv.height * scale));
    return height < KEYBOARD_THRESHOLD_PX ? 0 : height;
}

/**
 * Distance in layout pixels from the bottom of the visual viewport to the bottom of the layout viewport,
 * i.e. how far a bottom-anchored element must be lifted to clear the keyboard. Includes `offsetTop`
 * (iOS pans the visual viewport), so it holds zoomed or not. Only meaningful while the keyboard is open;
 * use {@link visualViewportKeyboardHeight} to detect it. Not thresholded: a real lift under
 * {@link KEYBOARD_THRESHOLD_PX} (iOS panning) still has to clear the keyboard. 0 when `visualViewport` is missing.
 */
export function visualViewportOverlap(innerHeight: number, vv: VisualViewportLike | null | undefined): number {
    if (!vv) return 0;
    return Math.max(0, Math.round(innerHeight - vv.height - vv.offsetTop));
}

/**
 * How far the layout viewport has shrunk below its keyboard-free height, which
 * is what Android Chrome does when `resizes-content` is set. 0 when the shrink
 * is under {@link KEYBOARD_THRESHOLD_PX}.
 */
export function layoutShrink(baselineHeight: number, innerHeight: number): number {
    const shrink = Math.max(0, baselineHeight - innerHeight);
    return shrink < KEYBOARD_THRESHOLD_PX ? 0 : shrink;
}

/**
 * Whether an element accepts typed text. Duck-typed rather than `instanceof
 * HTMLElement`, so it runs in node tests without a DOM.
 */
export function isTextEntry(el: unknown): boolean {
    if (!el || typeof el !== "object") return false;
    const node = el as { tagName?: unknown; type?: unknown; isContentEditable?: unknown };
    if (node.isContentEditable === true) return true;
    if (node.tagName === "TEXTAREA") return true;
    if (node.tagName === "INPUT") {
        const type = typeof node.type === "string" ? node.type.toLowerCase() : "";
        return type === "" || !NON_TEXT_INPUT_TYPES.has(type);
    }
    return false;
}

/** Gap kept between the top of a keyboard-aware sheet and the top of the visible viewport. */
export const SHEET_TOP_GAP_PX = 32;

/**
 * How long a remembered keyboard lift may stand in for a keyboard that hasn't been measured yet. If no
 * keyboard shows up by then (hardware keyboard, or none shown), the lift is dropped for that focus.
 */
export const KEYBOARD_LIFT_FALLBACK_MS = 500;

/** Whether the primary pointer is coarse (touch). False without `matchMedia`, so SSR and node stay non-touch. */
export function isTouchPointer(): boolean {
    return (
        typeof window !== "undefined" &&
        typeof window.matchMedia === "function" &&
        window.matchMedia("(pointer: coarse)").matches
    );
}

/**
 * Inline style for a keyboard-aware bottom sheet. At rest it takes 60% of the viewport. When `grow` is set
 * it fills the visible area above the keyboard, lifted by `lift` as `margin-bottom` rather than `transform`,
 * so it doesn't fight the drag-to-dismiss transform.
 */
export function keyboardAwareSheetStyle(s: {
    grow: boolean;
    lift: number;
    visibleHeight: number;
}): Record<string, string> {
    if (!s.grow) return { height: "60dvh", maxHeight: "none" };
    return {
        height: `${Math.max(0, s.visibleHeight - SHEET_TOP_GAP_PX)}px`,
        maxHeight: "none",
        marginBottom: `${s.lift}px`,
    };
}
