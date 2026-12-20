import { useQueryClient } from "@tanstack/vue-query";
import { useToast } from "primevue/usetoast";
import type { Category, ITransactionResponse } from "@badger/types";
import { useUpdateTransactionMutation } from "./useUpdateTransaction.mutation";
import { useCreateCategoryMutation } from "../categories/useCreateCategory.mutation";
import { nextPendingCategory } from "../../utils/pendingCategory";
import { showCategoryUndoToast } from "../../utils/categoryUndoToast";
import { getApiErrorMessage } from "../../utils/apiError";

/**
 * One-click category change from a transaction list row: the optimistic PATCH, the "Moved to X" undo toast, and
 * create-from-row. The row's avatar and picker host call this; it owns no UI state.
 */
export function useCategoryQuickChange() {
    const toast = useToast();
    const queryClient = useQueryClient();
    const update = useUpdateTransactionMutation();
    const createCategory = useCreateCategoryMutation();

    const cachedCategories = () => queryClient.getQueryData<Category[]>(["categories"]) ?? [];

    const showError = (summary: string, error: unknown) => {
        toast.add({
            severity: "error",
            summary,
            detail: getApiErrorMessage(error, "Please try again."),
            life: 5000,
        });
    };

    /** PATCHes the row (the mutation's onError rolls the optimistic swap back) and offers Undo. */
    const apply = async (tx: ITransactionResponse, categoryId: string | null, categoryName: string | null) => {
        const previousCategoryId = tx.categoryId ?? null;
        await update.mutateAsync({ id: tx.id, data: { categoryId } });
        showCategoryUndoToast(toast, {
            categoryName,
            description: tx.description,
            undo: { transactionId: tx.id, previousCategoryId },
        });
    };

    const pick = async (tx: ITransactionResponse, categoryId: string | null): Promise<void> => {
        if (categoryId === (tx.categoryId ?? null)) return;
        const categoryName = categoryId ? (cachedCategories().find((c) => c.id === categoryId)?.name ?? null) : null;
        try {
            await apply(tx, categoryId, categoryName);
        } catch (e) {
            showError("Couldn't change the category", e);
        }
    };

    const create = async (tx: ITransactionResponse, name: string): Promise<void> => {
        const pending = nextPendingCategory(
            null,
            name,
            cachedCategories().map((c) => c.color),
        );
        let created: Category;
        try {
            created = await createCategory.mutateAsync({
                name: pending.name,
                color: pending.color,
                icon: pending.icon,
            });
        } catch (e) {
            showError("Couldn't create the category", e);
            return;
        }
        try {
            await apply(tx, created.id, created.name);
        } catch (e) {
            showError("Couldn't change the category", e);
        }
    };

    return { pick, create };
}
