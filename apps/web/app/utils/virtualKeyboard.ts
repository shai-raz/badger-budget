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

/**
 * Pixels of the layout viewport covered by the visual viewport, i.e. the
 * on-screen keyboard on iOS and on Android when it overlays the page. 0 when
 * the gap is under {@link KEYBOARD_THRESHOLD_PX} or `visualViewport` is missing.
 */
export function visualViewportOverlap(
    innerHeight: number,
    vv: { height: number; offsetTop: number } | null | undefined,
): number {
    if (!vv) return 0;
    const overlap = Math.max(0, Math.round(innerHeight - vv.height - vv.offsetTop));
    return overlap < KEYBOARD_THRESHOLD_PX ? 0 : overlap;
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
