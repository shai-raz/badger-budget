/**
 * The sync run details dialog's open state in the route query: `sync` holds the job being shown, and `open` lists the
 * expanded connection ids, comma-separated. Pure, so the router and the tests share one reading and one merge rule.
 */
import type { LocationQueryRaw } from "vue-router";

export const SYNC_DIALOG_KEY = "sync";
export const SYNC_OPEN_KEY = "open";

function firstNonEmptyString(value: LocationQueryRaw[string]): string | null {
    const values = Array.isArray(value) ? value : [value];
    for (const entry of values) {
        if (typeof entry === "string" && entry.trim() !== "") return entry;
    }
    return null;
}

/** The job id the dialog shows, or null when the query does not open it. */
export function syncDialogJobId(query: LocationQueryRaw): string | null {
    return firstNonEmptyString(query[SYNC_DIALOG_KEY]);
}

/** The expanded connection ids: `open` split on commas, trimmed, with empty parts and duplicates dropped. */
export function syncDialogOpenIds(query: LocationQueryRaw): string[] {
    const raw = firstNonEmptyString(query[SYNC_OPEN_KEY]);
    if (raw === null) return [];
    return normalizeOpenIds(raw.split(","));
}

function normalizeOpenIds(ids: Iterable<string>): string[] {
    const seen = new Set<string>();
    for (const id of ids) {
        const trimmed = id.trim();
        if (trimmed !== "") seen.add(trimmed);
    }
    return [...seen];
}

function omitKeys(query: LocationQueryRaw, keys: string[]): LocationQueryRaw {
    return Object.fromEntries(Object.entries(query).filter(([key]) => !keys.includes(key)));
}

/** A copy of `query` that opens the dialog on `jobId` with `openIds` expanded. Other keys are kept. */
export function withSyncDialog(query: LocationQueryRaw, jobId: string, openIds: Iterable<string>): LocationQueryRaw {
    const ids = normalizeOpenIds(openIds);
    const kept = omitKeys(query, [SYNC_DIALOG_KEY, SYNC_OPEN_KEY]);
    return ids.length > 0
        ? { ...kept, [SYNC_DIALOG_KEY]: jobId, [SYNC_OPEN_KEY]: ids.join(",") }
        : { ...kept, [SYNC_DIALOG_KEY]: jobId };
}

/** A copy of `query` without the dialog's keys. Other keys are kept. */
export function withoutSyncDialog(query: LocationQueryRaw): LocationQueryRaw {
    return omitKeys(query, [SYNC_DIALOG_KEY, SYNC_OPEN_KEY]);
}
