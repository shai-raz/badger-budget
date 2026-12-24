import { beforeEach, describe, expect, it, vi } from "vitest";
import { mountSuspended } from "@nuxt/test-utils/runtime";
import { useNuxtApp } from "#app";
import { defineComponent, h, ref } from "vue";
import { flushPromises } from "@vue/test-utils";
import TransactionPage from "./[id].vue";

const confirm = vi.hoisted(() => ({ require: vi.fn((opts: { accept: () => unknown }) => opts.accept()) }));
const deleteMutation = vi.hoisted(() => ({ mutateAsync: vi.fn() }));
const transaction = vi.hoisted(() => ({
    value: {
        id: "tx-1",
        description: "Groceries",
        additionalDescription: null,
        amount: 42,
        currency: { id: "cur-1", code: "ILS" },
        originalAmount: null,
        originalCurrency: null,
        type: "expense",
        paymentType: "regular",
        transactionDate: "2026-03-01T00:00:00.000Z",
        account: { id: "acc-1", name: "Checking", accountNumber: "1234" },
        category: null,
        counterpart: null,
        counterpartOf: null,
        counterpartOfId: null,
        externalId: null,
        hidden: false,
        notes: null,
        originalCategory: null,
        applicableBudgets: [],
    },
}));

vi.mock("primevue/useconfirm", () => ({ useConfirm: () => confirm }));
vi.mock("../../composables/transactions/useTransactions", async (importOriginal) => {
    const actual = await importOriginal<typeof import("../../composables/transactions/useTransactions")>();
    return {
        ...actual,
        useGetTransaction: () => ({ data: ref(transaction.value), isLoading: ref(false), error: ref(null) }),
        useDeleteTransaction: () => deleteMutation,
    };
});
vi.mock("../../composables/currencies/useCurrencies", () => ({
    useGetCurrencies: () => ({ data: ref([]) }),
}));
vi.mock("../../composables/transactions/useTransferActions", async (importOriginal) => {
    const actual = await importOriginal<typeof import("../../composables/transactions/useTransferActions")>();
    return { ...actual, useTransferActions: () => ({ menuItems: ref([]) }) };
});
vi.mock("../../composables/transactions/useReimbursementPicker", () => ({
    useReimbursementPicker: () => ({ open: vi.fn() }),
}));
vi.mock("../../composables/useRuleEditorDialog", () => ({
    useRuleEditorDialog: () => ({ openFromTransaction: vi.fn() }),
}));

// The header is stubbed to expose its overflow menu, where Delete lives. Everything else on the page is stubbed out.
const HeaderStub = defineComponent({
    props: { overflowItems: { type: Array, default: () => [] } },
    setup(props) {
        return () =>
            h(
                "button",
                {
                    type: "button",
                    onClick: () => {
                        const del = (props.overflowItems as { label?: string; command?: () => void }[]).find(
                            (item) => item.label === "Delete",
                        );
                        del?.command?.();
                    },
                },
                "Delete",
            );
    },
});

const mountPage = () =>
    mountSuspended(TransactionPage, {
        route: "/transactions/tx-1",
        global: {
            stubs: {
                LayoutPageHeader: HeaderStub,
                EditTransactionDialog: true,
                MarkCardPayoff: true,
                ReimbursementsBand: true,
                TransactionsAttachmentsCard: true,
            },
        },
    });

// Sets the browser's back entry, the way Vue Router records the previous route.
const setBackEntry = (path: string) => window.history.replaceState({ back: path }, "");

const deleteButton = (wrapper: Awaited<ReturnType<typeof mountPage>>) =>
    wrapper.findAll("button").find((b) => b.text() === "Delete");

beforeEach(() => {
    vi.clearAllMocks();
    deleteMutation.mutateAsync.mockResolvedValue(undefined);
    useNuxtApp().$queryClient.clear();
    window.history.replaceState({}, "");
});

describe("transaction page delete", () => {
    it("returns through history when the previous entry is the sync dialog", async () => {
        const router = useNuxtApp().$router;
        const back = vi.spyOn(router, "back").mockImplementation(() => {});
        const push = vi.spyOn(router, "push").mockResolvedValue(undefined as never);
        const wrapper = await mountPage();
        await flushPromises();
        setBackEntry("/bank-connections/history?sync=run-1");
        expect(deleteButton(wrapper)).toBeDefined();

        await deleteButton(wrapper)?.trigger("click");

        await vi.waitFor(() => expect(back).toHaveBeenCalledTimes(1));
        expect(deleteMutation.mutateAsync).toHaveBeenCalledTimes(1);
        expect(push).not.toHaveBeenCalled();
        wrapper.unmount();
    });

    it("returns through history when the previous entry is the transactions list", async () => {
        const router = useNuxtApp().$router;
        const back = vi.spyOn(router, "back").mockImplementation(() => {});
        const push = vi.spyOn(router, "push").mockResolvedValue(undefined as never);
        const wrapper = await mountPage();
        await flushPromises();
        setBackEntry("/transactions?from=2026-07");
        expect(deleteButton(wrapper)).toBeDefined();

        await deleteButton(wrapper)?.trigger("click");

        await vi.waitFor(() => expect(back).toHaveBeenCalledTimes(1));
        expect(push).not.toHaveBeenCalled();
        wrapper.unmount();
    });

    it("pushes /transactions when the previous entry is unrelated", async () => {
        const router = useNuxtApp().$router;
        const back = vi.spyOn(router, "back").mockImplementation(() => {});
        const push = vi.spyOn(router, "push").mockResolvedValue(undefined as never);
        const wrapper = await mountPage();
        await flushPromises();
        setBackEntry("/reports");
        expect(deleteButton(wrapper)).toBeDefined();

        await deleteButton(wrapper)?.trigger("click");

        await vi.waitFor(() => expect(push).toHaveBeenCalledWith("/transactions"));
        expect(back).not.toHaveBeenCalled();
        wrapper.unmount();
    });
});
