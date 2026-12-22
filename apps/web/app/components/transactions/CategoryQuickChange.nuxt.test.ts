import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mockNuxtImport, mountSuspended } from "@nuxt/test-utils/runtime";
import { defineComponent, h, nextTick, ref } from "vue";
import type { ITransactionResponse } from "@badger/types";
import CategoryQuickChange from "./CategoryQuickChange.vue";

// Toggled per test to cover the md+ popover and the below-md sheet; the quick-change composable is mocked so the
// host's own open/close/pick logic is what runs.
const state = vi.hoisted(() => ({
    desktop: true,
    pick: vi.fn(async () => {}),
    create: vi.fn(async () => {}),
    // Recorded by the Popover stub: each show's anchor, and how many times the host asked it to hide.
    popoverShows: [] as (HTMLElement | null | undefined)[],
    // The event's currentTarget as read at each show: the browser clears it once the click has dispatched.
    popoverShowEventTargets: [] as (EventTarget | null | undefined)[],
    popoverHides: 0,
}));

mockNuxtImport("useIsDesktop", () => () => ref(state.desktop));
// The host imports this composable by path, so it is mocked by path too.
vi.mock("../../composables/transactions/useCategoryQuickChange", () => ({
    useCategoryQuickChange: () => ({ pick: state.pick, create: state.create }),
}));

// Mimics PrimeVue's Popover at the seams the host uses: show() opens with the given anchor, hide() emits `hide` on
// the next tick (after the leave transition in the real component, which runs before a queued re-anchor).
const PopoverStub = defineComponent({
    emits: ["show", "hide"],
    setup(_, { emit, slots, expose }) {
        expose({
            show: (event: Event, target?: HTMLElement | null) => {
                state.popoverShows.push(target);
                state.popoverShowEventTargets.push(event.currentTarget);
                emit("show");
            },
            hide: () => {
                state.popoverHides += 1;
                void nextTick(() => emit("hide"));
            },
        });
        return () => h("div", { "data-popover": "" }, slots.default?.());
    },
});

// The picker is covered by its own tests; here it only exposes the events the host listens to.
const PickerStub = defineComponent({
    props: ["selectedId", "keepId", "creatable", "clearable", "autofocus", "variant"],
    emits: ["select", "clear", "create", "close"],
    setup(_, { emit }) {
        return () =>
            h("div", { "data-picker": "" }, [
                h(
                    "button",
                    { type: "button", "data-action": "select", onClick: () => emit("select", "cat-b") },
                    "Pick",
                ),
                h(
                    "button",
                    { type: "button", "data-action": "create", onClick: () => emit("create", "Travel") },
                    "Create",
                ),
                h("button", { type: "button", "data-action": "close", onClick: () => emit("close") }, "Close"),
            ]);
    },
});

// Synthetic transactions only.
const transaction = (id: string, description: string) =>
    ({ id, description, categoryId: null, category: null }) as unknown as ITransactionResponse;
const txA = transaction("tx-a", "Coffee shop");
const txB = transaction("tx-b", "Bookshop");

// The anchor is a real element in the document so focus can move to it.
const anchors: HTMLElement[] = [];
const makeAnchor = (label: string) => {
    const button = document.createElement("button");
    button.textContent = label;
    document.body.appendChild(button);
    anchors.push(button);
    return button;
};
const eventFrom = (anchor: HTMLElement) => ({ currentTarget: anchor }) as unknown as Event;

const mounted: { unmount: () => void }[] = [];

const mountHost = async () => {
    const wrapper = await mountSuspended(CategoryQuickChange, {
        global: {
            stubs: {
                transition: false,
                Popover: PopoverStub,
                CategoriesCategoryPicker: PickerStub,
            },
        },
    });
    mounted.push(wrapper);
    return wrapper;
};

type Host = Awaited<ReturnType<typeof mountHost>>;

// The sheet teleports to <body>, so it is read from the document.
const sheet = () => document.body.querySelector<HTMLElement>("[data-bottom-sheet]");
// The popover renders inside the wrapper; the sheet teleports to <body>.
const pickerAction = (wrapper: Host, action: string) => {
    const scope: ParentNode = sheet() ?? wrapper.element;
    const button = scope.querySelector<HTMLButtonElement>(`[data-picker] [data-action="${action}"]`);
    if (!button) throw new Error(`no picker action ${action}`);
    return button;
};

const settle = async () => {
    await nextTick();
    await nextTick();
};

