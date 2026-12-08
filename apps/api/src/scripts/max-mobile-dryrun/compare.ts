/**
 * Dry run: would importing a `scrape_max.py` dump duplicate the Max rows IBS already stored?
 *
 *   pnpm --filter api max:dryrun-compare --file=<dump.json> --email=<badger login email> [--connection=<id>]
 *
 * Runs the dump through the importer's real matcher (`matchStoredRows`) against the user's stored rows and
 * reports what would be skipped as already stored and what would be inserted. It writes nothing: every query
 * runs in a READ ONLY transaction.
 *
 * Unlike the other scripts here, it uses a bare PrismaClient rather than booting AppModule: booting runs
 * SyncRecoveryService (marks running syncs interrupted) and the auto-sync scheduler, which would write to a
 * live database.
 */
import { readFileSync } from "fs";
import { PrismaClient } from "@prisma/client";
import { Decimal } from "@prisma/client/runtime/library";
import { DEDUP_TIERS, DedupMatch, DedupTier, StoredRow, matchStoredRows } from "../../transactions/import-dedup";
import { ADAPTER_VARIANTS, AdapterVariant, DryRunCandidate, MaxScrapeDump, adaptMaxDump } from "./max-mobile-adapter";

const MS_PER_DAY = 86_400_000;
/** How far either side of a new row to look for a stored row with the same amount. */
const SUSPECT_WINDOW_DAYS = 7;

type Args = { file: string; email: string; connection?: string };

interface StoredData {
    lastSyncedAt: Date | null;
    connectionName: string;
    accounts: { id: string; name: string; accountNumber: string | null }[];
    storedRows: StoredRow[];
}

function parseArgs(argv: string[]): Args {
    const parsed = new Map<string, string>();
    for (const arg of argv) {
        if (!arg.startsWith("--")) continue;
        const eq = arg.indexOf("=");
        parsed.set(eq === -1 ? arg.slice(2) : arg.slice(2, eq), eq === -1 ? "true" : arg.slice(eq + 1));
    }
    const file = parsed.get("file");
    const email = parsed.get("email");
    if (!file || !email) {
        throw new Error("Usage: --file=<dump.json> --email=<badger login email> [--connection=<connection id>]");
    }
    return { file, email, connection: parsed.get("connection") };
}

async function loadStored(prisma: PrismaClient, args: Args): Promise<StoredData> {
    return prisma.$transaction(
        async (tx) => {
            await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY");

            const user = await tx.user.findUnique({ where: { email: args.email }, select: { id: true } });
            if (!user) throw new Error(`No Badger user with email ${args.email}`);

            const connections = await tx.scraperConnection.findMany({
                where: { userId: user.id, companyId: "max", deletedAt: null },
                select: { id: true, displayName: true, lastSyncedAt: true },
            });
            const connection = args.connection ? connections.find((c) => c.id === args.connection) : connections[0];
            if (!connection || (!args.connection && connections.length > 1)) {
                const list = connections.map((c) => `  ${c.id}  ${c.displayName}`).join("\n") || "  (none)";
                throw new Error(`Pick the Max connection with --connection=<id>. Max connections:\n${list}`);
            }

            const accounts = await tx.account.findMany({
                where: { userId: user.id, deletedAt: null },
                select: { id: true, name: true, accountNumber: true },
            });
            const liveAccountIds = new Set(accounts.map((a) => a.id));

            // Same query as TransactionImportService.loadStoredRows (private there).
            const rows = await tx.transaction.findMany({
                where: { userId: user.id, externalId: { not: null } },
                select: {
                    id: true,
                    accountId: true,
                    externalId: true,
                    transactionDate: true,
                    postedDate: true,
                    amount: true,
                    description: true,
                    deletedAt: true,
                },
            });
            const storedRows = rows.map((row) => ({ ...row, accountDeleted: !liveAccountIds.has(row.accountId) }));

            return {
                lastSyncedAt: connection.lastSyncedAt,
                connectionName: connection.displayName,
                accounts,
                storedRows,
            };
        },
        { timeout: 120_000 },
    );
}

const day = (date: Date) => date.toISOString().slice(0, 10);
const dayNumber = (date: Date) => Math.floor(date.getTime() / MS_PER_DAY);
/** An id without IBS's `_<installment number>` suffix. */
const baseId = (id: string | null) => id?.replace(/_\d+$/, "") ?? null;
const sameAmount = (a: number, b: StoredRow["amount"]) => new Decimal(a).toDecimalPlaces(2).equals(new Decimal(b));

function describeCandidate(c: DryRunCandidate): string {
    const inst = c.installments ? ` installment ${c.installments.number}/${c.installments.total}` : "";
    const fx = c.originalCurrencyCode !== c.chargedCurrencyCode ? ` (bought in ${c.originalCurrencyCode})` : "";
    return `${day(c.transactionDate)}  ${c.signedAmount} ${c.chargedCurrencyCode}${fx}  "${c.description}"  id=${c.externalId}  ${c.status}${inst}`;
}

function describeRow(r: StoredRow): string {
    const deleted = r.deletedAt ? " (deleted)" : "";
    return `${day(r.transactionDate)}  ${new Decimal(r.amount).toString()}  "${r.description}"  id=${r.externalId}${deleted}`;
}

