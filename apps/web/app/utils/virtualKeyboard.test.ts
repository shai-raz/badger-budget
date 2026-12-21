import { describe, expect, it } from "vitest";
import {
    KEYBOARD_THRESHOLD_PX,
    SHEET_TOP_GAP_PX,
    isTextEntry,
    isTouchPointer,
    keyboardAwareSheetStyle,
    layoutShrink,
    visualViewportKeyboardHeight,
    visualViewportOverlap,
} from "./virtualKeyboard";

describe("KEYBOARD_THRESHOLD_PX", () => {
    it("is 80px", () => {
        expect(KEYBOARD_THRESHOLD_PX).toBe(80);
    });
});

describe("visualViewportOverlap", () => {
    it("returns the covered height when it is above the threshold", () => {
        expect(visualViewportOverlap(800, { height: 500, offsetTop: 0 })).toBe(300);
    });

    it("reports a lift under the threshold, so the sheet still clears the keyboard", () => {
        expect(visualViewportOverlap(800, { height: 721, offsetTop: 0 })).toBe(79);
        expect(visualViewportOverlap(800, { height: 720, offsetTop: 0 })).toBe(80);
    });

    it("returns 0 when the visual viewport is missing", () => {
        expect(visualViewportOverlap(800, null)).toBe(0);
        expect(visualViewportOverlap(800, undefined)).toBe(0);
    });

    it("subtracts offsetTop (iOS scrolls the visual viewport)", () => {
        expect(visualViewportOverlap(800, { height: 400, offsetTop: 100 })).toBe(300);
        expect(visualViewportOverlap(800, { height: 500, offsetTop: 220 })).toBe(80);
        expect(visualViewportOverlap(800, { height: 500, offsetTop: 221 })).toBe(79);
        expect(visualViewportOverlap(800, { height: 500, offsetTop: 300 })).toBe(0);
    });

    it("never returns a negative value when the visual viewport is taller", () => {
        expect(visualViewportOverlap(800, { height: 900, offsetTop: 0 })).toBe(0);
    });

    it("gives the lift to the bottom of the layout viewport while zoomed (keyboard open at offsetTop 0)", () => {
        expect(visualViewportOverlap(800, { height: 250, offsetTop: 0, scale: 2 })).toBe(550);
    });

    it("measures to the bottom of the layout viewport whatever the scale, so it is only read while a keyboard is open", () => {
        expect(visualViewportOverlap(800, { height: 400, offsetTop: 0, scale: 2 })).toBe(400);
    });

    it("rounds fractional overlaps", () => {
        expect(visualViewportOverlap(800, { height: 499.6, offsetTop: 0 })).toBe(300);
    });
});

describe("visualViewportKeyboardHeight", () => {
    it("returns the covered height when it is above the threshold", () => {
        expect(visualViewportKeyboardHeight(800, { height: 500, offsetTop: 0 })).toBe(300);
    });

    it("ignores a gap of 79px and reports 80px", () => {
        expect(visualViewportKeyboardHeight(800, { height: 721, offsetTop: 0 })).toBe(0);
        expect(visualViewportKeyboardHeight(800, { height: 720, offsetTop: 0 })).toBe(80);
    });

    it("returns 0 when the visual viewport is missing", () => {
        expect(visualViewportKeyboardHeight(800, null)).toBe(0);
        expect(visualViewportKeyboardHeight(800, undefined)).toBe(0);
    });

    it("ignores offsetTop (iOS scrolls the visual viewport at scale 1)", () => {
        expect(visualViewportKeyboardHeight(800, { height: 500, offsetTop: 220 })).toBe(300);
    });

    it("never returns a negative value when the visual viewport is taller", () => {
        expect(visualViewportKeyboardHeight(800, { height: 900, offsetTop: 0 })).toBe(0);
    });

    it("reports 0 for pinch-zoom without a keyboard, at any pan (visual viewport is innerHeight / scale)", () => {
        expect(visualViewportKeyboardHeight(800, { height: 160, offsetTop: 0, scale: 5 })).toBe(0);
        expect(visualViewportKeyboardHeight(800, { height: 400, offsetTop: 0, scale: 2 })).toBe(0);
        expect(visualViewportKeyboardHeight(800, { height: 400, offsetTop: 200, scale: 2 })).toBe(0);
        expect(visualViewportKeyboardHeight(800, { height: 400, offsetTop: 400, scale: 2 })).toBe(0);
    });

    it("reports the keyboard height while zoomed, at offsetTop 0", () => {
        // Keyboard is 300px; at scale 2 the visual viewport is 250 layout px tall.
        expect(visualViewportKeyboardHeight(800, { height: 250, offsetTop: 0, scale: 2 })).toBe(300);
    });

    it("keeps reporting the keyboard height while zoomed and panned, so panning does not close it", () => {
        expect(visualViewportKeyboardHeight(800, { height: 250, offsetTop: 70, scale: 2 })).toBe(300);
        expect(visualViewportKeyboardHeight(800, { height: 250, offsetTop: 300, scale: 2 })).toBe(300);
        expect(visualViewportKeyboardHeight(800, { height: 250, offsetTop: 550, scale: 2 })).toBe(300);
    });

    it("treats a missing or non-positive scale as 1", () => {
        expect(visualViewportKeyboardHeight(800, { height: 500, offsetTop: 0, scale: 0 })).toBe(300);
        expect(visualViewportKeyboardHeight(800, { height: 500, offsetTop: 0, scale: undefined })).toBe(300);
    });

    it("rounds fractional heights", () => {
        expect(visualViewportKeyboardHeight(800, { height: 499.6, offsetTop: 0 })).toBe(300);
    });
});

