import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mountSuspended } from "@nuxt/test-utils/runtime";
import { type VueWrapper, flushPromises } from "@vue/test-utils";
import { h, nextTick } from "vue";
import { forgetKeyboardLifts } from "~/composables/useVirtualKeyboard";
import BottomSheet from "./BottomSheet.vue";

type FakeVisualViewport = EventTarget & { height: number; offsetTop: number };

const mounted: VueWrapper[] = [];
let vv: FakeVisualViewport;
let originalMatchMedia: typeof window.matchMedia;

/** Makes `(pointer: coarse)` match or not, so the sheet takes its touch or non-touch path. */
function setCoarsePointer(coarse: boolean) {
    Object.defineProperty(window, "matchMedia", {
        configurable: true,
        value: (query: string) => ({
            matches: coarse && query === "(pointer: coarse)",
            media: query,
            onchange: null,
            addListener: () => {},
            removeListener: () => {},
            addEventListener: () => {},
            removeEventListener: () => {},
            dispatchEvent: () => false,
        }),
    });
}

// The Drawer teleports to <body>, so the sheet is read from the document.
const mountSheet = async (props: { hideTitle?: boolean; keyboardAware?: boolean; flush?: boolean } = {}) => {
    const wrapper = await mountSuspended(BottomSheet, {
        props: { title: "Period", visible: true, ...props },
        slots: {
            actions: () => h("button", "Clear"),
            default: () =>
                props.keyboardAware
                    ? [h("p", "Body text"), h("input", { "data-testid": "q" }), h("button", "Btn")]
                    : h("p", "Body text"),
            footer: () => h("button", "Show results"),
        },
        // The real Transition would keep the Drawer mounted through its leave animation.
        global: { stubs: { transition: false } },
    });
    mounted.push(wrapper);
    return wrapper;
};

const sheet = () => document.body.querySelector<HTMLElement>("[data-bottom-sheet]");
const textInput = () => document.body.querySelector<HTMLInputElement>('[data-testid="q"]');
/**
 * Rest state. happy-dom rejects the `dvh` unit, so the rest height can't be read back here; the exact value is pinned by
 * the keyboardAwareSheetStyle unit test. Asserts the lift is cleared and the height cap is off.
 */
const expectAtRest = () => {
    expect(sheet()?.style.maxHeight).toBe("none");
    expect(sheet()?.style.marginBottom).toBe("");
};
/** The sheet's top sits at least 32px down, with its bottom lifted by margin-bottom. */
const expectTopInView = () => {
    const height = Number.parseInt(sheet()?.style.height ?? "", 10);
    const lift = Number.parseInt(sheet()?.style.marginBottom ?? "", 10);
    expect(height + lift).toBeLessThanOrEqual(window.innerHeight - 32);
};
const button = () =>
    [...document.body.querySelectorAll<HTMLButtonElement>("[data-bottom-sheet] button")].find(
        (b) => b.textContent === "Btn",
    ) ?? null;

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

