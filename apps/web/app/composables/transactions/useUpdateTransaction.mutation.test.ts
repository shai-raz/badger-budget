import { beforeEach, describe, expect, it, vi } from "vitest";

import { useUpdateTransactionMutation } from "./useUpdateTransaction.mutation";

type CachedCategory = {
    id: string;
    userId: null;
    name: string;
    color: string;
    icon?: string;
    isSystem: boolean;
    createdAt: Date;
    updatedAt: Date;
};

type TxCategory = { id: string; name: string; color: string; icon: string | null; createdAt: Date; updatedAt: Date };

type Tx = { id: string; amount: number; categoryId: string | null; category: TxCategory | null };

interface MutationContext {
    prev: [unknown[], unknown][];
}

interface MutationOptions {
    onMutate: (vars: { id: string; data: Record<string, unknown> }) => Promise<MutationContext>;
    onError: (err: unknown, vars: unknown, context?: MutationContext) => void;
}

// In-memory query cache keyed by the JSON of each query key.
const cache = new Map<string, { key: unknown[]; data: unknown }>();
const keyOf = (key: unknown[]) => JSON.stringify(key);
const startsWith = (key: unknown[], prefix: readonly unknown[]) =>
    prefix.every((part, i) => keyOf([key[i]]) === keyOf([part]));

const queryClient = {
    cancelQueries: vi.fn(async () => undefined),
    invalidateQueries: vi.fn(),
    getQueryData: vi.fn((key: unknown[]) => cache.get(keyOf(key))?.data),
    getQueriesData: vi.fn(({ queryKey }: { queryKey: readonly unknown[] }) =>
        [...cache.values()].filter((entry) => startsWith(entry.key, queryKey)).map((entry) => [entry.key, entry.data]),
    ),
    setQueryData: vi.fn((key: unknown[], updater: unknown) => {
        const current = cache.get(keyOf(key))?.data;
        const next = typeof updater === "function" ? updater(current) : updater;
        cache.set(keyOf(key), { key, data: next });
        return next;
    }),
};

vi.mock("@tanstack/vue-query", () => ({ useQueryClient: () => queryClient }));
vi.mock("../useBudgets", () => ({ budgetKeys: { all: ["budgets"] } }));
vi.mock("../accounts/accountKeys", () => ({ accountKeys: { all: ["accounts"] } }));
vi.mock("../reports/useSpendingReport", () => ({ reportKeys: { all: ["reports"] } }));
vi.mock("./useTransactions", () => ({
    transactionKeys: {
        all: ["transactions"],
        lists: () => ["transactions", "list"],
    },
}));

let options: MutationOptions;

const CAT_A = "A";
const CAT_B = "B";
const now = new Date("2026-01-01T00:00:00Z");

function category(id: string): CachedCategory {
    return { id, userId: null, name: `Cat ${id}`, color: "#000000", isSystem: false, createdAt: now, updatedAt: now };
}

function txRow(categoryId: string | null): Tx {
    return {
        id: "tx1",
        amount: 42,
        categoryId,
        category:
            categoryId === null
                ? null
                : {
                      id: categoryId,
                      name: `Cat ${categoryId}`,
                      color: "#000000",
                      icon: null,
                      createdAt: now,
                      updatedAt: now,
                  },
    };
}

const INFINITE_KEY = ["transactions", "list", "infinite", { includeHidden: false }];
const ARRAY_KEY = ["transactions", "list"];
const DETAIL_KEY = ["transactions", "detail", "tx1"];

/** Pulls the tx1 row out of each of the three cache shapes the mutation patches. */
function rowsByShape(): Record<"infinite" | "array" | "detail", Tx> {
    const infinite = cache.get(keyOf(INFINITE_KEY))?.data as { pages: { data: Tx[] }[] };
    const array = cache.get(keyOf(ARRAY_KEY))?.data as Tx[];
    const detail = cache.get(keyOf(DETAIL_KEY))?.data as Tx;
    return {
        infinite: infinite.pages[0]!.data[0]!,
        array: array[0]!,
        detail,
    };
}

beforeEach(() => {
    vi.clearAllMocks();
    cache.clear();
    cache.set(keyOf(["categories"]), {
        key: ["categories"],
        data: [category(CAT_A), category(CAT_B)],
    });
    cache.set(keyOf(INFINITE_KEY), {
        key: INFINITE_KEY,
        data: {
            pages: [{ data: [txRow(CAT_A)], page: 1, totalPages: 1, total: 1 }],
            pageParams: [1],
        },
    });
    cache.set(keyOf(ARRAY_KEY), { key: ARRAY_KEY, data: [txRow(CAT_A)] });
    cache.set(keyOf(DETAIL_KEY), { key: DETAIL_KEY, data: txRow(CAT_A) });

    vi.stubGlobal("useApiClient", () => ({}));
    vi.stubGlobal("useMutation", (opts: MutationOptions) => {
        options = opts;
        return {};
    });
    useUpdateTransactionMutation();
});

describe("useUpdateTransactionMutation optimistic category swap", () => {
    it("swaps the category object in every cache shape when a known id is set", async () => {
        await options.onMutate({ id: "tx1", data: { categoryId: CAT_B } });

        for (const row of Object.values(rowsByShape())) {
            expect(row.categoryId).toBe(CAT_B);
            expect(row.category).toMatchObject({ id: CAT_B, name: `Cat ${CAT_B}` });
        }
    });

    it("clears the category when categoryId is set to null", async () => {
        await options.onMutate({ id: "tx1", data: { categoryId: null } });

        for (const row of Object.values(rowsByShape())) {
            expect(row.categoryId).toBeNull();
            expect(row.category).toBeNull();
        }
    });

    it("keeps the previous category object when the id is not cached", async () => {
        await options.onMutate({ id: "tx1", data: { categoryId: "Z" } });

        for (const row of Object.values(rowsByShape())) {
            expect(row.categoryId).toBe("Z");
            expect(row.category).toMatchObject({ id: CAT_A, name: `Cat ${CAT_A}` });
        }
    });

    it("leaves the category untouched when the update does not send categoryId", async () => {
        await options.onMutate({ id: "tx1", data: { amount: 99 } });

        for (const row of Object.values(rowsByShape())) {
            expect(row.amount).toBe(99);
            expect(row.categoryId).toBe(CAT_A);
            expect(row.category).toMatchObject({ id: CAT_A, name: `Cat ${CAT_A}` });
        }
    });

    it("restores the original category on error", async () => {
        const context = await options.onMutate({ id: "tx1", data: { categoryId: CAT_B } });
        expect(rowsByShape().array.category?.id).toBe(CAT_B);

        options.onError(new Error("boom"), { id: "tx1", data: { categoryId: CAT_B } }, context);

        for (const row of Object.values(rowsByShape())) {
            expect(row.categoryId).toBe(CAT_A);
            expect(row.category).toMatchObject({ id: CAT_A, name: `Cat ${CAT_A}` });
        }
    });
});
