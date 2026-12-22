import { type EffectScope, effectScope, nextTick } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useBlurOnKeyboardHide } from "./useBlurOnKeyboardHide";

type FakeVisualViewport = EventTarget & { height: number; offsetTop: number };

let vv: FakeVisualViewport;
let scope: EffectScope | undefined;
let input: HTMLInputElement;

function setInnerHeight(value: number) {
    Object.defineProperty(window, "innerHeight", { configurable: true, value });
}

function setVisualViewport(value: unknown) {
    Object.defineProperty(window, "visualViewport", { configurable: true, value });
}

function mount(el: HTMLElement) {
    scope = effectScope();
    scope.run(() => useBlurOnKeyboardHide(el));
}

/** Opens the (overlay) keyboard: the visual viewport shrinks by 300px. */
async function openKeyboard() {
    vv.height = 500;
    vv.dispatchEvent(new Event("resize"));
    await nextTick();
}

/** Closes the keyboard: the visual viewport is restored to full height. */
async function closeKeyboard() {
    vv.height = 800;
    vv.dispatchEvent(new Event("resize"));
    await nextTick();
}

beforeEach(() => {
    vv = Object.assign(new EventTarget(), { height: 800, offsetTop: 0 });
    setVisualViewport(vv);
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 375 });
    setInnerHeight(800);

    input = document.createElement("input");
    input.type = "text";
    document.body.appendChild(input);
});

afterEach(() => {
    scope?.stop();
    scope = undefined;
    input.remove();
    vi.restoreAllMocks();
    Reflect.deleteProperty(window, "visualViewport");
});

describe("useBlurOnKeyboardHide", () => {
    it("blurs the focused input when the keyboard closes", async () => {
        mount(input);
        input.focus();
        expect(document.activeElement).toBe(input);

        await openKeyboard();
        await closeKeyboard();

        expect(document.activeElement).not.toBe(input);
    });

    it("does not blur when the input is not focused as the keyboard closes", async () => {
        const blur = vi.spyOn(input, "blur");
        mount(input);

        await openKeyboard();
        await closeKeyboard();

        expect(blur).not.toHaveBeenCalled();
    });

    it("keeps focus while the keyboard stays open", async () => {
        mount(input);
        input.focus();

        await openKeyboard();

        expect(document.activeElement).toBe(input);
    });
});
