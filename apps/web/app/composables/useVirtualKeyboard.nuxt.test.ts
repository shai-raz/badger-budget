import { type EffectScope, effectScope } from "vue";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { forgetKeyboardLifts, useVirtualKeyboard } from "./useVirtualKeyboard";

type FakeVisualViewport = EventTarget & { height: number; offsetTop: number; scale: number };

let vv: FakeVisualViewport;
let scope: EffectScope | undefined;
let input: HTMLInputElement | undefined;

function setInnerHeight(value: number) {
    Object.defineProperty(window, "innerHeight", { configurable: true, value });
}

function setVisualViewport(value: unknown) {
    Object.defineProperty(window, "visualViewport", { configurable: true, value });
}

function mount() {
    scope = effectScope();
    return scope.run(() => useVirtualKeyboard())!;
}

beforeEach(() => {
    vv = Object.assign(new EventTarget(), { height: 800, offsetTop: 0, scale: 1 });
    setVisualViewport(vv);
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 375 });
    setInnerHeight(800);
});

afterEach(() => {
    scope?.stop();
    scope = undefined;
    input?.remove();
    input = undefined;
    forgetKeyboardLifts();
    Reflect.deleteProperty(window, "visualViewport");
});

describe("useVirtualKeyboard", () => {
    it("is closed with height 0 when window.visualViewport is missing", () => {
        setVisualViewport(undefined);
        const kb = mount();
        expect(kb.isOpen.value).toBe(false);
        expect(kb.height.value).toBe(0);
    });

    it("opens when the visual viewport drops by 300px (overlay keyboard)", () => {
        const kb = mount();
        vv.height = 500;
        vv.dispatchEvent(new Event("resize"));
        expect(kb.isOpen.value).toBe(true);
        expect(kb.height.value).toBe(300);
        expect(kb.overlap.value).toBe(300);
        expect(kb.visibleHeight.value).toBe(500);
    });

    it("stays closed for a 50px drop (under the threshold)", () => {
        const kb = mount();
        vv.height = 750;
        vv.dispatchEvent(new Event("resize"));
        expect(kb.isOpen.value).toBe(false);
        expect(kb.height.value).toBe(0);
    });

    it("detects a resizes-content keyboard when innerHeight shrinks while a text field is focused", () => {
        const kb = mount();

        input = document.createElement("input");
        input.type = "text";
        document.body.appendChild(input);
        input.focus();
        expect(document.activeElement).toBe(input);

        // Android resizes-content: the layout viewport shrinks and the visual viewport tracks it.
        setInnerHeight(500);
        vv.height = 500;
        window.dispatchEvent(new Event("resize"));

        expect(kb.isOpen.value).toBe(true);
        expect(kb.height.value).toBe(300);
        expect(kb.overlap.value).toBe(0);
    });

    it("re-baselines on rotation, so a height change with a focused field is not a keyboard", () => {
        const kb = mount();

        input = document.createElement("input");
        input.type = "text";
        document.body.appendChild(input);
        input.focus();

        // Rotation changes width and height together; the new height is the keyboard-free baseline.
        Object.defineProperty(window, "innerWidth", { configurable: true, value: 667 });
        setInnerHeight(500);
        vv.height = 500;
        window.dispatchEvent(new Event("resize"));

        expect(kb.isOpen.value).toBe(false);
        expect(kb.height.value).toBe(0);
    });

    it("stops reacting to resize events once its scope is stopped", () => {
        const kb = mount();

        input = document.createElement("input");
        input.type = "text";
        document.body.appendChild(input);
        input.focus();
        scope?.stop();
        scope = undefined;

        vv.height = 500;
        vv.dispatchEvent(new Event("resize"));
        setInnerHeight(500);
        window.dispatchEvent(new Event("resize"));

        expect(kb.isOpen.value).toBe(false);
        expect(kb.height.value).toBe(0);
    });

    it("sees a zoomed-in visual viewport as no keyboard", () => {
        const kb = mount();
        vv.scale = 2;
        vv.height = 400;
        vv.dispatchEvent(new Event("resize"));
        expect(kb.isOpen.value).toBe(false);
    });

    it("stays open while zoomed with the keyboard up, at offsetTop 0", () => {
        const kb = mount();
        vv.scale = 2;
        vv.height = 250;
        vv.offsetTop = 0;
        vv.dispatchEvent(new Event("resize"));
        expect(kb.isOpen.value).toBe(true);
        expect(kb.height.value).toBe(300);
        expect(kb.overlap.value).toBe(550);
    });

    it("stays open while zoomed and panned with the keyboard up (panning does not close it)", () => {
        const kb = mount();
        vv.scale = 2;
        vv.height = 250;
        vv.offsetTop = 300;
        vv.dispatchEvent(new Event("resize"));
        expect(kb.isOpen.value).toBe(true);
        expect(kb.height.value).toBe(300);
    });

    it("has no remembered lift until a keyboard has been measured open", () => {
        const kb = mount();
        expect(kb.rememberedLift()).toBeNull();
    });

    it("remembers the last measured lift for the current orientation", () => {
        const kb = mount();
        vv.height = 500;
        vv.dispatchEvent(new Event("resize"));
        expect(kb.rememberedLift()).toBe(300);

        vv.height = 800;
        vv.dispatchEvent(new Event("resize"));
        expect(kb.rememberedLift()).toBe(300);
    });

    it("keeps the lift per orientation: landscape has none until measured", () => {
        const kb = mount();
        vv.height = 500;
        vv.dispatchEvent(new Event("resize"));
        expect(kb.rememberedLift()).toBe(300);

        // Rotate to landscape with no keyboard: nothing is remembered for it.
        Object.defineProperty(window, "innerWidth", { configurable: true, value: 800 });
        setInnerHeight(400);
        vv.height = 400;
        window.dispatchEvent(new Event("resize"));
        expect(kb.rememberedLift()).toBeNull();
    });

    it("recovers the baseline when the keyboard was open at creation and closes with focus kept", () => {
        setInnerHeight(500);
        vv.height = 500;
        input = document.createElement("input");
        input.type = "text";
        document.body.appendChild(input);
        input.focus();

        // Created while the keyboard is open, so the baseline is the shrunk height.
        const kb = mount();

        // Keyboard closes with focus still in the field: the viewport grows back.
        setInnerHeight(800);
        vv.height = 800;
        window.dispatchEvent(new Event("resize"));
        expect(kb.isOpen.value).toBe(false);

        // Keyboard opens again: it must be detected against the recovered baseline.
        setInnerHeight(500);
        vv.height = 500;
        window.dispatchEvent(new Event("resize"));
        expect(kb.isOpen.value).toBe(true);
        expect(kb.height.value).toBe(300);
    });
});