function report(dump: MaxScrapeDump, stored: StoredData): void {
    const lastSynced = stored.lastSyncedAt;
    const startDay = dump.meta.startDate;
    const accountByNumber = new Map(
        stored.accounts.filter((a) => a.accountNumber).map((a) => [a.accountNumber as string, a]),
    );

    console.log(`Dump: ${dump.meta.library}, scraped from ${startDay}`);
    console.log(
        `Connection "${stored.connectionName}", last successful IBS sync: ${lastSynced ? lastSynced.toISOString() : "never"}`,
    );
    if (dump.warnings.length > 0) {
        console.log(`\nWARNING: the scrape flagged months that may be missing rows:`);
        for (const w of dump.warnings) console.log(`  ${w}`);
    }

    console.log("\n== Cards");
    const cardAccountIds = new Set<string>();
    for (const account of dump.result.accounts) {
        const match = accountByNumber.get(account.account_number);
        if (match) cardAccountIds.add(match.id);
        console.log(
            match
                ? `  ${account.account_number} -> existing account "${match.name}"`
                : `  ${account.account_number} -> NO existing account: Badger would create a new one and import every row as new`,
        );
    }
    if (cardAccountIds.size < dump.result.accounts.length) {
        console.log("  Your accounts' numbers (to spot a format difference):");
        for (const a of stored.accounts) console.log(`    ${a.accountNumber ?? "(none)"}  "${a.name}"`);
    }

    const storedInCards = stored.storedRows.filter((r) => cardAccountIds.has(r.accountId));

    for (const variant of ADAPTER_VARIANTS) {
        const { candidates, skippedNoIdentifier } = adaptMaxDump(dump, variant);
        const matches = matchStoredRows(
            candidates.map((c) => ({
                externalId: c.externalId,
                accountId: accountByNumber.get(c.accountNumber)?.id,
                transactionDate: c.transactionDate,
                legacyTransactionDate: c.legacyTransactionDate,
                amount: c.amount,
                description: c.description,
            })),
            stored.storedRows,
        );
        printVariant(
            variant,
            candidates,
            matches,
            skippedNoIdentifier,
            storedInCards,
            accountByNumber,
            startDay,
            lastSynced,
        );
    }
}

function printVariant(
    variant: AdapterVariant,
    candidates: DryRunCandidate[],
    matches: (DedupMatch | null)[],
    skippedNoIdentifier: number,
    storedInCards: StoredRow[],
    accountByNumber: Map<string, { id: string }>,
    startDay: string,
    lastSynced: Date | null,
): void {
    const title = variant === "asIs" ? "IFS output as-is" : "IBS-shaped (installment ids and dates, charged currency)";
    console.log(`\n== ${title}`);

    const byTier = Object.fromEntries(DEDUP_TIERS.map((t) => [t, 0])) as Record<DedupTier, number>;
    const fresh: DryRunCandidate[] = [];
    candidates.forEach((c, i) => (matches[i] ? byTier[matches[i].tier]++ : fresh.push(c)));
    const syncedPeriod = (c: DryRunCandidate) =>
        lastSynced !== null && c.transactionDate.getTime() <= lastSynced.getTime();
    const suspicious = fresh.filter(syncedPeriod);
    const later = fresh.filter((c) => !syncedPeriod(c));

    console.log(`  ${candidates.length} rows (${skippedNoIdentifier} more skipped: no id, as bank-sync does)`);
    console.log(
        `  already stored: ${candidates.length - fresh.length}  (${DEDUP_TIERS.map((t) => `${t} ${byTier[t]}`).join(", ")})`,
    );
    console.log(`  would be inserted, dated after the last IBS sync (expected): ${later.length}`);
    console.log(
        `  would be inserted, dated in the period IBS already synced (likely duplicates): ${suspicious.length}`,
    );

    const claimed = new Set(matches.filter((m): m is DedupMatch => m !== null).map((m) => m.row.id));
    const missing = storedInCards.filter(
        (r) =>
            !r.deletedAt &&
            !claimed.has(r.id) &&
            day(r.transactionDate) >= startDay &&
            lastSynced !== null &&
            r.transactionDate.getTime() <= lastSynced.getTime(),
    );
    console.log(`  stored rows in the scraped period that this scrape didn't return: ${missing.length}`);

    if (suspicious.length > 0) {
        console.log(
            "\n  Likely duplicates, with stored rows of the same id (ignoring an installment suffix) or the same amount within a week:",
        );
        for (const c of suspicious) {
            console.log(`    NEW   ${describeCandidate(c)}`);
            const accountId = accountByNumber.get(c.accountNumber)?.id;
            const near = storedInCards.filter(
                (r) =>
                    r.accountId === accountId &&
                    (baseId(r.externalId) === baseId(c.externalId) ||
                        (sameAmount(c.amount, r.amount) &&
                            Math.abs(dayNumber(r.transactionDate) - dayNumber(c.transactionDate)) <=
                                SUSPECT_WINDOW_DAYS)),
            );
            for (const r of near.slice(0, 3)) console.log(`      stored ${describeRow(r)}`);
        }
    }
    if (missing.length > 0) {
        console.log("\n  Stored rows this scrape didn't return (rows near the start date can be edge effects):");
        for (const r of missing) console.log(`    ${describeRow(r)}`);
    }
    if (later.length > 0) {
        console.log("\n  New since the last IBS sync:");
        for (const c of later) console.log(`    ${describeCandidate(c)}`);
    }
}

async function main(): Promise<void> {
    const args = parseArgs(process.argv.slice(2));
    const dump = JSON.parse(readFileSync(args.file, "utf-8")) as MaxScrapeDump;
    if (!dump.result?.success) {
        throw new Error(`The dump is from a failed scrape (${dump.result?.error_type}); nothing to compare`);
    }

    const prisma = new PrismaClient();
    try {
        report(dump, await loadStored(prisma, args));
    } finally {
        await prisma.$disconnect();
    }
}

main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
});
