import { describe, expect, it } from "vitest";
import { filterByName, moveHighlight, searchPickerRows } from "./searchPicker";

const options = [
    { id: 1, name: "Groceries" },
    { id: 2, name: "Dining out" },
    { id: 3, name: "Transport" },
];

describe("filterByName", () => {
    it("matches case-insensitively on a substring", () => {
        expect(filterByName(options, "GROC").map((o) => o.id)).toEqual([1]);
        expect(filterByName(options, "out").map((o) => o.id)).toEqual([2]);
    });

    it("trims the query before matching", () => {
        expect(filterByName(options, "  transport  ").map((o) => o.id)).toEqual([3]);
    });

    it("returns every option, as a new array, for an empty or whitespace query", () => {
        const all = filterByName(options, "");
        expect(all).toEqual(options);
        expect(all).not.toBe(options);
        expect(filterByName(options, "   ").map((o) => o.id)).toEqual([1, 2, 3]);
    });

    it("returns an empty array when nothing matches", () => {
        expect(filterByName(options, "zzz")).toEqual([]);
    });
});

describe("moveHighlight", () => {
    it("steps forward and back within the list", () => {
        expect(moveHighlight(0, 1, 3)).toBe(1);
        expect(moveHighlight(2, -1, 3)).toBe(1);
    });

    it("clamps at the first and last row", () => {
        expect(moveHighlight(0, -1, 3)).toBe(0);
        expect(moveHighlight(2, 1, 3)).toBe(2);
    });

    it("returns 0 when there are no rows", () => {
        expect(moveHighlight(0, 1, 0)).toBe(0);
        expect(moveHighlight(5, -1, 0)).toBe(0);
    });
});

describe("searchPickerRows", () => {
    it("lists the options in order with no create row when there is no create name", () => {
        expect(searchPickerRows(options, null)).toEqual(options.map((option) => ({ kind: "option", option })));
    });

    it("puts the create row last when there is a create name", () => {
        const rows = searchPickerRows(options.slice(0, 1), "Gifts");
        expect(rows).toEqual([
            { kind: "option", option: options[0] },
            { kind: "create", name: "Gifts" },
        ]);
    });

    it("has only the create row when nothing matched", () => {
        expect(searchPickerRows([], "Gifts")).toEqual([{ kind: "create", name: "Gifts" }]);
    });

    it("is empty when nothing matched and there is nothing to create", () => {
        expect(searchPickerRows([], null)).toEqual([]);
    });
});
