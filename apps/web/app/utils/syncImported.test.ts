import { describe, expect, it } from "vitest";
import { formatImportedDate, importedAmountClass } from "./syncImported";

describe("formatImportedDate", () => {
    it("omits the year when the transaction is in the sync's year", () => {
        expect(formatImportedDate("2026-12-22T00:00:00.000Z", new Date(2026, 11, 23, 10))).toBe("Dec 22");
    });

    it("adds the year when the transaction is in an earlier year than the sync", () => {
        expect(formatImportedDate("2025-12-22T00:00:00.000Z", new Date(2026, 0, 3, 10))).toBe("Dec 22, 2025");
    });

    it("adds the year when the transaction is in a later year than the sync", () => {
        expect(formatImportedDate(new Date("2027-01-02T00:00:00.000Z"), new Date(2026, 11, 31, 10))).toBe(
            "Jan 2, 2027",
        );
    });

    it("renders the UTC day of a UTC-midnight date", () => {
        expect(formatImportedDate("2026-12-22T00:00:00.000Z", "2026-12-23T12:00:00.000Z")).toBe("Dec 22");
    });

    it("compares the transaction's UTC year with the sync's local year", () => {
        expect(formatImportedDate("2026-01-01T00:00:00.000Z", new Date(2026, 5, 1))).toBe("Jan 1");
        expect(formatImportedDate("2025-12-31T00:00:00.000Z", new Date(2026, 5, 1))).toBe("Dec 31, 2025");
    });
});

describe("importedAmountClass", () => {
    it("uses the strong text colour for an expense", () => {
        expect(importedAmountClass({ type: "expense", transferDirection: null })).toBe("text-color");
    });

    it("uses the income colour for income", () => {
        expect(importedAmountClass({ type: "income", transferDirection: null })).toBe("text-income");
    });

    it("uses the neutral colour for a transfer", () => {
        expect(importedAmountClass({ type: "transfer", transferDirection: "in" })).toBe(
            "text-surface-600 dark:text-surface-300",
        );
    });
});
