import type { ToastMessageOptions } from "primevue/toast";
import type { ToastServiceMethods } from "primevue/toastservice";

export const CATEGORY_UNDO_GROUP = "category-undo";

export interface CategoryUndo {
    transactionId: string;
    previousCategoryId: string | null;
}

export function categoryUndoSummary(categoryName: string | null): string {
    return categoryName ? `Moved to ${categoryName}` : "Category cleared";
}

/** Shows the "Moved to <category>" toast with an Undo action (rendered by CategoryUndoToast). */
export function showCategoryUndoToast(
    toast: ToastServiceMethods,
    args: { categoryName: string | null; description: string; undo: CategoryUndo },
) {
    // One undo at a time: a newer change replaces the previous undo offer.
    toast.removeGroup(CATEGORY_UNDO_GROUP);
    toast.add({
        group: CATEGORY_UNDO_GROUP,
        severity: "success",
        summary: categoryUndoSummary(args.categoryName),
        detail: args.description,
        data: args.undo,
        life: 6000,
    } as ToastMessageOptions & { data: CategoryUndo });
}
