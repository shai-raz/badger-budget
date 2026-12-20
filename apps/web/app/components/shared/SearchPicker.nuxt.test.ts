import { describe, expect, it } from "vitest";
import { mountSuspended } from "@nuxt/test-utils/runtime";
import SearchPicker from "./SearchPicker.vue";

const options = [
    { id: "a", name: "Groceries" },
    { id: "b", name: "Gas" },
    { id: "c", name: "Rent" },
];

const baseProps = { searchLabel: "Search categories", listLabel: "Categories", emptyText: "No matches" };

async function mountPicker(props: Record<string, unknown> = {}) {
    return mountSuspended(SearchPicker, { props: { ...baseProps, options, ...props } });
}

const optionNames = (wrapper: Awaited<ReturnType<typeof mountPicker>>) =>
    wrapper.findAll('[role="option"]').map((li) => li.text());

describe("SearchPicker", () => {
    it("filters the options case-insensitively as the query changes", async () => {
        const wrapper = await mountPicker();

        await wrapper.find("input").setValue("GR");

        expect(optionNames(wrapper)).toEqual(["Groceries"]);
    });

    it("picks the first result on Enter by default", async () => {
        const wrapper = await mountPicker();

        await wrapper.find("input").trigger("keydown", { key: "Enter" });

        expect(wrapper.emitted("select")).toEqual([["a"]]);
    });

    it("moves the highlight with ArrowDown before Enter picks", async () => {
        const wrapper = await mountPicker();
        const input = wrapper.find("input");

        await input.trigger("keydown", { key: "ArrowDown" });
        await input.trigger("keydown", { key: "Enter" });

        expect(wrapper.emitted("select")).toEqual([["b"]]);
    });

    it("emits close on Escape", async () => {
        const wrapper = await mountPicker();

        await wrapper.find("input").trigger("keydown", { key: "Escape" });

        expect(wrapper.emitted("close")).toHaveLength(1);
    });

    it("renders the create row last and emits create when it is picked", async () => {
        const wrapper = await mountPicker({ createName: "Ren" });

        await wrapper.find("input").setValue("Ren");
        const rows = wrapper.findAll('[role="option"]');
        expect(rows.map((li) => li.text())).toEqual(["Rent", "Create 'Ren'"]);

        const input = wrapper.find("input");
        await input.trigger("keydown", { key: "ArrowDown" });
        await input.trigger("keydown", { key: "Enter" });

        expect(wrapper.emitted("create")).toEqual([["Ren"]]);
    });

    it("shows the empty text when nothing matches and there is no create row", async () => {
        const wrapper = await mountPicker({ createName: null });

        await wrapper.find("input").setValue("zzz");

        expect(wrapper.find('[role="option"]').exists()).toBe(false);
        expect(wrapper.text()).toContain("No matches");
    });

    it("renders Clear only when clearable and emits clear on click", async () => {
        const hidden = await mountPicker();
        expect(hidden.find("button").exists()).toBe(false);

        const wrapper = await mountPicker({ clearable: true, title: "Category" });
        const clear = wrapper.find("button");
        expect(clear.text()).toBe("Clear");

        await clear.trigger("click");

        expect(wrapper.emitted("clear")).toHaveLength(1);
    });

    it("prevents default on mousedown so the input keeps focus", async () => {
        const wrapper = await mountPicker();
        const event = new MouseEvent("mousedown", { bubbles: true, cancelable: true });

        wrapper.find('[role="option"]').element.dispatchEvent(event);

        expect(event.defaultPrevented).toBe(true);
    });

    it("marks the selected option with aria-selected and a check icon", async () => {
        const wrapper = await mountPicker({ selectedId: "b" });
        const rows = wrapper.findAll('[role="option"]');

        expect(rows[0]?.attributes("aria-selected")).toBe("false");
        expect(rows[1]?.attributes("aria-selected")).toBe("true");
        expect(rows[1]?.find(".pi-check").exists()).toBe(true);
        expect(rows[0]?.find(".pi-check").exists()).toBe(false);
    });

    it("gives the input combobox semantics with aria-activedescendant on the highlighted option", async () => {
        const wrapper = await mountPicker();
        const input = wrapper.find("input");

        expect(input.attributes("role")).toBe("combobox");
        expect(input.attributes("aria-label")).toBe("Search categories");

        await input.trigger("keydown", { key: "ArrowDown" });

        const second = wrapper.findAll('[role="option"]')[1];
        expect(input.attributes("aria-activedescendant")).toBe(second?.attributes("id"));
    });

    it("sets the autofocus attribute only when asked", async () => {
        const focused = await mountPicker({ autofocus: true });
        expect(focused.find("input").attributes("autofocus")).toBeDefined();

        const plain = await mountPicker({ autofocus: false });
        expect(plain.find("input").attributes("autofocus")).toBeUndefined();
    });

    it("shows the keyboard hint footer only in the popover variant", async () => {
        const popover = await mountPicker({ variant: "popover" });
        expect(popover.text()).toContain("Esc to close");

        const sheet = await mountPicker({ variant: "sheet" });
        expect(sheet.text()).not.toContain("Esc to close");
    });
});
