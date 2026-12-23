export type HeaderLeading = "back" | "menu" | "none";

/**
 * Child pages (with a parent route) show back at every breakpoint; top-level pages show the
 * hamburger below md and nothing on desktop, where the sidebar is always visible.
 */
export function resolveHeaderLeading(opts: { hasParent: boolean; isDesktop: boolean }): HeaderLeading {
    if (opts.hasParent) return "back";
    return opts.isDesktop ? "none" : "menu";
}

/**
 * True when the browser's back entry is `backTo`, ignoring its query and hash. Vue Router stores
 * `history.state.back` as a full path, so `/transactions?from=2026-07` matches `/transactions`.
 */
export function canGoBackTo(historyBack: unknown, backTo: string): boolean {
    if (typeof historyBack !== "string" || historyBack === "") return false;
    const path = historyBack.split(/[?#]/, 1)[0];
    return path === backTo;
}

/** True when the browser's back entry carries a non-empty `sync` query param, so it opens the sync details dialog. */
export function historyEntryHasSyncDialog(historyBack: unknown): boolean {
    if (typeof historyBack !== "string" || historyBack === "") return false;
    const hash = historyBack.indexOf("#");
    const beforeHash = hash === -1 ? historyBack : historyBack.slice(0, hash);
    const queryStart = beforeHash.indexOf("?");
    if (queryStart === -1) return false;
    const sync = new URLSearchParams(beforeHash.slice(queryStart + 1)).get("sync");
    return sync !== null && sync.trim() !== "";
}