describe("layoutShrink", () => {
    it("returns the shrink when it is above the threshold", () => {
        expect(layoutShrink(800, 500)).toBe(300);
    });

    it("ignores a shrink of 79px and reports 80px", () => {
        expect(layoutShrink(800, 721)).toBe(0);
        expect(layoutShrink(800, 720)).toBe(80);
    });

    it("returns 0 when the viewport grew", () => {
        expect(layoutShrink(800, 900)).toBe(0);
    });
});

describe("isTextEntry", () => {
    it.each([
        ["TEXTAREA", { tagName: "TEXTAREA" }],
        ["INPUT with text type", { tagName: "INPUT", type: "text" }],
        ["INPUT with no type", { tagName: "INPUT", type: "" }],
        ["INPUT with email type", { tagName: "INPUT", type: "email" }],
        ["INPUT with number type", { tagName: "INPUT", type: "number" }],
        ["INPUT type in upper case", { tagName: "INPUT", type: "TEL" }],
        ["contenteditable element", { tagName: "DIV", isContentEditable: true }],
    ])("is true for %s", (_label, el) => {
        expect(isTextEntry(el)).toBe(true);
    });

    it.each([
        ["checkbox", { tagName: "INPUT", type: "checkbox" }],
        ["radio", { tagName: "INPUT", type: "radio" }],
        ["button", { tagName: "INPUT", type: "button" }],
        ["submit", { tagName: "INPUT", type: "submit" }],
        ["reset", { tagName: "INPUT", type: "reset" }],
        ["range", { tagName: "INPUT", type: "range" }],
        ["color", { tagName: "INPUT", type: "color" }],
        ["file", { tagName: "INPUT", type: "file" }],
        ["image", { tagName: "INPUT", type: "image" }],
        ["hidden", { tagName: "INPUT", type: "hidden" }],
        ["checkbox in upper case", { tagName: "INPUT", type: "CHECKBOX" }],
        ["a button element", { tagName: "BUTTON" }],
        ["a div without contenteditable", { tagName: "DIV", isContentEditable: false }],
    ])("is false for %s", (_label, el) => {
        expect(isTextEntry(el)).toBe(false);
    });

    it("is false for null, undefined and primitives", () => {
        expect(isTextEntry(null)).toBe(false);
        expect(isTextEntry(undefined)).toBe(false);
        expect(isTextEntry("INPUT")).toBe(false);
        expect(isTextEntry(42)).toBe(false);
    });
});

describe("keyboardAwareSheetStyle", () => {
    const grown = { grow: true, lift: 300, visibleHeight: 500 };

    it("is 32px", () => {
        expect(SHEET_TOP_GAP_PX).toBe(32);
    });

    it("rests at 60dvh when the sheet is not grown", () => {
        expect(keyboardAwareSheetStyle({ ...grown, grow: false })).toEqual({
            height: "60dvh",
            maxHeight: "none",
        });
    });

    it("fills the visible area above the keyboard, lifted by the lift", () => {
        expect(keyboardAwareSheetStyle(grown)).toEqual({
            height: "468px",
            maxHeight: "none",
            marginBottom: "300px",
        });
    });

    it("grows to the full visible height with no lift before the keyboard is known", () => {
        expect(keyboardAwareSheetStyle({ grow: true, lift: 0, visibleHeight: 800 })).toEqual({
            height: "768px",
            maxHeight: "none",
            marginBottom: "0px",
        });
    });

    it("never goes below zero height when the visible area is shorter than the gap", () => {
        expect(keyboardAwareSheetStyle({ ...grown, visibleHeight: 20 })).toMatchObject({ height: "0px" });
    });
});

describe("isTouchPointer", () => {
    it("is false without a window (node)", () => {
        expect(isTouchPointer()).toBe(false);
    });
});
