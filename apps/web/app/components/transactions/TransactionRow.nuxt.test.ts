import { describe, expect, it } from "vitest";
import { mountSuspended } from "@nuxt/test-utils/runtime";
import type { ITransactionResponse } from "@badger/types";
import TransactionRow from "./TransactionRow.vue";

// A synthetic expense row; only the fields the row reads are filled in.
const transaction = (overrides: Partial<ITransactionResponse> = {}): ITransactionResponse =>
    ({
        id: "tx-1",
        userId: "user-1",
        accountId: "acc-1",
        type: "expense",
        hidden: false,
        transferDirection: null,
        amount: -12.5,
        currencyId: "cur-1",
        originalAmount: null,
        originalCurrencyId: null,
        description: "Coffee shop",
        transactionDate: new Date("2026-03-04T00:00:00.000Z"),
        additionalDescription: null,
        notes: null,
        originalCategory: null,
        externalId: null,
        paymentType: null,
        postedDate: null,
        budgetId: null,
        categoryId: "cat-1",
        createdAt: new Date("2026-03-04T00:00:00.000Z"),
        updatedAt: new Date("2026-03-04T00:00:00.000Z"),
        deletedAt: null,
        account: { id: "acc-1", name: "Checking" },
        currency: { id: "cur-1", code: "USD" },
        originalCurrency: null,
        category: { id: "cat-1", name: "Coffee", color: "#10b981", icon: "coffee" },
        budget: null,
        attachmentCount: 0,
        counterpartOfId: null,
        counterpart: null,
        counterpartOf: null,
        reimbursement: null,
        ...overrides,
    }) as unknown as ITransactionResponse;

const mountRow = (props: Record<string, unknown>, tx = transaction()) =>
    mountSuspended(TransactionRow, { props: { transaction: tx, ...props } });

const CHANGE_CATEGORY = 'button[aria-label^="Change category"]';

describe("TransactionRow category quick change", () => {
    it("keeps the plain avatar without quickCategory", async () => {
        const wrapper = await mountRow({});

        expect(wrapper.find(CHANGE_CATEGORY).exists()).toBe(false);
    });

    it("renders the avatar as a labelled button with quickCategory", async () => {
        const wrapper = await mountRow({ quickCategory: true });

        const button = wrapper.find(CHANGE_CATEGORY);
        expect(button.exists()).toBe(true);
        expect(button.attributes("aria-label")).toBe("Change category: Coffee");
        expect(button.attributes("aria-haspopup")).toBe("dialog");
    });

    it("emits categoryClick and not the row click when the avatar is clicked", async () => {
        const wrapper = await mountRow({ quickCategory: true, clickable: true });

        await wrapper.find(CHANGE_CATEGORY).trigger("click");

        expect(wrapper.emitted("categoryClick")).toHaveLength(1);
        const [payload] = wrapper.emitted("categoryClick")![0] as [{ transaction: ITransactionResponse }];
        expect(payload.transaction.id).toBe("tx-1");
        expect(wrapper.emitted("click")).toBeUndefined();
    });

    it("does not emit the row click when Enter is pressed on the avatar", async () => {
        const wrapper = await mountRow({ quickCategory: true, clickable: true });

        await wrapper.find(CHANGE_CATEGORY).trigger("keydown", { key: "Enter" });

        expect(wrapper.emitted("click")).toBeUndefined();
    });

    it("renders no avatar button on a transfer mirror row", async () => {
        const mirror = transaction({
            type: "transfer",
            transferDirection: "in",
            counterpartOfId: "src-1",
            counterpartOf: {
                id: "src-1",
                description: "Savings",
                accountName: "Savings",
            } as unknown as ITransactionResponse["counterpartOf"],
        });

        const wrapper = await mountRow({ quickCategory: true }, mirror);

        expect(wrapper.find(CHANGE_CATEGORY).exists()).toBe(false);
    });

    it("renders the avatar button on a transfer source row", async () => {
        const source = transaction({ type: "transfer", transferDirection: "out", counterpartOfId: null });

        const wrapper = await mountRow({ quickCategory: true }, source);

        expect(wrapper.find(CHANGE_CATEGORY).exists()).toBe(true);
    });

    it("marks the avatar expanded while its picker is open", async () => {
        const wrapper = await mountRow({ quickCategory: true, categoryPickerOpen: true });

        expect(wrapper.find(CHANGE_CATEGORY).attributes("aria-expanded")).toBe("true");
    });
});
