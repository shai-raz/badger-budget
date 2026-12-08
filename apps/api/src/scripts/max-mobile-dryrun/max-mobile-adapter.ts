/**
 * Turns a `scrape_max.py` dump (israeli-finance-scrapers, Max's mobile API) into dedup candidates, the way
 * `ScraperService.scrapeConnection` turns an IBS result into `ImportCandidate`s. Pure, so it is unit tested.
 *
 * Two variants, so the dry run shows what the normalization buys:
 * - `asIs`: IFS's fields unchanged.
 * - `ibsShaped`: what a port would emit to match the rows IBS already stored for Max:
 *   - IBS ids an installment `${arn}_${number}`; IFS gives the bare id.
 *   - IBS moves installment N forward N-1 months (`fixInstallments`); IFS keeps the purchase date on all.
 *   - IBS reads the charged currency off `paymentCurrency` (376/840/978 only); IFS drops it.
 */

export const ADAPTER_VARIANTS = ["asIs", "ibsShaped"] as const;
export type AdapterVariant = (typeof ADAPTER_VARIANTS)[number];

/** One transaction as `ScrapingResult.to_dict()` writes it. */
export interface IfsTransaction {
    identifier: string | null;
    date: string;
    processed_date: string | null;
    original_amount: number;
    original_currency: string;
    charged_amount: number;
    description: string;
    memo: string | null;
    status: "completed" | "pending";
    type: "normal" | "installments";
    installments: { number: number; total: number } | null;
    category: string | null;
    raw_data: Record<string, unknown> | null;
}

export interface IfsAccount {
    account_number: string;
    balance: number | null;
    credit_limit: number | null;
    txns: IfsTransaction[];
}

export interface MaxScrapeDump {
    meta: { library: string; startDate: string };
    result: { success: boolean; error_type: string | null; error_message: string | null; accounts: IfsAccount[] };
    warnings: string[];
}

export interface DryRunCandidate {
    accountNumber: string;
    externalId: string;
    /** UTC midnight of the calendar day, as `@db.Date` stores it. */
    transactionDate: Date;
    /** The day-early date bank-sync stored before #9 (see `ImportCandidate.legacyTransactionDate`). */
    legacyTransactionDate: Date;
    /** Absolute charged amount, as stored. */
    amount: number;
    signedAmount: number;
    description: string;
    chargedCurrencyCode: string;
    originalCurrencyCode: string;
    status: IfsTransaction["status"];
    installments: IfsTransaction["installments"];
}

export interface AdaptResult {
    candidates: DryRunCandidate[];
    /** Rows `ScraperService` would also skip: no identifier (typically pending charges). */
    skippedNoIdentifier: number;
}

const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})/;
const MS_PER_DAY = 86_400_000;

/** `getChargedCurrency` in IBS's max.ts: only these three, anything else falls back to the original currency. */
const IBS_CHARGED_CURRENCY: Record<number, string> = { 376: "ILS", 840: "USD", 978: "EUR" };

export function adaptMaxDump(dump: MaxScrapeDump, variant: AdapterVariant): AdaptResult {
    const candidates: DryRunCandidate[] = [];
    let skippedNoIdentifier = 0;

    for (const account of dump.result.accounts ?? []) {
        for (const txn of account.txns ?? []) {
            const rawId = txn.identifier?.trim();
            if (!rawId) {
                skippedNoIdentifier++;
                continue;
            }

            const shaped = variant === "ibsShaped";
            const installment = txn.installments;
            const externalId = shaped && installment ? `${rawId}_${installment.number}` : rawId;

            let transactionDate = parseDay(txn.date);
            if (shaped && installment && installment.number > 1) {
                transactionDate = addMonthsClamped(transactionDate, installment.number - 1);
            }

            const chargedCurrencyCode = shaped
                ? (IBS_CHARGED_CURRENCY[Number(txn.raw_data?.PaymentCurrency)] ?? txn.original_currency)
                : txn.original_currency;

            candidates.push({
                accountNumber: account.account_number,
                externalId,
                transactionDate,
                // Israel midnight is 21:00/22:00 UTC the day before, which is the day the old code stored.
                legacyTransactionDate: new Date(transactionDate.getTime() - MS_PER_DAY),
                amount: Math.abs(txn.charged_amount),
                signedAmount: txn.charged_amount,
                description: txn.description,
                chargedCurrencyCode,
                originalCurrencyCode: txn.original_currency,
                status: txn.status,
                installments: installment,
            });
        }
    }

    return { candidates, skippedNoIdentifier };
}

/** `YYYY-MM-DD` (optionally followed by a time) as UTC midnight of that day. Throws on anything else. */
export function parseDay(value: string): Date {
    const match = ISO_DAY.exec(value ?? "");
    if (!match) throw new Error(`Unparseable scraped date: ${JSON.stringify(value)}`);
    const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
    const date = new Date(Date.UTC(year, month - 1, day));
    if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
        throw new Error(`Invalid scraped date: ${JSON.stringify(value)}`);
    }
    return date;
}

/** Adds calendar months, clamping to the target month's last day (moment's `add(n, "month")`, which IBS uses). */
export function addMonthsClamped(date: Date, months: number): Date {
    const target = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months, 1));
    const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
    target.setUTCDate(Math.min(date.getUTCDate(), lastDay));
    return target;
}
