import { afterEach, describe, expect, it } from "vitest";
import { mountSuspended } from "@nuxt/test-utils/runtime";
import { h } from "vue";
import type { ITransactionResponse } from "@badger/types";
import ListRows from "./ListRows.vue";

// The list teleports its action menu to <body>, so every mounted list is unmounted after its test.
const mounted: { unmount: () => void }[] = [];

// A synthetic expense row with an unlocked category, the only fields the row reads.
const categorisedRow = {
    id: "tx-1",
    type: "expense",
    hidden: false,
    transferDirection: null,
    amount: -12.5,
    description: "Coffee shop",
    transactionDate: new Date("2026-03-04T00:00:00.000Z"),
    additionalDescription: null,
    categoryId: "cat-1",
    category: { id: "cat-1", name: "Coffee", color: "#10b981", icon: "coffee" },
    account: { id: "acc-1", name: "Checking" },
    currency: { id: "cur-1", code: "USD" },
    counterpartOfId: null,
    counterpart: null,
    counterpartOf: null,
    reimbursement: null,
} as unknown as ITransactionResponse;

const mountListRows = async (total: number, transactions: ITransactionResponse[] = []) => {
    const wrapper = await mountSuspended(ListRows, {
        props: { transactions, hasMore: false, isLoadingMore: false, total },
        slots: { "header-actions": () => h("span", { class: "sort-stub" }, "Sort · Newest") },
    });
    mounted.push(wrapper);
    return wrapper;
};

describe("ListRows header", () => {
    afterEach(() => {
        mounted.splice(0).forEach((wrapper) => wrapper.unmount());
    });

    it("shows the singular count for one transaction", async () => {
        const wrapper = await mountListRows(1);

        expect(wrapper.text()).toContain("1 transaction");
        expect(wrapper.text()).not.toContain("1 transactions");
    });

    it("shows the plural count for many transactions", async () => {
        const wrapper = await mountListRows(3);

        expect(wrapper.text()).toContain("3 transactions");
    });

    it("renders the header-actions slot beside the count", async () => {
        const wrapper = await mountListRows(3);

        expect(wrapper.find(".sort-stub").text()).toBe("Sort · Newest");
    });
});

describe("ListRows category quick change", () => {
    afterEach(() => {
        mounted.splice(0).forEach((wrapper) => wrapper.unmount());
    });

    it("renders each row's avatar as a Change category button", async () => {
        const wrapper = await mountListRows(1, [categorisedRow]);

        expect(wrapper.find('button[aria-label^="Change category"]').exists()).toBe(true);
    });
});
