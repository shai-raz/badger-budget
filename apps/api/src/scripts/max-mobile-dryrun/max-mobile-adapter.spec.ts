import { IfsTransaction, MaxScrapeDump, adaptMaxDump, addMonthsClamped, parseDay } from "./max-mobile-adapter";

function txn(overrides: Partial<IfsTransaction> = {}): IfsTransaction {
    return {
        identifier: "ARN1",
        date: "2026-10-03",
        processed_date: "2026-11-02",
        original_amount: -50,
        original_currency: "ILS",
        charged_amount: -50,
        description: "Shop",
        memo: null,
        status: "completed",
        type: "normal",
        installments: null,
        category: null,
        raw_data: { PaymentCurrency: 376 },
        ...overrides,
    };
}

function dump(txns: IfsTransaction[]): MaxScrapeDump {
    return {
        meta: { library: "israeli-finance-scrapers==0.9.6", startDate: "2026-09-01" },
        result: {
            success: true,
            error_type: null,
            error_message: null,
            accounts: [{ account_number: "1234", balance: null, credit_limit: null, txns }],
        },
        warnings: [],
    };
}

const utc = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

describe("adaptMaxDump", () => {
    const installment = txn({
        identifier: "ARN2",
        date: "2026-01-31",
        type: "installments",
        installments: { number: 2, total: 3 },
    });

    it("shapes an installment as IBS does: number in the id, date moved forward and clamped", () => {
        const [c] = adaptMaxDump(dump([installment]), "ibsShaped").candidates;
        expect(c.externalId).toBe("ARN2_2");
        expect(c.transactionDate).toEqual(utc("2026-02-28"));
    });

    it("suffixes the first installment's id but keeps its date", () => {
        const first = { ...installment, installments: { number: 1, total: 3 } };
        const [c] = adaptMaxDump(dump([first]), "ibsShaped").candidates;
        expect(c.externalId).toBe("ARN2_1");
        expect(c.transactionDate).toEqual(utc("2026-01-31"));
    });

    it("leaves IFS's id and date alone as-is", () => {
        const [c] = adaptMaxDump(dump([installment]), "asIs").candidates;
        expect(c.externalId).toBe("ARN2");
        expect(c.transactionDate).toEqual(utc("2026-01-31"));
    });

    it("skips and counts rows without an identifier", () => {
        const result = adaptMaxDump(dump([txn(), txn({ identifier: null }), txn({ identifier: " " })]), "ibsShaped");
        expect(result.candidates).toHaveLength(1);
        expect(result.skippedNoIdentifier).toBe(2);
    });

    it("reads the charged currency off PaymentCurrency, falling back to the purchase currency", () => {
        const dollars = txn({ original_currency: "USD", raw_data: { PaymentCurrency: 840 } });
        const shekels = txn({ original_currency: "JPY", raw_data: { PaymentCurrency: 376 } });
        const unknown = txn({ original_currency: "CHF", raw_data: { PaymentCurrency: 756 } });
        const codes = adaptMaxDump(dump([dollars, shekels, unknown]), "ibsShaped").candidates.map(
            (c) => c.chargedCurrencyCode,
        );
        expect(codes).toEqual(["USD", "ILS", "CHF"]);
    });

    it("stores the absolute amount and the day-early legacy date", () => {
        const [c] = adaptMaxDump(dump([txn()]), "ibsShaped").candidates;
        expect(c.amount).toBe(50);
        expect(c.signedAmount).toBe(-50);
        expect(c.legacyTransactionDate).toEqual(utc("2026-10-02"));
    });
});

describe("addMonthsClamped", () => {
    it.each([
        ["2026-01-31", 1, "2026-02-28"],
        ["2028-01-31", 1, "2028-02-29"],
        ["2026-11-15", 3, "2027-02-15"],
        ["2026-03-31", 0, "2026-03-31"],
    ])("%s + %i months = %s", (from, months, expected) => {
        expect(addMonthsClamped(utc(from), months)).toEqual(utc(expected));
    });
});

describe("parseDay", () => {
    it("takes the calendar day, ignoring a time", () => {
        expect(parseDay("2026-10-24T23:30:00")).toEqual(utc("2026-10-24"));
    });

    it.each(["24/10/2026", "2026-02-30", ""])("throws on %j", (value) => {
        expect(() => parseDay(value)).toThrow();
    });
});
