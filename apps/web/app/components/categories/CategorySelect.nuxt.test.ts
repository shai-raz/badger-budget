import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mockNuxtImport, mountSuspended } from "@nuxt/test-utils/runtime";
import { nextTick, ref } from "vue";
import type { Category } from "@badger/types";
import BottomSheet from "~/components/shared/BottomSheet.vue";
import CategorySelect from "./CategorySelect.vue";

// Toggled per test to cover the md+ and below-md layouts.
const layout = vi.hoisted(() => ({ desktop: true }));

mockNuxtImport("useIsDesktop", () => () => ref(layout.desktop));

const timestamp = new Date("2026-01-01T00:00:00.000Z");

// Synthetic categories only.
const categories: Category[] = [
    {
        id: "cat-groceries",
        userId: null,
        name: "Groceries",
        color: "#16a34a",
        isSystem: false,
        createdAt: timestamp,
        updatedAt: timestamp,
    },
    {
        id: "cat-gas",
        userId: null,
        name: "Gas",
        color: "#ea580c",
        isSystem: false,
        createdAt: timestamp,
        updatedAt: timestamp,
    },
    {
        id: "cat-rent",
        userId: null,
        name: "Rent",
        color: "#2563eb",
        isSystem: false,
        createdAt: timestamp,
        updatedAt: timestamp,
    },
];

mockNuxtImport("useGetCategoriesQuery", () => () => ({ data: ref(categories), isLoading: ref(false) }));
// The composable is mocked directly: a mock of the query it wraps does not reach its auto-imported call.
mockNuxtImport("useSelectableCategories", () => () => ({ options: ref(categories), isLoading: ref(false) }));

// Both containers teleport to <body>, so every mounted picker is unmounted after its test to keep queries isolated.
const mounted: { unmount: () => void }[] = [];

type MountProps = Record<string, unknown>;

async function mountSelect(props: MountProps = {}, attrs: MountProps = {}) {
    const wrapper = await mountSuspended(CategorySelect, {
        props,
        attrs,
        global: { stubs: { transition: false } },
    });
    mounted.push(wrapper);
    return wrapper;
}

type Wrapper = Awaited<ReturnType<typeof mountSelect>>;

const trigger = (wrapper: Wrapper) => wrapper.find('button[aria-haspopup="dialog"]');

const openSheet = async (wrapper: Wrapper) => {
    await trigger(wrapper).trigger("click");
    await nextTick();
    await nextTick();
};

const sheetRoot = () => document.body.querySelector<HTMLElement>("[data-bottom-sheet]");
const sheetInput = () => document.body.querySelector<HTMLInputElement>('[data-bottom-sheet] input[role="combobox"]');
const sheetOptions = () =>
    Array.from(document.body.querySelectorAll<HTMLElement>('[data-bottom-sheet] [role="option"]')).map((el) =>
        el.textContent?.trim(),
    );

const typeInSheet = async (text: string) => {
    const input = sheetInput();
    if (!input) throw new Error("sheet search input not rendered");
    input.value = text;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await nextTick();
};

const pressInSheet = async (key: string) => {
    const input = sheetInput();
    if (!input) throw new Error("sheet search input not rendered");
    input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    await nextTick();
    await nextTick();
};

const lastEmit = (wrapper: Wrapper, event: string) => {
    const emits = wrapper.emitted(event) ?? [];
    return emits[emits.length - 1]?.[0];
};

