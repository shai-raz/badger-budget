import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mountSuspended } from "@nuxt/test-utils/runtime";
import { useNuxtApp } from "#app";
import { flushPromises, type VueWrapper } from "@vue/test-utils";
import { nextTick } from "vue";
import type { ISyncImportedTransaction } from "@badger/types";
import SyncImportedList from "./SyncImportedList.vue";
import { formatCurrency } from "../../utils/currency";

const api = vi.hoisted(() => ({
    getSyncImportedTransactions: vi.fn(),
}));

vi.mock("../../composables/useApiClient", () => ({ useApiClient: () => api }));

const SYNC_STARTED_AT = new Date("2026-12-23T10:00:00Z");

const imported = (overrides: Partial<ISyncImportedTransaction>): ISyncImportedTransaction => ({
    id: "t-1",
    description: "Coffee shop",
    transactionDate: new Date("2026-12-22T00:00:00Z"),
    amount: 12.5,
    currencyCode: "ILS",
    type: "expense",
    transferDirection: null,
    deleted: false,
    ...overrides,
});

const transactions: ISyncImportedTransaction[] = [
    imported({ id: "t-1", description: "Coffee shop", amount: 12.5, type: "expense" }),
    imported({
        id: "t-2",
        description: "Salary",
        amount: 9000,
        type: "income",
        transactionDate: new Date("2026-12-01T00:00:00Z"),
    }),
    imported({ id: "t-3", description: "Old rent", amount: 4000, type: "expense", deleted: true }),
];

const mounted: VueWrapper[] = [];

async function mountList(overrides: Partial<{ expectedCount: number }> = {}) {
    const wrapper = await mountSuspended(SyncImportedList, {
        props: {
            jobId: "run-1",
            scraperJobId: "job-a",
            syncStartedAt: SYNC_STARTED_AT,
            expectedCount: 3,
            ...overrides,
        },
    });
    mounted.push(wrapper);
    return wrapper;
}

// The i-th rendered list line; fails the test if the list is shorter.
const lineAt = (wrapper: VueWrapper, index: number) => {
    const line = wrapper.findAll("li")[index];
    if (!line) throw new Error(`no list line at ${index}`);
    return line;
};

// happy-dom has no layout, so scrollHeight and clientHeight read 0. Stub them on HTMLElement.prototype for one test.
let restoreLayout: (() => void) | undefined;
function stubLayout(scrollHeight: number, clientHeight: number) {
    const stubs: Record<"scrollHeight" | "clientHeight", number> = { scrollHeight, clientHeight };
    const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
    const saved = (Object.keys(stubs) as (keyof typeof stubs)[]).map((name) => ({
        name,
        descriptor: Object.getOwnPropertyDescriptor(proto, name),
    }));
    for (const name of Object.keys(stubs) as (keyof typeof stubs)[]) {
        const value = stubs[name];
        Object.defineProperty(proto, name, { configurable: true, get: () => value });
    }
    restoreLayout = () => {
        for (const { name, descriptor } of saved) {
            if (descriptor) Object.defineProperty(proto, name, descriptor);
            else Reflect.deleteProperty(proto, name);
        }
        restoreLayout = undefined;
    };
}

beforeEach(() => {
    vi.clearAllMocks();
    // The query client is shared across mounts in this file, so each test starts from an empty cache.
    useNuxtApp().$queryClient.clear();
});

afterEach(() => {
    mounted.splice(0).forEach((wrapper) => wrapper.unmount());
    restoreLayout?.();
});

