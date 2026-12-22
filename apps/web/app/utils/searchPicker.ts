/** Options whose name contains the trimmed query, case-insensitively. An empty query keeps every option. */
export function filterByName<T extends { name: string }>(options: readonly T[], query: string): T[] {
    const needle = query.trim().toLocaleLowerCase();
    if (!needle) return [...options];
    return options.filter((option) => option.name.toLocaleLowerCase().includes(needle));
}

/** Moves a highlight by one step, clamped to the list; 0 when the list is empty. */
export function moveHighlight(index: number, delta: 1 | -1, count: number): number {
    if (count <= 0) return 0;
    return Math.min(Math.max(index + delta, 0), count - 1);
}

export type SearchPickerRow<T> = { kind: "option"; option: T } | { kind: "create"; name: string };

/** Rows for the picker list; the "create" row goes last when there is a name to create. */
export function searchPickerRows<T extends { name: string }>(
    filtered: readonly T[],
    createName: string | null,
): SearchPickerRow<T>[] {
    const rows: SearchPickerRow<T>[] = filtered.map((option) => ({ kind: "option", option }));
    if (createName !== null) rows.push({ kind: "create", name: createName });
    return rows;
}
