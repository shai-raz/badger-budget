import { beforeEach, describe, expect, it, vi } from "vitest";
import { defaultCategoryIcon } from "@badger/shared-data";
import type { ITransactionResponse } from "@badger/types";
import { NEW_CATEGORY_PALETTE } from "../../utils/pendingCategory";
import { CATEGORY_UNDO_GROUP } from "../../utils/categoryUndoToast";
import { useCategoryQuickChange } from "./useCategoryQuickChange";

const mocks = vi.hoisted(() => ({
    updateAsync: vi.fn(),
    createAsync: vi.fn(),
    toast: { add: vi.fn(), removeGroup: vi.fn() },
    categories: [] as { id: string; name: string; color: string }[],
}));

vi.mock("./useUpdateTransaction.mutation", () => ({
    useUpdateTransactionMutation: () => ({ mutateAsync: mocks.updateAsync }),
}));
vi.mock("../categories/useCreateCategory.mutation", () => ({
    useCreateCategoryMutation: () => ({ mutateAsync: mocks.createAsync }),
}));
vi.mock("primevue/usetoast", () => ({ useToast: () => mocks.toast }));
vi.mock("@tanstack/vue-query", () => ({
    useQueryClient: () => ({ getQueryData: () => mocks.categories }),
}));

const tx = {
    id: "t1",
    description: "Corner shop",
    categoryId: "A",
} as unknown as ITransactionResponse;

const uncategorised = { ...tx, categoryId: null } as unknown as ITransactionResponse;

beforeEach(() => {
    vi.clearAllMocks();
    mocks.updateAsync.mockResolvedValue({});
    mocks.createAsync.mockImplementation(async (data: { name: string; color: string; icon: string }) => ({
        id: "new-cat",
        ...data,
    }));
    mocks.categories = [
        { id: "A", name: "Groceries", color: "#EF4444" },
        { id: "B", name: "Dining", color: "#3B82F6" },
    ];
});

const addedToast = () => mocks.toast.add.mock.calls.map(([message]) => message);

describe("useCategoryQuickChange.pick", () => {
    it("patches the transaction with the new category and offers Undo back to the previous one", async () => {
        await useCategoryQuickChange().pick(tx, "B");

        expect(mocks.updateAsync).toHaveBeenCalledWith({ id: "t1", data: { categoryId: "B" } });
        expect(mocks.toast.removeGroup).toHaveBeenCalledWith(CATEGORY_UNDO_GROUP);
        expect(mocks.toast.add).toHaveBeenCalledWith(
            expect.objectContaining({
                group: CATEGORY_UNDO_GROUP,
                summary: "Moved to Dining",
                detail: "Corner shop",
                data: { transactionId: "t1", previousCategoryId: "A" },
            }),
        );
    });

    it("clearing the category shows 'Category cleared' and undo restores the previous id", async () => {
        await useCategoryQuickChange().pick(tx, null);

        expect(mocks.updateAsync).toHaveBeenCalledWith({ id: "t1", data: { categoryId: null } });
        expect(mocks.toast.add).toHaveBeenCalledWith(
            expect.objectContaining({
                summary: "Category cleared",
                data: { transactionId: "t1", previousCategoryId: "A" },
            }),
        );
    });

    it("records a null previous id for an uncategorised row", async () => {
        await useCategoryQuickChange().pick(uncategorised, "B");

        expect(mocks.toast.add).toHaveBeenCalledWith(
            expect.objectContaining({ data: { transactionId: "t1", previousCategoryId: null } }),
        );
    });

    it("does nothing when the same category is picked again", async () => {
        await useCategoryQuickChange().pick(tx, "A");

        expect(mocks.updateAsync).not.toHaveBeenCalled();
        expect(mocks.toast.add).not.toHaveBeenCalled();
    });

    it("shows an error toast and no Undo when the update is rejected", async () => {
        mocks.updateAsync.mockRejectedValue(new Error("network down"));

        await useCategoryQuickChange().pick(tx, "B");

        expect(addedToast()).toEqual([
            expect.objectContaining({ severity: "error", summary: "Couldn't change the category" }),
        ]);
        expect(addedToast().some((m) => m.group === CATEGORY_UNDO_GROUP)).toBe(false);
    });
});

describe("useCategoryQuickChange.create", () => {
    it("creates the category with a palette colour and the suggested icon, then assigns it", async () => {
        await useCategoryQuickChange().create(tx, "Foo");

        const dto = mocks.createAsync.mock.calls[0]?.[0];
        expect(dto).toEqual({
            name: "Foo",
            color: expect.any(String),
            icon: defaultCategoryIcon("Foo"),
        });
        expect(NEW_CATEGORY_PALETTE).toContain(dto.color);
        expect(mocks.updateAsync).toHaveBeenCalledWith({ id: "t1", data: { categoryId: "new-cat" } });
        expect(mocks.toast.add).toHaveBeenCalledWith(
            expect.objectContaining({
                summary: "Moved to Foo",
                data: { transactionId: "t1", previousCategoryId: "A" },
            }),
        );
    });

    it("shows an error toast and does not update when the create is rejected", async () => {
        mocks.createAsync.mockRejectedValue(new Error("duplicate"));

        await useCategoryQuickChange().create(tx, "Foo");

        expect(mocks.updateAsync).not.toHaveBeenCalled();
        expect(addedToast()).toEqual([
            expect.objectContaining({ severity: "error", summary: "Couldn't create the category" }),
        ]);
    });
});