describe("SyncImportedList", () => {
    it("shows skeleton lines capped at seven while the list is pending", async () => {
        api.getSyncImportedTransactions.mockReturnValue(new Promise(() => {}));

        const wrapper = await mountList({ expectedCount: 12 });

        expect(wrapper.findAll(".p-skeleton")).toHaveLength(7);
        expect(wrapper.find("ul").exists()).toBe(false);
    });

    it("shows one skeleton line when the expected count is zero", async () => {
        api.getSyncImportedTransactions.mockReturnValue(new Promise(() => {}));

        const wrapper = await mountList({ expectedCount: 0 });

        expect(wrapper.findAll(".p-skeleton")).toHaveLength(1);
    });

    it("shows an inline error when the list fails to load", async () => {
        // The app's query client retries twice with backoff; turn retries off here so the error shows at once.
        const queryClient = useNuxtApp().$queryClient;
        const defaults = queryClient.getDefaultOptions();
        queryClient.setDefaultOptions({ ...defaults, queries: { ...defaults.queries, retry: false } });
        api.getSyncImportedTransactions.mockRejectedValue(new Error("boom"));

        try {
            const wrapper = await mountList();

            await vi.waitFor(() => expect(wrapper.text()).toContain("Couldn't load these transactions."));
            expect(wrapper.find("p.text-\\[var\\(--p-sync-error-color\\)\\]").exists()).toBe(true);
        } finally {
            queryClient.setDefaultOptions(defaults);
        }
    });

    it("lists the lines in API order with the formatted date and signed amount", async () => {
        api.getSyncImportedTransactions.mockResolvedValue(transactions);

        const wrapper = await mountList();
        await flushPromises();

        expect(wrapper.findAll("li")).toHaveLength(3);
        expect(lineAt(wrapper, 0).text()).toContain("Coffee shop");
        expect(lineAt(wrapper, 0).text()).toContain("Dec 22");
        expect(lineAt(wrapper, 0).text()).toContain(`-${formatCurrency(12.5, "ILS")}`);
        expect(lineAt(wrapper, 1).text()).toContain("Salary");
        expect(lineAt(wrapper, 1).text()).toContain("Dec 1");
        expect(lineAt(wrapper, 1).text()).toContain(`+${formatCurrency(9000, "ILS")}`);
    });

    it("renders a live line as a link to its transaction", async () => {
        api.getSyncImportedTransactions.mockResolvedValue(transactions);

        const wrapper = await mountList();
        await flushPromises();

        expect(wrapper.find('a[href="/transactions/t-1"]').exists()).toBe(true);
        expect(wrapper.find('a[href="/transactions/t-2"]').exists()).toBe(true);
    });

    it("renders a deleted line without a link, marked Deleted and struck through", async () => {
        api.getSyncImportedTransactions.mockResolvedValue(transactions);

        const wrapper = await mountList();
        await flushPromises();

        const deletedLine = lineAt(wrapper, 2);
        expect(deletedLine.find("a").exists()).toBe(false);
        expect(deletedLine.text()).toContain("Deleted");
        expect(deletedLine.find(".line-through").exists()).toBe(true);
        expect(deletedLine.text()).toContain("Old rent");
    });

    it("colours income and expense amounts differently", async () => {
        api.getSyncImportedTransactions.mockResolvedValue(transactions);

        const wrapper = await mountList();
        await flushPromises();

        const expense = lineAt(wrapper, 0);
        const income = lineAt(wrapper, 1);
        expect(income.find(".text-income").exists()).toBe(true);
        expect(expense.find(".text-income").exists()).toBe(false);
        expect(expense.find(".text-color").exists()).toBe(true);
    });

    it("wraps the list in a bounded scroll container", async () => {
        api.getSyncImportedTransactions.mockResolvedValue(transactions);

        const wrapper = await mountList();
        await flushPromises();

        const scroller = wrapper.find("ul").element.parentElement!;
        expect(scroller.classList.contains("overflow-y-auto")).toBe(true);
        expect(scroller.classList.contains("max-h-[288px]")).toBe(true);
    });

    it("shows the bottom fade while the list overflows and hides it once scrolled to the end", async () => {
        stubLayout(400, 288);
        api.getSyncImportedTransactions.mockResolvedValue(transactions);

        const wrapper = await mountList();
        await flushPromises();
        await nextTick();

        expect(wrapper.find('[aria-hidden="true"]').exists()).toBe(true);

        // Scrolled to the bottom: scrollTop + clientHeight === scrollHeight.
        const scroller = wrapper.find("ul").element.parentElement!;
        Object.defineProperty(scroller, "scrollTop", { configurable: true, value: 112 });
        scroller.dispatchEvent(new Event("scroll"));
        await nextTick();

        expect(wrapper.find('[aria-hidden="true"]').exists()).toBe(false);
    });

    it("shows no bottom fade when the list fits without scrolling", async () => {
        stubLayout(288, 288);
        api.getSyncImportedTransactions.mockResolvedValue(transactions);

        const wrapper = await mountList();
        await flushPromises();
        await nextTick();

        expect(wrapper.find("ul").exists()).toBe(true);
        expect(wrapper.find('[aria-hidden="true"]').exists()).toBe(false);
    });

    it("keeps the loaded list when a background refetch fails", async () => {
        const queryClient = useNuxtApp().$queryClient;
        const defaults = queryClient.getDefaultOptions();
        queryClient.setDefaultOptions({ ...defaults, queries: { ...defaults.queries, retry: false } });
        api.getSyncImportedTransactions.mockResolvedValueOnce(transactions);

        try {
            const wrapper = await mountList();
            await flushPromises();
            expect(lineAt(wrapper, 0).text()).toContain("Coffee shop");

            api.getSyncImportedTransactions.mockRejectedValueOnce(new Error("boom"));
            await queryClient.refetchQueries();
            await flushPromises();

            expect(wrapper.text()).not.toContain("Couldn't load these transactions.");
            expect(lineAt(wrapper, 0).text()).toContain("Coffee shop");
        } finally {
            queryClient.setDefaultOptions(defaults);
        }
    });
});