describe("CategorySelect", () => {
    beforeEach(() => {
        layout.desktop = true;
    });

    afterEach(() => {
        while (mounted.length) mounted.pop()?.unmount();
    });

    describe("desktop (md+)", () => {
        it("renders the PrimeVue Select and no sheet trigger", async () => {
            const wrapper = await mountSelect({ placeholder: "Select a category" });

            expect(wrapper.find(".p-select").exists()).toBe(true);
            expect(wrapper.find('[aria-haspopup="dialog"]').exists()).toBe(false);
        });
    });

    describe("below md", () => {
        beforeEach(() => {
            layout.desktop = false;
        });

        it("renders the sheet trigger with the placeholder and the input-id as its id", async () => {
            const wrapper = await mountSelect({ placeholder: "Choose a category" }, { "input-id": "tx-category" });

            expect(wrapper.find(".p-select").exists()).toBe(false);
            const button = trigger(wrapper);
            expect(button.exists()).toBe(true);
            expect(button.attributes("id")).toBe("tx-category");
            expect(button.text()).toContain("Choose a category");
        });

        it("shows the selected category's name in the trigger instead of the placeholder", async () => {
            const wrapper = await mountSelect(
                { modelValue: "cat-gas", placeholder: "Choose a category" },
                { "input-id": "tx-category" },
            );

            const text = trigger(wrapper).text();
            expect(text).toContain("Gas");
            expect(text).not.toContain("Choose a category");
        });

        it("shows the pending name with a New tag in the trigger", async () => {
            const wrapper = await mountSelect(
                { pendingName: "Pets", placeholder: "Choose a category" },
                { "input-id": "tx-category" },
            );

            const text = trigger(wrapper).text();
            expect(text).toContain("Pets");
            expect(text).toContain("New");
            expect(text).not.toContain("Choose a category");
        });

        it("opens the sheet on tap with no autofocus on the search input", async () => {
            const wrapper = await mountSelect({}, { "input-id": "tx-category" });

            await openSheet(wrapper);

            expect(sheetRoot()).not.toBeNull();
            expect(sheetInput()).not.toBeNull();
            // Keeps the keyboard closed on open. Focus-trap placement is not asserted: happy-dom resolves its selector loosely.
            expect(sheetInput()?.hasAttribute("autofocus")).toBe(false);
            // The picker's list scrolls inside the sheet, so the sheet body must not.
            expect(wrapper.findComponent(BottomSheet).props("flush")).toBe(true);
        });

        it("filters on typing and picks the first match on Enter, then closes the sheet", async () => {
            const wrapper = await mountSelect({}, { "input-id": "tx-category" });
            await openSheet(wrapper);

            await typeInSheet("gr");
            expect(sheetOptions()).toEqual(["Groceries"]);

            await pressInSheet("Enter");

            expect(lastEmit(wrapper, "update:modelValue")).toBe("cat-groceries");
            expect(wrapper.findComponent(BottomSheet).props("visible")).toBe(false);
        });

        it("offers a Create row for an unknown name and emits the pending name, clearing the id", async () => {
            const wrapper = await mountSelect({ creatable: true }, { "input-id": "tx-category" });
            await openSheet(wrapper);

            await typeInSheet("Pets");
            expect(sheetOptions()).toEqual(["Create 'Pets'"]);

            await pressInSheet("Enter");

            expect(lastEmit(wrapper, "update:pendingName")).toBe("Pets");
            expect(lastEmit(wrapper, "update:modelValue")).toBeNull();
        });

        it("shows Clear in the sheet only with show-clear and a value set, and emits null from it", async () => {
            const clearButton = () =>
                Array.from(document.body.querySelectorAll<HTMLButtonElement>("[data-bottom-sheet] button")).find(
                    (b) => b.textContent?.trim() === "Clear",
                );

            const withoutShowClear = await mountSelect({ modelValue: "cat-gas" }, { "input-id": "tx-category" });
            await openSheet(withoutShowClear);
            expect(clearButton()).toBeUndefined();
            withoutShowClear.findComponent(BottomSheet).vm.$emit("update:visible", false);
            await nextTick();

            const noValue = await mountSelect({ modelValue: null }, { "input-id": "tx-category", showClear: true });
            await openSheet(noValue);
            expect(clearButton()).toBeUndefined();
            noValue.findComponent(BottomSheet).vm.$emit("update:visible", false);
            await nextTick();

            const wrapper = await mountSelect(
                { modelValue: "cat-gas" },
                { "input-id": "tx-category", showClear: true },
            );
            await openSheet(wrapper);
            expect(clearButton()).toBeDefined();

            clearButton()?.click();
            await nextTick();

            expect(lastEmit(wrapper, "update:modelValue")).toBeNull();
        });

        it("disables the trigger when the disabled attr is set", async () => {
            const wrapper = await mountSelect({}, { "input-id": "tx-category", disabled: true });

            expect(trigger(wrapper).attributes("disabled")).toBeDefined();
        });

        it("forwards blur from the sheet field to the parent when the sheet closes", async () => {
            const onBlur = vi.fn();
            const wrapper = await mountSelect({}, { "input-id": "tx-category", onBlur });
            await openSheet(wrapper);

            wrapper.findComponent(BottomSheet).vm.$emit("update:visible", false);
            await nextTick();
            await nextTick();

            expect(onBlur).toHaveBeenCalledTimes(1);
        });
    });
});