describe("CategoryQuickChange", () => {
    beforeEach(() => {
        state.desktop = true;
        state.popoverShows = [];
        state.popoverShowEventTargets = [];
        state.popoverHides = 0;
        state.pick.mockClear();
        state.create.mockClear();
    });

    afterEach(() => {
        mounted.splice(0).forEach((wrapper) => wrapper.unmount());
        anchors.splice(0).forEach((anchor) => anchor.remove());
    });

    describe("desktop (md+)", () => {
        it("opens the popover anchored to the row's avatar for that transaction", async () => {
            const wrapper = await mountHost();
            const anchor = makeAnchor("A");

            wrapper.vm.open(eventFrom(anchor), txA);
            await settle();

            expect(state.popoverShows).toEqual([anchor]);
            expect(wrapper.vm.activeTransactionId).toBe("tx-a");
            expect(sheet()).toBeNull();
        });

        it("closes the popover when the same row's avatar is clicked again", async () => {
            const wrapper = await mountHost();
            const anchor = makeAnchor("A");

            wrapper.vm.open(eventFrom(anchor), txA);
            await settle();
            wrapper.vm.open(eventFrom(anchor), txA);
            await settle();

            expect(state.popoverHides).toBe(1);
            expect(state.popoverShows).toHaveLength(1);
            expect(wrapper.vm.activeTransactionId).toBeNull();
        });

        it("re-anchors to another row while open and stays open for that row", async () => {
            const wrapper = await mountHost();
            const anchorA = makeAnchor("A");
            const anchorB = makeAnchor("B");

            wrapper.vm.open(eventFrom(anchorA), txA);
            await settle();
            // Like the browser, clear currentTarget once the click has dispatched, i.e. as soon as open() returns.
            const clickB = { currentTarget: anchorB as EventTarget | null };
            wrapper.vm.open(clickB as unknown as Event, txB);
            clickB.currentTarget = null;
            await settle();

            // The stale hide from the previous row must not close the popover that now belongs to row B.
            expect(state.popoverShows).toEqual([anchorA, anchorB]);
            // The deferred show must not reuse the cleared click event, or PrimeVue reads the click as outside.
            expect(state.popoverShowEventTargets).toEqual([anchorA, anchorB]);
            expect(wrapper.vm.activeTransactionId).toBe("tx-b");
            await settle();
            expect(wrapper.vm.activeTransactionId).toBe("tx-b");
        });

        it("passes the row captured at open to pick, after the picker has closed", async () => {
            const wrapper = await mountHost();
            const anchor = makeAnchor("A");

            wrapper.vm.open(eventFrom(anchor), txA);
            await settle();
            pickerAction(wrapper, "select").click();
            await settle();

            expect(state.popoverHides).toBe(1);
            expect(state.pick).toHaveBeenCalledWith(txA, "cat-b");
            expect(wrapper.vm.activeTransactionId).toBeNull();
        });

        it("creates a category from the row and closes the popover", async () => {
            const wrapper = await mountHost();
            const anchor = makeAnchor("A");

            wrapper.vm.open(eventFrom(anchor), txA);
            await settle();
            pickerAction(wrapper, "create").click();
            await settle();

            expect(state.popoverHides).toBe(1);
            expect(state.create).toHaveBeenCalledWith(txA, "Travel");
        });

        it("hands focus back to the avatar after an outside close", async () => {
            const wrapper = await mountHost();
            const anchor = makeAnchor("A");

            wrapper.vm.open(eventFrom(anchor), txA);
            await settle();
            // Focus has fallen to <body>, as after a click on the popover's padding.
            (document.activeElement as HTMLElement | null)?.blur();
            wrapper.findComponent(PopoverStub).vm.$emit("hide");
            await settle();

            expect(wrapper.vm.activeTransactionId).toBeNull();
            expect(document.activeElement).toBe(anchor);
        });
    });

    describe("below md", () => {
        beforeEach(() => {
            state.desktop = false;
        });

        it("opens the bottom sheet for the row instead of the popover", async () => {
            const wrapper = await mountHost();
            const anchor = makeAnchor("A");

            wrapper.vm.open(eventFrom(anchor), txA);
            await settle();

            expect(sheet()).not.toBeNull();
            expect(state.popoverShows).toHaveLength(0);
            expect(wrapper.vm.activeTransactionId).toBe("tx-a");
        });

        it("passes the row captured at open to pick and closes the sheet", async () => {
            const wrapper = await mountHost();
            const anchor = makeAnchor("A");

            wrapper.vm.open(eventFrom(anchor), txA);
            await settle();
            pickerAction(wrapper, "select").click();
            await settle();

            expect(state.pick).toHaveBeenCalledWith(txA, "cat-b");
            expect(wrapper.vm.activeTransactionId).toBeNull();
        });

        it("focuses the avatar once the sheet closes", async () => {
            const wrapper = await mountHost();
            const anchor = makeAnchor("A");

            wrapper.vm.open(eventFrom(anchor), txA);
            await settle();
            pickerAction(wrapper, "close").click();
            await settle();

            expect(wrapper.vm.activeTransactionId).toBeNull();
            expect(document.activeElement).toBe(anchor);
        });
    });
});
