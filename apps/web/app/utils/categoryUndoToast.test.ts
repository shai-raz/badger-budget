import { describe, expect, it, vi } from "vitest";
import type { ToastServiceMethods } from "primevue/toastservice";
import { CATEGORY_UNDO_GROUP, categoryUndoSummary, showCategoryUndoToast } from "./categoryUndoToast";

describe("categoryUndoSummary", () => {
    it("names the category the transaction moved to", () => {
        expect(categoryUndoSummary("Groceries")).toBe("Moved to Groceries");
    });

    it("says the category was cleared when there is none", () => {
        expect(categoryUndoSummary(null)).toBe("Category cleared");
    });
});

describe("showCategoryUndoToast", () => {
    it("removes the previous undo toast before adding the new one", () => {
        const calls: string[] = [];
        const toast = {
            add: vi.fn(() => calls.push("add")),
            removeGroup: vi.fn(() => calls.push("removeGroup")),
        };
        const undo = { transactionId: "tx-1", previousCategoryId: "cat-old" };

        showCategoryUndoToast(toast as unknown as ToastServiceMethods, {
            categoryName: "Groceries",
            description: "Coffee beans",
            undo,
        });

        expect(toast.removeGroup).toHaveBeenCalledWith(CATEGORY_UNDO_GROUP);
        expect(calls).toEqual(["removeGroup", "add"]);
        expect(toast.add).toHaveBeenCalledTimes(1);
        expect(toast.add).toHaveBeenCalledWith(
            expect.objectContaining({
                group: "category-undo",
                severity: "success",
                summary: "Moved to Groceries",
                detail: "Coffee beans",
                data: undo,
                life: 6000,
            }),
        );
    });

    it("uses the cleared summary when the category is removed", () => {
        const toast = { add: vi.fn(), removeGroup: vi.fn() };

        showCategoryUndoToast(toast as unknown as ToastServiceMethods, {
            categoryName: null,
            description: "Coffee beans",
            undo: { transactionId: "tx-1", previousCategoryId: "cat-old" },
        });

        expect(toast.add).toHaveBeenCalledWith(expect.objectContaining({ summary: "Category cleared" }));
    });
});
