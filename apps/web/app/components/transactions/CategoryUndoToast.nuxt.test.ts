import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mockNuxtImport, mountSuspended } from "@nuxt/test-utils/runtime";
import { defineComponent, h } from "vue";
import type { VueWrapper } from "@vue/test-utils";
import type { ToastMessageOptions } from "primevue/toast";
import { useToast } from "primevue/usetoast";
import CategoryUndoToast from "./CategoryUndoToast.vue";
import { CATEGORY_UNDO_GROUP, type CategoryUndo } from "../../utils/categoryUndoToast";

const mutation = vi.hoisted(() => ({ mutateAsync: vi.fn() }));

mockNuxtImport("useUpdateTransactionMutation", () => () => mutation);

const mounted: VueWrapper[] = [];

// Mounts the undo toast beside a host that injects the app's real toast service, so messages go through the same add
// path showCategoryUndoToast uses.
async function mountToast() {
    let toast!: ReturnType<typeof useToast>;
    const Host = defineComponent({
        setup() {
            toast = useToast();
            return () => h(CategoryUndoToast);
        },
    });
    const wrapper = await mountSuspended(Host);
    mounted.push(wrapper);
    return toast;
}

// The toast renders into a teleport on document.body, outside the wrapper.
const toastText = () => document.body.textContent ?? "";
const undoButton = () =>
    [...document.querySelectorAll("button")].find((button) => button.textContent?.trim() === "Undo");

const addUndo = (toast: ReturnType<typeof useToast>, undo: CategoryUndo) => {
    const message: ToastMessageOptions & { data: CategoryUndo } = {
        group: CATEGORY_UNDO_GROUP,
        severity: "success",
        summary: "Category cleared",
        detail: "Coffee shop",
        life: 60000,
        data: undo,
    };
    toast.add(message);
};

afterEach(() => {
    mounted.splice(0).forEach((wrapper) => wrapper.unmount());
    vi.restoreAllMocks();
});

beforeEach(() => {
    mutation.mutateAsync.mockReset();
    mutation.mutateAsync.mockResolvedValue({});
});

describe("CategoryUndoToast", () => {
    it("restores the row's previous category and clears the undo group on Undo", async () => {
        const toast = await mountToast();
        const removeGroup = vi.spyOn(toast, "removeGroup");
        addUndo(toast, { transactionId: "t1", previousCategoryId: "cat-coffee" });
        await vi.waitFor(() => expect(toastText()).toContain("Category cleared"));

        undoButton()!.click();

        expect(removeGroup).toHaveBeenCalledWith(CATEGORY_UNDO_GROUP);
        expect(mutation.mutateAsync).toHaveBeenCalledWith({ id: "t1", data: { categoryId: "cat-coffee" } });
    });

    it("sends a null category when the row had none before the change", async () => {
        const toast = await mountToast();
        addUndo(toast, { transactionId: "t1", previousCategoryId: null });
        await vi.waitFor(() => expect(toastText()).toContain("Category cleared"));

        undoButton()!.click();

        expect(mutation.mutateAsync).toHaveBeenCalledWith({ id: "t1", data: { categoryId: null } });
    });

    it("shows a Couldn't undo error when the restore fails", async () => {
        mutation.mutateAsync.mockRejectedValue(new Error("Network down"));
        const toast = await mountToast();
        const add = vi.spyOn(toast, "add");
        addUndo(toast, { transactionId: "t1", previousCategoryId: null });
        await vi.waitFor(() => expect(toastText()).toContain("Category cleared"));

        undoButton()!.click();

        await vi.waitFor(() =>
            expect(add).toHaveBeenLastCalledWith(
                expect.objectContaining({ severity: "error", summary: "Couldn't undo" }),
            ),
        );
    });
});