describe("BottomSheet", () => {
    beforeEach(() => {
        originalMatchMedia = window.matchMedia;
        vv = Object.assign(new EventTarget(), { height: 800, offsetTop: 0 });
        Object.defineProperty(window, "visualViewport", { configurable: true, value: vv });
        Object.defineProperty(window, "innerHeight", { configurable: true, value: 800 });
        Object.defineProperty(window, "innerWidth", { configurable: true, value: 375 });
    });

    afterEach(() => {
        mounted.splice(0).forEach((wrapper) => wrapper.unmount());
        vi.useRealTimers();
        forgetKeyboardLifts();
        Object.defineProperty(window, "matchMedia", { configurable: true, value: originalMatchMedia });
        vi.restoreAllMocks();
        Reflect.deleteProperty(window, "visualViewport");
    });

    it("renders the title, actions, body and footer when visible", async () => {
        await mountSheet();

        const text = sheet()?.textContent ?? "";
        expect(text).toContain("Period");
        expect(text).toContain("Clear");
        expect(text).toContain("Body text");
        expect(text).toContain("Show results");
    });

    it("names the dialog with the title", async () => {
        await mountSheet();

        expect(sheet()?.getAttribute("aria-label")).toBe("Period");
    });

    it("hides the visible title with hideTitle but keeps the accessible name and body", async () => {
        await mountSheet({ hideTitle: true });

        expect(sheet()?.getAttribute("aria-label")).toBe("Period");
        expect(sheet()?.textContent).not.toContain("Period");
        expect(sheet()?.textContent).toContain("Body text");
    });

    describe("flush", () => {
        // The body is the parent of the slot content.
        const body = () => sheet()?.querySelector("p")?.parentElement ?? null;

        it("keeps the padded, scrolling body by default", async () => {
            await mountSheet();

            expect(body()?.classList.contains("px-4")).toBe(true);
            expect(body()?.classList.contains("overflow-y-auto")).toBe(true);
        });

        it("renders an unpadded, non-scrolling body so the child owns the scroll and gutters", async () => {
            await mountSheet({ flush: true });

            expect(body()?.classList.contains("px-4")).toBe(false);
            expect(body()?.classList.contains("overflow-y-auto")).toBe(false);
            expect(body()?.classList.contains("overflow-hidden")).toBe(true);
            expect(body()?.classList.contains("flex-1")).toBe(true);
        });
    });

    it("unmounts the sheet when visible is set to false", async () => {
        const wrapper = await mountSheet();
        expect(sheet()).not.toBeNull();

        await wrapper.setProps({ visible: false });

        await vi.waitFor(() => expect(sheet()).toBeNull());
    });

    describe("keyboardAware", () => {
        it("keeps the 80vh cap and auto height without the prop", async () => {
            await mountSheet();

            expect(sheet()?.style.maxHeight).toBe("80vh");
            expect(sheet()?.style.height).toBe("auto");
        });

        it("rests at 60dvh with the prop", async () => {
            await mountSheet({ keyboardAware: true });

            expectAtRest();
        });

        it("fills the visible area above the keyboard while a text input has focus", async () => {
            await mountSheet({ keyboardAware: true });
            await openKeyboard();

            textInput()?.focus();
            await flushPromises();

            expect(sheet()?.style.height).toBe("468px");
            expect(sheet()?.style.marginBottom).toBe("300px");
        });

        it("returns to rest when the text input loses focus", async () => {
            await mountSheet({ keyboardAware: true });
            await openKeyboard();
            textInput()?.focus();
            await flushPromises();

            textInput()?.blur();
            await flushPromises();

            expectAtRest();
        });

        it("stays at rest when a non-text control has focus with the keyboard open", async () => {
            await mountSheet({ keyboardAware: true });
            await openKeyboard();

            button()?.focus();
            await flushPromises();

            expectAtRest();
        });

        it("returns to rest when the keyboard closes while a text input has focus", async () => {
            await mountSheet({ keyboardAware: true });
            await openKeyboard();
            textInput()?.focus();
            await flushPromises();

            await closeKeyboard();

            expectAtRest();
        });

        it("does not grow on focus alone when the pointer is not coarse", async () => {
            setCoarsePointer(false);
            await mountSheet({ keyboardAware: true });

            textInput()?.focus();
            await flushPromises();

            expectAtRest();
        });

        describe("on a touch device", () => {
            beforeEach(() => setCoarsePointer(true));

            it("grows to the top of the viewport on focus, before any keyboard is measured", async () => {
                await mountSheet({ keyboardAware: true });

                textInput()?.focus();
                await flushPromises();

                expect(sheet()?.style.height).toBe("768px");
                expect(sheet()?.style.marginBottom).toBe("0px");
                expect(document.activeElement).toBe(textInput());
            });

            it("takes the measured lift once the keyboard resize arrives", async () => {
                await mountSheet({ keyboardAware: true });
                textInput()?.focus();
                await flushPromises();

                await openKeyboard();

                expect(sheet()?.style.height).toBe("468px");
                expect(sheet()?.style.marginBottom).toBe("300px");
            });

            it("applies the remembered lift at once on a second focus", async () => {
                await mountSheet({ keyboardAware: true });
                textInput()?.focus();
                await flushPromises();
                await openKeyboard();
                textInput()?.blur();
                await closeKeyboard();

                textInput()?.focus();
                await flushPromises();

                expect(sheet()?.style.height).toBe("468px");
                expect(sheet()?.style.marginBottom).toBe("300px");
                expectTopInView();
            });

            it("keeps the remembered lift per orientation", async () => {
                await mountSheet({ keyboardAware: true });
                textInput()?.focus();
                await flushPromises();
                await openKeyboard();
                textInput()?.blur();
                await closeKeyboard();

                Object.defineProperty(window, "innerWidth", { configurable: true, value: 800 });
                Object.defineProperty(window, "innerHeight", { configurable: true, value: 400 });
                vv.height = 400;
                window.dispatchEvent(new Event("resize"));
                textInput()?.focus();
                await flushPromises();

                expect(sheet()?.style.height).toBe("368px");
                expect(sheet()?.style.marginBottom).toBe("0px");
            });

            it("drops the remembered lift after 500ms with no keyboard, keeping the full height", async () => {
                await mountSheet({ keyboardAware: true });
                textInput()?.focus();
                await flushPromises();
                await openKeyboard();
                textInput()?.blur();
                await closeKeyboard();

                vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
                textInput()?.focus();
                await flushPromises();
                expect(sheet()?.style.marginBottom).toBe("300px");
                expectTopInView();

                vi.advanceTimersByTime(500);
                await flushPromises();

                expect(sheet()?.style.height).toBe("768px");
                expect(sheet()?.style.marginBottom).toBe("0px");
            });

            it("drops the sheet back to rest on close when focus arrived while the keyboard was already open", async () => {
                await mountSheet({ keyboardAware: true });
                textInput()?.focus();
                await flushPromises();
                await openKeyboard();
                textInput()?.blur();
                await closeKeyboard();

                // The keyboard is already up when focus enters, so `isOpen` never changes during this focus.
                await openKeyboard();
                textInput()?.focus();
                await flushPromises();
                expect(sheet()?.style.marginBottom).toBe("300px");

                await closeKeyboard();

                expectAtRest();
            });

            it("keeps the lift when the keyboard shows within the fallback window", async () => {
                await mountSheet({ keyboardAware: true });
                textInput()?.focus();
                await flushPromises();
                await openKeyboard();
                textInput()?.blur();
                await closeKeyboard();

                vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
                textInput()?.focus();
                await flushPromises();
                await openKeyboard();
                vi.advanceTimersByTime(500);
                await flushPromises();

                expect(sheet()?.style.height).toBe("468px");
                expect(sheet()?.style.marginBottom).toBe("300px");
            });

            it("animates the focus-driven grow, then applies keyboard measurements at once", async () => {
                vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
                await mountSheet({ keyboardAware: true });

                textInput()?.focus();
                await flushPromises();
                expect(sheet()?.classList.contains("transition-[height,margin-bottom]")).toBe(true);

                // The 150ms transition has finished, but the window holds a few frames longer so it isn't cut short.
                vi.advanceTimersByTime(150);
                await flushPromises();
                expect(sheet()?.classList.contains("transition-[height,margin-bottom]")).toBe(true);
                vi.advanceTimersByTime(50);
                await flushPromises();
                expect(sheet()?.classList.contains("transition-none")).toBe(true);

                await openKeyboard();
                expect(sheet()?.style.height).toBe("468px");
                expect(sheet()?.style.marginBottom).toBe("300px");
                expect(sheet()?.classList.contains("transition-none")).toBe(true);

                // Chrome pans the visual viewport to keep the focused input in view.
                vv.offsetTop = 40;
                vv.dispatchEvent(new Event("scroll"));
                await nextTick();
                expect(sheet()?.style.marginBottom).toBe("260px");
                expect(sheet()?.classList.contains("transition-none")).toBe(true);
                vv.offsetTop = 0;
            });

            it("animates the shrink back when the keyboard closes while grown", async () => {
                vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
                await mountSheet({ keyboardAware: true });
                textInput()?.focus();
                await flushPromises();
                await openKeyboard();
                vi.advanceTimersByTime(200);
                await flushPromises();

                await closeKeyboard();

                expectAtRest();
                expect(sheet()?.classList.contains("transition-[height,margin-bottom]")).toBe(true);
            });
        });
    });
});
