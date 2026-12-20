import { describe, expect, it } from "vitest";
import {
    KEYBOARD_THRESHOLD_PX,
    SHEET_TOP_GAP_PX,
    isTextEntry,
    keyboardAwareSheetStyle,
    layoutShrink,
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

    it("ignores a gap of 79px and reports 80px", () => {
        expect(visualViewportOverlap(800, { height: 721, offsetTop: 0 })).toBe(0);
        expect(visualViewportOverlap(800, { height: 720, offsetTop: 0 })).toBe(80);
    });

    it("returns 0 when the visual viewport is missing", () => {
        expect(visualViewportOverlap(800, null)).toBe(0);
        expect(visualViewportOverlap(800, undefined)).toBe(0);
    });

    it("subtracts offsetTop (iOS scrolls the visual viewport)", () => {
        expect(visualViewportOverlap(800, { height: 400, offsetTop: 100 })).toBe(300);
        expect(visualViewportOverlap(800, { height: 500, offsetTop: 220 })).toBe(80);
        expect(visualViewportOverlap(800, { height: 500, offsetTop: 221 })).toBe(0);
    });

    it("never returns a negative value when the visual viewport is taller", () => {
        expect(visualViewportOverlap(800, { height: 900, offsetTop: 0 })).toBe(0);
    });

    it("reports 0 for pinch-zoom without a keyboard (visual viewport is innerHeight / scale)", () => {
        expect(visualViewportOverlap(800, { height: 400, offsetTop: 0, scale: 2 })).toBe(0);
        expect(visualViewportOverlap(800, { height: 160, offsetTop: 0, scale: 5 })).toBe(0);
    });

    it("measures the keyboard in layout pixels while zoomed", () => {
        // Keyboard covers 300 screen px at scale 2, i.e. 150 layout px of the 400px visible area.
        expect(visualViewportOverlap(800, { height: 250, offsetTop: 0, scale: 2 })).toBe(150);
    });

    it("treats a missing or non-positive scale as 1", () => {
        expect(visualViewportOverlap(800, { height: 500, offsetTop: 0, scale: 0 })).toBe(300);
        expect(visualViewportOverlap(800, { height: 500, offsetTop: 0, scale: undefined })).toBe(300);
    });

    it("rounds fractional overlaps", () => {
        expect(visualViewportOverlap(800, { height: 499.6, offsetTop: 0 })).toBe(300);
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
    const open = { textFocused: true, keyboardOpen: true, overlap: 300, visibleHeight: 500 };

    it("is 32px", () => {
        expect(SHEET_TOP_GAP_PX).toBe(32);
    });

    it("rests at 60dvh when no text field is focused", () => {
        expect(keyboardAwareSheetStyle({ ...open, textFocused: false })).toEqual({
            height: "60dvh",
            maxHeight: "none",
        });
    });

    it("rests at 60dvh when the keyboard is closed", () => {
        expect(keyboardAwareSheetStyle({ ...open, keyboardOpen: false, overlap: 0 })).toEqual({
            height: "60dvh",
            maxHeight: "none",
        });
    });

    it("fills the visible area above the keyboard, lifted by the overlap", () => {
        expect(keyboardAwareSheetStyle(open)).toEqual({
            height: "468px",
            maxHeight: "none",
            marginBottom: "300px",
        });
    });

    it("never goes below zero height when the visible area is shorter than the gap", () => {
        expect(keyboardAwareSheetStyle({ ...open, visibleHeight: 20 })).toMatchObject({ height: "0px" });
    });
});
