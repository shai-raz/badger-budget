// Pure helpers for the transactions a sync imported: the date and amount shown on each line of the list.
import type { ITransactionResponse } from "@badger/types";
import { transactionAmountClass } from "../components/transactions/formatters";

// Dates are UTC midnight, so they format in UTC: the day shown never shifts with the viewer's zone.
const DAY_FORMAT = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const DAY_YEAR_FORMAT = new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
});

/** "Dec 22", plus the year ("Dec 22, 2025") when the transaction's year differs from the year its sync ran in. */
export function formatImportedDate(transactionDate: string | Date, syncStartedAt: string | Date): string {
    const date = new Date(transactionDate);
    const sameYear = date.getUTCFullYear() === new Date(syncStartedAt).getFullYear();
    return (sameYear ? DAY_FORMAT : DAY_YEAR_FORMAT).format(date);
}

/** Amount colour for an imported line: the list's expense colour is the strong text colour, not the red expense token. */
export function importedAmountClass(transaction: Pick<ITransactionResponse, "type" | "transferDirection">): string {
    return transaction.type === "expense" ? "text-color" : transactionAmountClass(transaction);
}
