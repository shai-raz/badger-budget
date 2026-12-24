import { Logger } from "@nestjs/common";
import { Test, TestingModule } from "@nestjs/testing";
import { TransactionImportService, ImportCandidate } from "./transaction-import.service";
import { PrismaService } from "../prisma/prisma.service";
import { CardPayoffPatternsService } from "../card-payoff-patterns/card-payoff-patterns.service";
import { runRules } from "@badger/utils";
import type { UnmatchedImportCategoryMode } from "@badger/shared-data";

// Mocked to isolate the unit under test: the matcher has its own spec.
jest.mock("@badger/utils", () => ({
    runRules: jest.fn().mockReturnValue({ categoryId: null, matchedRuleIds: [] }),
}));

describe("TransactionImportService", () => {
    let service: TransactionImportService;

    const mockPrismaService = {
        transaction: {
            findMany: jest.fn(),
            create: jest.fn(),
            createMany: jest.fn(),
            groupBy: jest.fn(),
            update: jest.fn(),
            updateMany: jest.fn(),
        },
        category: {
            findMany: jest.fn(),
            create: jest.fn(),
        },
        account: {
            findMany: jest.fn(),
            create: jest.fn(),
        },
        currency: {
            findMany: jest.fn(),
        },
        rule: {
            findMany: jest.fn(),
        },
        user: {
            findUnique: jest.fn(),
        },
    };

    const mockCardPayoffPatternsService = {
        checkDescription: jest.fn(),
    };

    const makeCandidate = (overrides: Partial<ImportCandidate>): ImportCandidate => ({
        externalId: "ext-1",
        accountNumber: "1234",
        transactionDate: new Date("2026-06-15"),
        postedDate: null,
        amount: 100,
        signedAmount: -100,
        chargedCurrencyCode: "ILS",
        originalAmount: null,
        originalCurrencyCode: null,
        description: "Some description",
        additionalDescription: null,
        originalCategory: null,
        paymentType: null,
        ...overrides,
    });

    beforeEach(async () => {
        const module: TestingModule = await Test.createTestingModule({
            providers: [
                TransactionImportService,
                { provide: PrismaService, useValue: mockPrismaService },
                { provide: CardPayoffPatternsService, useValue: mockCardPayoffPatternsService },
            ],
        }).compile();

        service = module.get<TransactionImportService>(TransactionImportService);

        mockPrismaService.transaction.findMany.mockResolvedValue([]); // nothing stored
        mockPrismaService.transaction.create.mockResolvedValue({});
        mockPrismaService.transaction.createMany.mockResolvedValue({ count: 1 });
        mockPrismaService.transaction.update.mockResolvedValue({});
        mockPrismaService.transaction.updateMany.mockResolvedValue({ count: 1 });
        mockPrismaService.category.findMany.mockResolvedValue([]);
        mockPrismaService.account.findMany.mockResolvedValue([
            { id: "account-1", accountNumber: "1234", currencyId: "cur-ils" },
        ]);
        mockPrismaService.currency.findMany.mockResolvedValue([
            { id: "cur-usd", code: "USD", symbol: "$" },
            { id: "cur-ils", code: "ILS", symbol: "₪" },
        ]);
        mockPrismaService.rule.findMany.mockResolvedValue([]);
        mockPrismaService.user.findUnique.mockResolvedValue({ settings: {} });
    });

    afterEach(() => {
        jest.clearAllMocks();
    });

    const importedRow = async () => {
        const call = mockPrismaService.transaction.createMany.mock.calls[0][0];
        return call.data[0];
    };

    it("classifies a pattern-matched debit as a hidden out-transfer", async () => {
        mockCardPayoffPatternsService.checkDescription.mockResolvedValue(true);

        const result = await service.importTransactions(
            "user-1",
            [makeCandidate({ description: "כ.א.ל חיוב", signedAmount: -1000, amount: 1000 })],
            "ILS",
        );

        expect(result.success).toBe(true);
        const row = await importedRow();
        expect(row).toMatchObject({ type: "transfer", hidden: true, transferDirection: "out" });
    });

    it("classifies a pattern-matched credit as a hidden in-transfer", async () => {
        mockCardPayoffPatternsService.checkDescription.mockResolvedValue(true);

        await service.importTransactions(
            "user-1",
            [makeCandidate({ description: "העברה מחיסכון", signedAmount: 500, amount: 500 })],
            "ILS",
        );

        const row = await importedRow();
        expect(row).toMatchObject({ type: "transfer", hidden: true, transferDirection: "in" });
    });

    it("classifies an unmatched debit as a visible expense with no direction", async () => {
        mockCardPayoffPatternsService.checkDescription.mockResolvedValue(false);

        await service.importTransactions("user-1", [makeCandidate({ signedAmount: -250, amount: 250 })], "ILS");

        const row = await importedRow();
        expect(row).toMatchObject({ type: "expense", hidden: false, transferDirection: null });
    });

    it("classifies an unmatched credit as a visible income with no direction", async () => {
        mockCardPayoffPatternsService.checkDescription.mockResolvedValue(false);

        await service.importTransactions("user-1", [makeCandidate({ signedAmount: 15000, amount: 15000 })], "ILS");

        const row = await importedRow();
        expect(row).toMatchObject({ type: "income", hidden: false, transferDirection: null });
    });

    describe("category rules", () => {
        const storedRule = {
            id: "rule-1",
            name: "Coffee",
            priority: 1,
            stopOnMatch: true,
            isActive: true,
            createdAt: new Date("2026-01-01"),
            updatedAt: new Date("2026-01-01"),
            conditions: [],
            actions: [],
        };

        beforeEach(() => {
            mockCardPayoffPatternsService.checkDescription.mockResolvedValue(false);
        });

        it("loads the live, active rules once per import, not once per row", async () => {
            mockPrismaService.rule.findMany.mockResolvedValue([storedRule]);

            const result = await service.importTransactions(
                "user-1",
                [
                    makeCandidate({ externalId: "ext-1", description: "A" }),
                    makeCandidate({ externalId: "ext-2", description: "B" }),
                    makeCandidate({ externalId: "ext-3", description: "C" }),
                ],
                "ILS",
            );

            expect(result.transactionsSynced).toBe(3);
            expect(mockPrismaService.rule.findMany).toHaveBeenCalledTimes(1);
            expect(mockPrismaService.rule.findMany).toHaveBeenCalledWith({
                where: { userId: "user-1", isActive: true, deletedAt: null },
                include: expect.any(Object),
                orderBy: [{ priority: "asc" }, { createdAt: "asc" }],
            });
            expect(runRules).toHaveBeenCalledTimes(3);
        });

        it("loads the user's settings once per import, not once per row", async () => {
            await service.importTransactions(
                "user-1",
                [
                    makeCandidate({ externalId: "ext-1", description: "A" }),
                    makeCandidate({ externalId: "ext-2", description: "B" }),
                    makeCandidate({ externalId: "ext-3", description: "C" }),
                ],
                "ILS",
            );

            expect(mockPrismaService.user.findUnique).toHaveBeenCalledTimes(1);
        });

        it("runs the rules on each new row with its description, category, amount, account and type", async () => {
            mockPrismaService.rule.findMany.mockResolvedValue([storedRule]);
            mockPrismaService.category.create.mockResolvedValueOnce({ id: "new-category" });

            await service.importTransactions(
                "user-1",
                [makeCandidate({ description: "Coffee", originalCategory: "Food", signedAmount: -12, amount: 12 })],
                "ILS",
            );

            expect(runRules).toHaveBeenCalledWith(
                {
                    description: "Coffee",
                    originalCategory: "Food",
                    amount: 12,
                    accountId: "account-1",
                    type: "expense",
                },
                [expect.objectContaining({ id: "rule-1", stopOnMatch: true })],
            );
        });

        it("uses the rule's category over the row's own category", async () => {
            (runRules as jest.Mock).mockReturnValueOnce({ categoryId: "rule-category", matchedRuleIds: ["rule-1"] });

            await service.importTransactions("user-1", [makeCandidate({ originalCategory: "Food" })], "ILS");

            const row = await importedRow();
            expect(row.categoryId).toBe("rule-category");
            expect(mockPrismaService.category.create).not.toHaveBeenCalled();
        });

        it("categorizes a row with no original category when a rule matches", async () => {
            (runRules as jest.Mock).mockReturnValueOnce({ categoryId: "rule-category", matchedRuleIds: ["rule-1"] });

            await service.importTransactions("user-1", [makeCandidate({ originalCategory: null })], "ILS");

            const row = await importedRow();
            expect(row.categoryId).toBe("rule-category");
        });

        it("leaves a row with no original category uncategorized when no rule matches", async () => {
            await service.importTransactions("user-1", [makeCandidate({ originalCategory: null })], "ILS");

            const row = await importedRow();
            expect(row.categoryId).toBeNull();
            expect(mockPrismaService.category.create).not.toHaveBeenCalled();
        });
    });

    describe("unmatched import category mode", () => {
        const setMode = (unmatchedImportCategory: UnmatchedImportCategoryMode) =>
            mockPrismaService.user.findUnique.mockResolvedValue({ settings: { unmatchedImportCategory } });
        const rowsCreated = () => mockPrismaService.transaction.createMany.mock.calls[0][0].data;

        beforeEach(() => {
            mockCardPayoffPatternsService.checkDescription.mockResolvedValue(false);
            mockPrismaService.category.findMany.mockResolvedValue([{ id: "cat-food", name: "Food" }]);
        });

        it("reuse_only assigns an existing category and leaves an unknown one uncategorized", async () => {
            setMode("reuse_only");

            const result = await service.importTransactions(
                "user-1",
                [
                    makeCandidate({ externalId: "ext-1", originalCategory: "Food" }),
                    makeCandidate({ externalId: "ext-2", originalCategory: "Missing" }),
                ],
                "ILS",
            );

            const rows = rowsCreated();
            expect(rows[0].categoryId).toBe("cat-food");
            expect(rows[1].categoryId).toBeNull();
            expect(mockPrismaService.category.create).not.toHaveBeenCalled();
            expect(result.categoriesCreated).toBe(0);
        });

        it("uncategorized leaves a candidate uncategorized even when its category exists", async () => {
            setMode("uncategorized");

            await service.importTransactions("user-1", [makeCandidate({ originalCategory: "Food" })], "ILS");

            const row = await importedRow();
            expect(row.categoryId).toBeNull();
            expect(mockPrismaService.category.create).not.toHaveBeenCalled();
        });

        it("create_or_reuse reuses an existing category and creates a missing one", async () => {
            setMode("create_or_reuse");
            mockPrismaService.category.create.mockResolvedValueOnce({ id: "new-category" });

            const result = await service.importTransactions(
                "user-1",
                [
                    makeCandidate({ externalId: "ext-1", originalCategory: "Food" }),
                    makeCandidate({ externalId: "ext-2", originalCategory: "Groceries" }),
                ],
                "ILS",
            );

            const rows = rowsCreated();
            expect(rows[0].categoryId).toBe("cat-food");
            expect(rows[1].categoryId).toBe("new-category");
            expect(mockPrismaService.category.create).toHaveBeenCalledTimes(1);
            expect(result.categoriesCreated).toBe(1);
        });

        it("creates a missing category when no mode is stored", async () => {
            mockPrismaService.category.create.mockResolvedValueOnce({ id: "new-category" });

            const result = await service.importTransactions(
                "user-1",
                [makeCandidate({ originalCategory: "Groceries" })],
                "ILS",
            );

            expect((await importedRow()).categoryId).toBe("new-category");
            expect(result.categoriesCreated).toBe(1);
        });

        it.each(["reuse_only", "uncategorized"] as const)(
            "a matching rule still sets its category in %s mode",
            async (mode) => {
                setMode(mode);
                (runRules as jest.Mock).mockReturnValueOnce({
                    categoryId: "rule-category",
                    matchedRuleIds: ["rule-1"],
                });

                await service.importTransactions("user-1", [makeCandidate({ originalCategory: "Food" })], "ILS");

                expect((await importedRow()).categoryId).toBe("rule-category");
            },
        );

        it.each(["create_or_reuse", "reuse_only", "uncategorized"] as const)(
            "keeps originalCategory on the imported row in %s mode",
            async (mode) => {
                setMode(mode);

                await service.importTransactions("user-1", [makeCandidate({ originalCategory: "Food" })], "ILS");

                expect((await importedRow()).originalCategory).toBe("Food");
            },
        );
    });

    describe("date self-heal", () => {
        const D = new Date("2026-10-01T00:00:00.000Z");
        const Dm1 = new Date("2026-09-30T00:00:00.000Z");
        const healCandidate = (overrides: Partial<ImportCandidate> = {}) =>
            makeCandidate({
                externalId: "ext-1",
                accountNumber: "1234",
                transactionDate: D,
                postedDate: D,
                legacyTransactionDate: Dm1,
                legacyPostedDate: Dm1,
                ...overrides,
            });
        const row = (overrides: Record<string, unknown> = {}) => ({
            id: "t1",
            accountId: "account-1",
            externalId: "ext-1",
            transactionDate: Dm1,
            postedDate: Dm1,
            amount: 100,
            description: "Some description",
            deletedAt: null,
            ...overrides,
        });
        const run = (candidates: ImportCandidate[], rows: unknown[]) => {
            mockPrismaService.transaction.findMany.mockResolvedValue(rows);
            return service.importTransactions("user-1", candidates, "ILS");
        };

        it("rewrites a row still holding the legacy dates", async () => {
            const logSpy = jest.spyOn(Logger.prototype, "log");
            await run([healCandidate()], [row()]);

            expect(mockPrismaService.transaction.updateMany).toHaveBeenCalledTimes(3);
            expect(mockPrismaService.transaction.updateMany).toHaveBeenCalledWith({
                where: { counterpartOfId: "t1" },
                data: { transactionDate: D },
            });
            expect(mockPrismaService.transaction.updateMany).toHaveBeenCalledWith({
                where: { id: "t1", transactionDate: Dm1 },
                data: { transactionDate: D },
            });
            expect(mockPrismaService.transaction.updateMany).toHaveBeenCalledWith({
                where: { id: "t1", postedDate: Dm1 },
                data: { postedDate: D },
            });
            expect(mockPrismaService.transaction.createMany).not.toHaveBeenCalled();
            expect(logSpy).toHaveBeenCalledWith(expect.stringContaining("1 row(s) with corrected dates"));
        });

        it("does not touch the mirror when the transactionDate update matched nothing", async () => {
            mockPrismaService.transaction.updateMany.mockResolvedValue({ count: 0 });
            await run([healCandidate()], [row()]);
            expect(mockPrismaService.transaction.updateMany).not.toHaveBeenCalledWith(
                expect.objectContaining({ where: { counterpartOfId: "t1" } }),
            );
        });

        it("leaves a user-edited date alone", async () => {
            await run([healCandidate()], [row({ transactionDate: new Date("2026-09-25"), postedDate: null })]);
            expect(mockPrismaService.transaction.updateMany).not.toHaveBeenCalled();
        });

        it("does nothing when the row is already correct", async () => {
            await run([healCandidate()], [row({ transactionDate: D, postedDate: D })]);
            expect(mockPrismaService.transaction.updateMany).not.toHaveBeenCalled();
        });

        it("corrects only the field that holds the legacy value", async () => {
            await run([healCandidate()], [row({ transactionDate: D })]);
            expect(mockPrismaService.transaction.updateMany).toHaveBeenCalledTimes(1);
            expect(mockPrismaService.transaction.updateMany).toHaveBeenCalledWith({
                where: { id: "t1", postedDate: Dm1 },
                data: { postedDate: D },
            });
        });

        it("does not count a row changed concurrently (count 0)", async () => {
            mockPrismaService.transaction.updateMany.mockResolvedValue({ count: 0 });
            const logSpy = jest.spyOn(Logger.prototype, "log");
            await run([healCandidate()], [row()]);
            expect(logSpy).toHaveBeenCalledWith(expect.stringContaining("0 row(s) with corrected dates"));
        });

        it("ignores rows of a different account", async () => {
            await run([healCandidate()], [row({ accountId: "account-2" })]);
            expect(mockPrismaService.transaction.updateMany).not.toHaveBeenCalled();
        });

        it("does not heal candidates without legacy fields", async () => {
            await run([healCandidate({ legacyTransactionDate: undefined, legacyPostedDate: undefined })], [row()]);
            expect(mockPrismaService.transaction.updateMany).not.toHaveBeenCalled();
        });

        it("keeps the import successful when the update fails", async () => {
            mockPrismaService.transaction.updateMany.mockRejectedValue(new Error("db down"));
            const result = await run([healCandidate()], [row()]);
            expect(result.success).toBe(true);
            expect(result.warnings.some((w) => w.includes("Date correction"))).toBe(true);
        });

        it("updates a row once when several candidates share its externalId", async () => {
            await run([healCandidate(), healCandidate()], [row()]);
            expect(mockPrismaService.transaction.updateMany).toHaveBeenCalledTimes(3);
        });
    });

    describe("duplicate check", () => {
        const storedRow = (overrides: Record<string, unknown> = {}) => ({
            id: "t1",
            accountId: "account-1",
            externalId: "ext-1",
            transactionDate: new Date("2026-06-15"),
            postedDate: null,
            amount: 100,
            description: "Some description",
            deletedAt: null,
            ...overrides,
        });
        const run = (candidates: ImportCandidate[], rows: unknown[]) => {
            mockPrismaService.transaction.findMany.mockResolvedValue(rows);
            return service.importTransactions("user-1", candidates, "ILS");
        };

        beforeEach(() => {
            mockCardPayoffPatternsService.checkDescription.mockResolvedValue(false);
        });

        it("skips a transaction that is already stored", async () => {
            const result = await run([makeCandidate({})], [storedRow()]);

            expect(result).toMatchObject({ success: true, transactionsSynced: 0 });
            expect(mockPrismaService.transaction.createMany).not.toHaveBeenCalled();
        });

        it("imports a transaction whose externalId is stored for an earlier one", async () => {
            const logSpy = jest.spyOn(Logger.prototype, "log");
            const result = await run(
                [makeCandidate({ transactionDate: new Date("2026-07-15") })],
                [storedRow({ transactionDate: new Date("2026-06-15") })],
            );

            expect(result.transactionsSynced).toBe(1);
            expect(await importedRow()).toMatchObject({
                externalId: "ext-1",
                transactionDate: new Date("2026-07-15"),
            });
            expect(logSpy).toHaveBeenCalledWith(
                expect.stringContaining("1 new with an externalId that was already stored"),
            );
        });

        it("imports only the installment that is not stored yet", async () => {
            const installment = (month: string) => makeCandidate({ transactionDate: new Date(`2026-${month}-02`) });
            const result = await run(
                [installment("04"), installment("05")],
                [storedRow({ transactionDate: new Date("2026-04-02") })],
            );

            expect(result.transactionsSynced).toBe(1);
            expect((await importedRow()).transactionDate).toEqual(new Date("2026-05-02"));
        });

        it("skips a row stored under a different externalId that otherwise looks the same", async () => {
            const result = await run([makeCandidate({})], [storedRow({ externalId: "old-format-id" })]);

            expect(result.transactionsSynced).toBe(0);
        });

        it("imports a bank row even when a hand-added row looks the same", async () => {
            const result = await run([makeCandidate({})], [storedRow({ externalId: null })]);

            expect(result.transactionsSynced).toBe(1);
        });

        it("keeps a deleted transaction deleted", async () => {
            const result = await run([makeCandidate({})], [storedRow({ deletedAt: new Date("2026-06-20") })]);

            expect(result.transactionsSynced).toBe(0);
        });

        it("loads the stored rows once: every row with an externalId, deleted ones included", async () => {
            await run([makeCandidate({ externalId: "ext-1" }), makeCandidate({ externalId: "ext-2" })], []);

            expect(mockPrismaService.transaction.findMany).toHaveBeenCalledTimes(1);
            expect(mockPrismaService.transaction.findMany).toHaveBeenCalledWith(
                expect.objectContaining({ where: { userId: "user-1", externalId: { not: null } } }),
            );
        });
    });

    describe("a rejected batch", () => {
        const three = [
            makeCandidate({ externalId: "ext-1", description: "A" }),
            makeCandidate({ externalId: "ext-2", description: "B" }),
            makeCandidate({ externalId: "ext-3", description: "C" }),
        ];

        beforeEach(() => {
            mockCardPayoffPatternsService.checkDescription.mockResolvedValue(false);
            mockPrismaService.transaction.createMany.mockRejectedValue(new Error("batch rejected"));
        });

        it("saves the rows one by one when the batch insert fails", async () => {
            const result = await service.importTransactions("user-1", three, "ILS");

            expect(mockPrismaService.transaction.create).toHaveBeenCalledTimes(3);
            expect(result).toMatchObject({ success: true, transactionsSynced: 3, rowsSkipped: 0 });
        });

        it("saves the good rows and reports the import as failed when a row can't be saved", async () => {
            mockPrismaService.transaction.create.mockImplementation(({ data }: { data: { description: string } }) =>
                data.description === "B"
                    ? Promise.reject(
                          new Error("Invalid `create()` invocation:\n{ description: 'B' }\n\nValue out of range"),
                      )
                    : Promise.resolve({}),
            );

            const result = await service.importTransactions("user-1", three, "ILS");

            expect(result).toMatchObject({ success: false, transactionsSynced: 2, rowsSkipped: 1 });
            // Only the reason: the echoed query would carry the row's values.
            expect(result.error).toBe("1 transaction(s) could not be saved: Value out of range");
        });
    });

    describe("scraper job link", () => {
        const two = [
            makeCandidate({ externalId: "ext-1", description: "A" }),
            makeCandidate({ externalId: "ext-2", description: "B" }),
        ];

        beforeEach(() => {
            mockCardPayoffPatternsService.checkDescription.mockResolvedValue(false);
        });

        it("stamps every inserted row with the scraper job id", async () => {
            await service.importTransactions("user-1", two, "ILS", "job-1");

            const rows = mockPrismaService.transaction.createMany.mock.calls[0][0].data;
            expect(rows).toHaveLength(2);
            expect(rows.every((row: { scraperJobId: string | null }) => row.scraperJobId === "job-1")).toBe(true);
        });

        it("stamps the row-by-row fallback too", async () => {
            mockPrismaService.transaction.createMany.mockRejectedValue(new Error("batch rejected"));

            await service.importTransactions("user-1", two, "ILS", "job-1");

            expect(mockPrismaService.transaction.create).toHaveBeenCalledTimes(2);
            for (const [{ data }] of mockPrismaService.transaction.create.mock.calls) {
                expect(data.scraperJobId).toBe("job-1");
            }
        });

        it("leaves scraperJobId null when no job id is passed", async () => {
            await service.importTransactions("user-1", two, "ILS");

            expect(await importedRow()).toMatchObject({ scraperJobId: null });
        });

        it("does not write the job id to a dedup match", async () => {
            mockPrismaService.transaction.findMany.mockResolvedValue([
                {
                    id: "t1",
                    accountId: "account-1",
                    externalId: "ext-1",
                    transactionDate: new Date("2026-06-15"),
                    postedDate: null,
                    amount: 100,
                    description: "Some description",
                    deletedAt: null,
                },
            ]);

            const result = await service.importTransactions("user-1", [makeCandidate({})], "ILS", "job-2");

            expect(result.transactionsSynced).toBe(0);
            expect(mockPrismaService.transaction.createMany).not.toHaveBeenCalled();
            expect(mockPrismaService.transaction.updateMany).not.toHaveBeenCalled();
        });

        it("heals a date without writing the job id", async () => {
            const Dm1 = new Date("2026-09-30T00:00:00.000Z");
            const D = new Date("2026-10-01T00:00:00.000Z");
            mockPrismaService.transaction.findMany.mockResolvedValue([
                {
                    id: "t1",
                    accountId: "account-1",
                    externalId: "ext-1",
                    transactionDate: Dm1,
                    postedDate: Dm1,
                    amount: 100,
                    description: "Some description",
                    deletedAt: null,
                },
            ]);

            await service.importTransactions(
                "user-1",
                [
                    makeCandidate({
                        transactionDate: D,
                        postedDate: D,
                        legacyTransactionDate: Dm1,
                        legacyPostedDate: Dm1,
                    }),
                ],
                "ILS",
                "job-2",
            );

            expect(mockPrismaService.transaction.updateMany).toHaveBeenCalled();
            for (const [{ data }] of mockPrismaService.transaction.updateMany.mock.calls) {
                expect(Object.keys(data)).not.toContain("scraperJobId");
            }
        });
    });

    describe("category creation default icon", () => {
        const createdCategoryIcon = () => mockPrismaService.category.create.mock.calls[0][0].data.icon;

        it("gives a newly created category the icon matching its name", async () => {
            mockCardPayoffPatternsService.checkDescription.mockResolvedValue(false);

            await service.importTransactions("user-1", [makeCandidate({ originalCategory: "Groceries" })], "ILS");

            expect(mockPrismaService.category.create).toHaveBeenCalledTimes(1);
            expect(createdCategoryIcon()).toBe("shopping-cart");
        });

        it("falls back to the generic tag icon when the category name matches nothing", async () => {
            mockCardPayoffPatternsService.checkDescription.mockResolvedValue(false);

            await service.importTransactions("user-1", [makeCandidate({ originalCategory: "Xyzzy" })], "ILS");

            expect(mockPrismaService.category.create).toHaveBeenCalledTimes(1);
            expect(createdCategoryIcon()).toBe("tag");
        });
    });
});
