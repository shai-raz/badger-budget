<script setup lang="ts">
import { useToast } from "primevue/usetoast";
import { CATEGORY_UNDO_GROUP, type CategoryUndo } from "../../utils/categoryUndoToast";

const toast = useToast();
const updateTransaction = useUpdateTransactionMutation();

const toastBreakpoints = {
    [BELOW_MD]: { width: "calc(100vw - 2rem)", left: "1rem", right: "1rem" },
};

const undo = async (data: CategoryUndo) => {
    toast.removeGroup(CATEGORY_UNDO_GROUP);
    try {
        await updateTransaction.mutateAsync({
            id: data.transactionId,
            data: { categoryId: data.previousCategoryId },
        });
    } catch (e) {
        toast.add({
            severity: "error",
            summary: "Couldn't undo",
            detail: getApiErrorMessage(e, "Please try again."),
            life: 5000,
        });
    }
};
</script>

<template>
    <Toast
        :group="CATEGORY_UNDO_GROUP"
        :breakpoints="toastBreakpoints"
    >
        <template #message="{ message }">
            <div class="flex min-w-0 flex-1 items-start gap-2">
                <i
                    class="pi pi-check p-toast-message-icon"
                    aria-hidden="true"
                />
                <div class="flex min-w-0 flex-1 flex-col items-start gap-2">
                    <span class="p-toast-summary">{{ message.summary }}</span>
                    <span
                        v-if="message.detail"
                        class="p-toast-detail"
                        >{{ message.detail }}</span
                    >
                    <Button
                        label="Undo"
                        severity="secondary"
                        outlined
                        size="small"
                        @click="undo(message.data as CategoryUndo)"
                    />
                </div>
            </div>
        </template>
    </Toast>
</template>
