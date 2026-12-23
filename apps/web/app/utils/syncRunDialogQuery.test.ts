import { describe, expect, it } from "vitest";
import { syncDialogJobId, syncDialogOpenIds, withoutSyncDialog, withSyncDialog } from "./syncRunDialogQuery";

describe("syncDialogJobId", () => {
    it("reads the sync param", () => {
        expect(syncDialogJobId({ sync: "abc" })).toBe("abc");
    });

    it("returns null when the dialog is not open", () => {
        expect(syncDialogJobId({ from: "2026-07" })).toBeNull();
        expect(syncDialogJobId({ sync: "" })).toBeNull();
        expect(syncDialogJobId({ sync: null })).toBeNull();
        expect(syncDialogJobId({ sync: undefined })).toBeNull();
    });

    it("takes the first non-empty value of a repeated param", () => {
        expect(syncDialogJobId({ sync: ["", "first", "second"] })).toBe("first");
        expect(syncDialogJobId({ sync: [null, "x"] })).toBe("x");
    });
});

describe("syncDialogOpenIds", () => {
    it("splits on commas, trimming and dropping empty parts and duplicates", () => {
        expect(syncDialogOpenIds({ open: " a, b ,,a,c, " })).toEqual(["a", "b", "c"]);
    });

    it("reads a repeated open param", () => {
        expect(syncDialogOpenIds({ open: ["a,b", "c"] })).toEqual(["a", "b"]);
    });

    it("returns an empty list when open is missing or null", () => {
        expect(syncDialogOpenIds({})).toEqual([]);
        expect(syncDialogOpenIds({ open: null })).toEqual([]);
        expect(syncDialogOpenIds({ open: "" })).toEqual([]);
    });
});

describe("withSyncDialog", () => {
    it("sets sync and open, keeping the transaction filter keys", () => {
        const query = { from: "2026-07", to: "2026-09", q: "rent" };
        expect(withSyncDialog(query, "job-1", ["conn-a", "conn-b"])).toEqual({
            from: "2026-07",
            to: "2026-09",
            q: "rent",
            sync: "job-1",
            open: "conn-a,conn-b",
        });
    });

    it("removes open when no connections are expanded", () => {
        const result = withSyncDialog({ open: "stale", from: "2026-07" }, "job-1", []);
        expect(result).toEqual({ from: "2026-07", sync: "job-1" });
        expect(result).not.toHaveProperty("open");
    });

    it("normalises the open ids it writes", () => {
        expect(withSyncDialog({}, "job-1", [" a ", "", "a", "b"])).toEqual({ sync: "job-1", open: "a,b" });
    });

    it("does not mutate the query it was given", () => {
        const query = { from: "2026-07" };
        withSyncDialog(query, "job-1", ["a"]);
        expect(query).toEqual({ from: "2026-07" });
    });
});

describe("withoutSyncDialog", () => {
    it("removes sync and open and keeps every other key", () => {
        const result = withoutSyncDialog({ from: "2026-07", sync: "job-1", open: "a,b", accounts: "x" });
        expect(result).toEqual({ from: "2026-07", accounts: "x" });
    });

    it("returns a copy when the dialog is not open", () => {
        const query = { from: "2026-07" };
        const result = withoutSyncDialog(query);
        expect(result).toEqual({ from: "2026-07" });
        expect(result).not.toBe(query);
    });
});
