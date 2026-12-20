import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mountSuspended } from "@nuxt/test-utils/runtime";
import { type VueWrapper, flushPromises } from "@vue/test-utils";
import { h, nextTick } from "vue";
import BottomSheet from "./BottomSheet.vue";

type FakeVisualViewport = EventTarget & { height: number; offsetTop: number };

const mounted: VueWrapper[] = [];
let vv: FakeVisualViewport;

// The Drawer teleports to <body>, so the sheet is read from the document.
const mountSheet = async (props: { hideTitle?: boolean; keyboardAware?: boolean } = {}) => {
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
        vv = Object.assign(new EventTarget(), { height: 800, offsetTop: 0 });
        Object.defineProperty(window, "visualViewport", { configurable: true, value: vv });
        Object.defineProperty(window, "innerHeight", { configurable: true, value: 800 });
        Object.defineProperty(window, "innerWidth", { configurable: true, value: 375 });
    });

    afterEach(() => {
        mounted.splice(0).forEach((wrapper) => wrapper.unmount());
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
    });
});
