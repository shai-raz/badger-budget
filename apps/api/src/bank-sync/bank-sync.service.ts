import {
    Injectable,
    BadRequestException,
    NotFoundException,
    ConflictException,
    Logger,
    UnauthorizedException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { PrismaService } from "../prisma/prisma.service";
import { CredentialCryptoService, EncryptedBlob } from "../crypto/credential-crypto.service";
import { CreateScraperConnectionDto } from "./dto/create-scraper-connection.dto";
import { UpdateScraperConnectionDto } from "./dto/update-scraper-connection.dto";
import { RegisterSyncPasskeyDto } from "./dto/register-sync-passkey.dto";
import { ScraperService } from "./scraper.service";
import { TransactionImportService } from "../transactions/transaction-import.service";
import { Prisma, ScraperConnection } from "@prisma/client";
import { mapWithConcurrency } from "./concurrency.util";
import { ImportCandidate } from "../transactions/transaction-import.service";
import { ScrapedAccountBalance } from "./scraped-balance.util";
import { AccountBalanceService } from "../accounts/account-balance.service";
import { AccountsService } from "../accounts/accounts.service";
import {
    getBalanceKind,
    getScrapedAccountType,
    MAX_PASSKEYS,
    parseSyncErrorCode,
    type SyncErrorCode,
} from "@badger/shared-data";
import { syncErrorCodeOf, withSyncErrorCode } from "./sync-error-code.util";
import { CredentialSource, pinCredentialSource, SyncJobSummary } from "./credential-source";
import { PinAttemptLimiter } from "./pin-attempt-limiter";
import type { ISyncImportedTransaction } from "@badger/types";

const CONNECTION_SELECT = {
    id: true,
    companyId: true,
    displayName: true,
    scrapeLookbackDays: true,
    isActive: true,
    lastSyncedAt: true,
    createdAt: true,
};

// A connection's latest finished run, read per connection in `toConnectionResponses`. Not a nested
// `take: 1` on CONNECTION_SELECT: Prisma 6 applies a nested take in memory, so it reads every finished run.
const LATEST_JOB_SELECT = { syncJobId: true, status: true, errorCode: true, finishedAt: true } as const;

export const SYNC_PASSKEY_SELECT = {
    id: true,
    credentialId: true,
    prfSalt: true,
    wrappedPinCt: true,
    wrappedPinIv: true,
    label: true,
    createdAt: true,
};

const SYNC_JOB_INCLUDE = {
    scraperJobs: { orderBy: { createdAt: "asc" as const } },
};

const DEFAULT_SYNC_JOB_PAGE_SIZE = 10;

type LatestJobRow = { syncJobId: string; status: string; errorCode: string | null; finishedAt: Date | null };

/** Exposes a connection's latest finished run as `latestJob` (null when it has none). */
function toConnectionResponse<T extends object>(connection: T, latest: LatestJobRow | null) {
    return {
        ...connection,
        latestJob: latest
            ? {
                  syncJobId: latest.syncJobId,
                  status: latest.status,
                  errorCode: parseSyncErrorCode(latest.errorCode),
                  finishedAt: latest.finishedAt,
              }
            : null,
    };
}

/** Narrows each scraper job's stored `errorCode` to a known code (or null). */
/** Narrows each scraper job's stored `errorCode` and adds its linked transaction count (0 when absent). */
function toSyncJobResponse<T extends { scraperJobs: { id: string; errorCode: string | null }[] }>(
    job: T,
    counts: Map<string, number>,
): Omit<T, "scraperJobs"> & {
    scraperJobs: (T["scraperJobs"][number] & {
        errorCode: SyncErrorCode | null;
        linkedTransactionCount: number;
    })[];
} {
    const { scraperJobs, ...rest } = job;
    return {
        ...rest,
        scraperJobs: scraperJobs.map((scraperJob) => ({
            ...scraperJob,
            errorCode: parseSyncErrorCode(scraperJob.errorCode),
            linkedTransactionCount: counts.get(scraperJob.id) ?? 0,
        })),
    };
}

/** Scraper sessions per API instance: BANK_SYNC_CONCURRENCY, default 3. Also caps the auto-sync scheduler. */
export function bankSyncConcurrency(configService: ConfigService): number {
    return Math.max(1, parseInt(configService.get<string>("BANK_SYNC_CONCURRENCY", "3"), 10) || 3);
}

@Injectable()
export class BankSyncService {
    private readonly logger = new Logger(BankSyncService.name);
    private readonly startingSyncs = new Set<string>();
    private readonly pinAttempts = new PinAttemptLimiter();

    constructor(
        private readonly prisma: PrismaService,
        private readonly credentialCryptoService: CredentialCryptoService,
        private readonly scraperService: ScraperService,
        private readonly transactionImportService: TransactionImportService,
        private readonly accountBalanceService: AccountBalanceService,
        private readonly accountsService: AccountsService,
        private readonly configService: ConfigService,
    ) {}

    async verifyUserPin(userId: string, pin: string): Promise<void> {
        const secret = await this.prisma.userSyncSecret.findUnique({ where: { userId } });

        if (!secret) {
            throw new BadRequestException("Set a sync PIN first");
        }

        this.verifyPinAgainst(userId, secret, pin);
    }

    // Every sync-PIN check must go through this method, never credentialCryptoService.verifyPin directly:
    // this is what enforces the wrong-PIN limit. Synchronous, so no await can let parallel requests slip past it.
    private verifyPinAgainst(
        userId: string,
        secret: { verifierCt: string; verifierIv: string; verifierAuthTag: string; kdfSalt: string },
        pin: string,
    ): void {
        this.pinAttempts.assertAllowed(userId); // before any scrypt work

        const verifierBlob: EncryptedBlob = {
            ciphertext: secret.verifierCt,
            iv: secret.verifierIv,
            authTag: secret.verifierAuthTag,
            salt: secret.kdfSalt,
        };

        try {
            this.credentialCryptoService.verifyPin(verifierBlob, pin);
        } catch (error) {
            if (error instanceof UnauthorizedException) this.pinAttempts.recordFailure(userId);
            throw error;
        }
    }

    listPasskeys(userId: string) {
        return this.prisma.syncPasskey.findMany({
            where: { userId },
            select: SYNC_PASSKEY_SELECT,
            orderBy: { createdAt: "asc" },
        });
    }

    async registerPasskey(userId: string, dto: RegisterSyncPasskeyDto) {
        await this.verifyUserPin(userId, dto.pin);

        const count = await this.prisma.syncPasskey.count({ where: { userId } });
        if (count >= MAX_PASSKEYS) {
            throw new BadRequestException(`You can register up to ${MAX_PASSKEYS} sync passkeys`);
        }

        try {
            return await this.prisma.syncPasskey.create({
                data: {
                    userId,
                    credentialId: dto.credentialId,
                    prfSalt: dto.prfSalt,
                    wrappedPinCt: dto.wrappedPinCt,
                    wrappedPinIv: dto.wrappedPinIv,
                    label: dto.label,
                },
                select: SYNC_PASSKEY_SELECT,
            });
        } catch (error) {
            if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
                throw new ConflictException("This passkey is already registered");
            }
            throw error;
        }
    }

    async deletePasskey(userId: string, id: string): Promise<void> {
        const result = await this.prisma.syncPasskey.deleteMany({ where: { id, userId } });
        if (result.count === 0) {
            throw new NotFoundException("Passkey not found");
        }
    }

    async setPinOrChange(userId: string, pin: string): Promise<void> {
        const verifier = this.credentialCryptoService.createVerifier(pin);

        // Passkeys wrap the old PIN, so any PIN change (even to the same value) invalidates them.
        await this.prisma.$transaction(async (tx) => {
            const existing = await tx.userSyncSecret.findUnique({ where: { userId } });

            await tx.userSyncSecret.upsert({
                where: { userId },
                create: {
                    userId,
                    kdfSalt: verifier.salt,
                    verifierCt: verifier.ciphertext,
                    verifierIv: verifier.iv,
                    verifierAuthTag: verifier.authTag,
                },
                update: {
                    kdfSalt: verifier.salt,
                    verifierCt: verifier.ciphertext,
                    verifierIv: verifier.iv,
                    verifierAuthTag: verifier.authTag,
                },
            });

            if (existing) {
                await tx.syncPasskey.deleteMany({ where: { userId } });
                // Auto-sync grants are tied to the old PIN, so they go with the passkeys.
                await tx.autoSyncCredential.deleteMany({ where: { grant: { userId } } });
                await tx.autoSyncGrant.deleteMany({ where: { userId } });
            }
        });
    }

    async getSyncPinStatus(userId: string): Promise<{ hasPinSet: boolean }> {
        const secret = await this.prisma.userSyncSecret.findUnique({
            where: { userId },
        });
        return { hasPinSet: !!secret };
    }

    async getConnections(userId: string) {
        const rows = await this.prisma.scraperConnection.findMany({
            where: {
                userId,
                deletedAt: null,
            },
            select: CONNECTION_SELECT,
            orderBy: { createdAt: "desc" },
        });
        return this.toConnectionResponses(rows);
    }

    /** One bounded `findFirst` per connection (the user has only a handful), so each read stays O(1) in run history. */
    private async toConnectionResponses<T extends { id: string }>(connections: T[]) {
        return Promise.all(
            connections.map(async (connection) => {
                const latest = await this.prisma.scraperJob.findFirst({
                    where: {
                        scraperConnectionId: connection.id,
                        finishedAt: { not: null },
                        status: { in: ["success", "failed"] },
                    },
                    orderBy: { finishedAt: "desc" },
                    select: LATEST_JOB_SELECT,
                });
                return toConnectionResponse(connection, latest);
            }),
        );
    }

    async createConnection(userId: string, dto: CreateScraperConnectionDto) {
        const secret = await this.prisma.userSyncSecret.findUnique({
            where: { userId },
        });

        if (!secret) {
            // No PIN set yet — register it now from the provided PIN
            const verifier = this.credentialCryptoService.createVerifier(dto.pin);
            await this.prisma.userSyncSecret.create({
                data: {
                    userId,
                    kdfSalt: verifier.salt,
                    verifierCt: verifier.ciphertext,
                    verifierIv: verifier.iv,
                    verifierAuthTag: verifier.authTag,
                },
            });
        } else {
            this.verifyPinAgainst(userId, secret, dto.pin);
        }

        const encrypted = this.credentialCryptoService.encrypt(JSON.stringify(dto.credentials), dto.pin);

        const created = await this.prisma.scraperConnection.create({
            data: {
                userId,
                companyId: dto.companyId,
                displayName: dto.displayName,
                credentialsCt: encrypted.ciphertext,
                credentialsIv: encrypted.iv,
                credentialsAuthTag: encrypted.authTag,
                credentialsSalt: encrypted.salt,
                scrapeLookbackDays: dto.scrapeLookbackDays,
            },
            select: CONNECTION_SELECT,
        });
        // A new connection has no runs yet.
        return toConnectionResponse(created, null);
    }

    async updateConnection(userId: string, id: string, dto: UpdateScraperConnectionDto) {
        const connection = await this.prisma.scraperConnection.findFirst({
            where: { id, userId, deletedAt: null },
        });

        if (!connection) {
            throw new NotFoundException(`ScraperConnection with ID ${id} not found`);
        }

        const hasPinProvided = dto.pin !== undefined;
        const hasCredentialsProvided = dto.credentials !== undefined;

        if (hasPinProvided !== hasCredentialsProvided) {
            throw new BadRequestException("Provide both pin and credentials to re-encrypt");
        }

        const updateData: Record<string, unknown> = {};

        if (dto.displayName !== undefined) {
            updateData.displayName = dto.displayName;
        }
        if (dto.scrapeLookbackDays !== undefined) {
            updateData.scrapeLookbackDays = dto.scrapeLookbackDays;
        }
        if (dto.isActive !== undefined) {
            updateData.isActive = dto.isActive;
        }

        if (hasPinProvided && hasCredentialsProvided) {
            await this.verifyUserPin(userId, dto.pin!);

            const encrypted = this.credentialCryptoService.encrypt(JSON.stringify(dto.credentials!), dto.pin!);
            updateData.credentialsCt = encrypted.ciphertext;
            updateData.credentialsIv = encrypted.iv;
            updateData.credentialsAuthTag = encrypted.authTag;
            updateData.credentialsSalt = encrypted.salt;
            // The auto-sync copy holds the old credentials.
            await this.prisma.autoSyncCredential.deleteMany({ where: { connectionId: id } });
        }

        const updated = await this.prisma.scraperConnection.update({
            where: { id },
            data: updateData,
            select: CONNECTION_SELECT,
        });
        const [response] = await this.toConnectionResponses([updated]);
        return response;
    }

    async deleteConnection(userId: string, id: string): Promise<void> {
        const connection = await this.prisma.scraperConnection.findFirst({
            where: { id, userId, deletedAt: null },
        });

        if (!connection) {
            throw new NotFoundException(`ScraperConnection with ID ${id} not found`);
        }

        // Soft delete, so the FK cascade does not remove the auto-sync copy.
        await this.prisma.autoSyncCredential.deleteMany({ where: { connectionId: id } });
        await this.prisma.scraperConnection.update({
            where: { id },
            data: { deletedAt: new Date() },
        });
    }

    async triggerSync(userId: string, pin: string, defaultCurrencyCode?: string): Promise<{ jobId: string }> {
        // Verify PIN
        await this.verifyUserPin(userId, pin);

        // Get active connections
        const connections = await this.prisma.scraperConnection.findMany({
            where: { userId, isActive: true, deletedAt: null },
        });
        if (connections.length === 0) throw new BadRequestException("No active scraper connections");

        const source = pinCredentialSource(this.credentialCryptoService, pin);
        return this.startSyncJob(userId, connections, source, defaultCurrencyCode);
    }

    async triggerConnectionSync(
        userId: string,
        connectionId: string,
        pin: string,
        defaultCurrencyCode?: string,
    ): Promise<{ jobId: string }> {
        await this.verifyUserPin(userId, pin);
        const connection = await this.prisma.scraperConnection.findFirst({
            where: { id: connectionId, userId, deletedAt: null },
        });
        if (!connection) throw new NotFoundException("Scraper connection not found");
        if (!connection.isActive) throw new BadRequestException("Resume this connection before syncing");
        const source = pinCredentialSource(this.credentialCryptoService, pin);
        return this.startSyncJob(userId, [connection], source, defaultCurrencyCode);
    }

    async startSyncJob(
        userId: string,
        connections: ScraperConnection[],
        source: CredentialSource,
        defaultCurrencyCode?: string,
    ): Promise<{ jobId: string }> {
        // Reserve before the first await so simultaneous entry points cannot both create a job.
        if (this.startingSyncs.has(userId)) throw new ConflictException("A sync is already in progress");
        this.startingSyncs.add(userId);
        try {
            const activeJob = await this.prisma.syncJob.findFirst({
                where: { userId, status: { in: ["pending", "running"] } },
            });
            if (activeJob) throw new ConflictException("A sync is already in progress");
            const job = await this.prisma.syncJob.create({
                data: { userId, status: "pending" },
            });
            this.runSyncJob(job.id, userId, connections, source, defaultCurrencyCode).catch((err) =>
                this.logger.error(`Sync job ${job.id} failed`, err),
            );
            return { jobId: job.id };
        } finally {
            this.startingSyncs.delete(userId);
        }
    }

    /** Lets the source react to a failed connection. A throw here must never fail the run. */
    private async notifyConnectionFailed(
        source: CredentialSource,
        connectionId: string,
        code: SyncErrorCode,
    ): Promise<void> {
        try {
            await source.onConnectionFailed?.(connectionId, code);
        } catch {
            this.logger.error(`Failed to handle connection failure for ${connectionId}`);
        }
    }

    /** Lets the source report the finished run. A throw here must never fail the run. */
    private async notifySyncFinished(source: CredentialSource, summary: SyncJobSummary): Promise<void> {
        try {
            await source.onFinished?.(summary);
        } catch {
            this.logger.error(`Failed to report the result of sync job ${summary.jobId}`);
        }
    }

    private async runSyncJob(
        jobId: string,
        userId: string,
        connections: ScraperConnection[],
        source: CredentialSource,
        defaultCurrencyCode?: string,
    ): Promise<void> {
        const scraperJobIds = new Map<string, string>(); // connectionId → scraperJobId
        const failedConnections: SyncJobSummary["failedConnections"] = [];
        const succeededConnectionIds = new Set<string>();
        let totalTransactions = 0;
        let totalAccounts = 0;
        try {
            await this.prisma.syncJob.update({ where: { id: jobId }, data: { status: "running" } });

            // Create a ScraperJob row for each connection (snapshot companyId/displayName)
            for (const conn of connections) {
                const scraperJob = await this.prisma.scraperJob.create({
                    data: {
                        syncJobId: jobId,
                        scraperConnectionId: conn.id,
                        companyId: conn.companyId,
                        displayName: conn.displayName,
                        status: "pending",
                    },
                });
                scraperJobIds.set(conn.id, scraperJob.id);
            }

            const concurrency = bankSyncConcurrency(this.configService);

            // Phase 1: parallel scrape (bounded by concurrency cap)
            type ScrapeSuccess = {
                connection: ScraperConnection;
                candidates: ImportCandidate[];
                balances: ScrapedAccountBalance[];
            };
            const scrapeResults = await mapWithConcurrency<ScraperConnection, ScrapeSuccess>(
                connections,
                concurrency,
                async (connection) => {
                    const scraperJobId = scraperJobIds.get(connection.id)!;
                    await this.prisma.scraperJob.update({
                        where: { id: scraperJobId },
                        data: { status: "running", startedAt: new Date() },
                    });

                    let credentials: Record<string, string>;
                    try {
                        credentials = source.resolve(connection);
                    } catch (e) {
                        throw withSyncErrorCode(e, "CREDENTIALS_UNREADABLE");
                    }

                    const { candidates, balances } = await this.scraperService.scrapeConnection(
                        connection.companyId,
                        credentials,
                        connection.scrapeLookbackDays,
                    );

                    return { connection, candidates, balances };
                },
            );

            // Mark failed scrapes immediately
            for (const result of scrapeResults) {
                if (result.ok === false) {
                    const scraperJobId = scraperJobIds.get(result.item.id)!;
                    const errorMessage = result.error instanceof Error ? result.error.message : String(result.error);
                    this.logger.error(`Scrape failed for ${result.item.displayName}: ${errorMessage}`);
                    const errorCode = syncErrorCodeOf(result.error);
                    await this.prisma.scraperJob.update({
                        where: { id: scraperJobId },
                        data: {
                            status: "failed",
                            error: errorMessage,
                            errorCode,
                            finishedAt: new Date(),
                        },
                    });
                    await this.notifyConnectionFailed(source, result.item.id, errorCode);
                    failedConnections.push({
                        id: result.item.id,
                        displayName: result.item.displayName,
                        code: errorCode,
                    });
                }
            }

            // Phase 2: sequential import (preserves DB race-safety)
            const successfulScrapes = scrapeResults.filter((r) => r.ok) as Array<{
                item: ScraperConnection;
                ok: true;
                value: ScrapeSuccess;
            }>;

            for (const {
                value: { connection, candidates, balances },
            } of successfulScrapes) {
                const scraperJobId = scraperJobIds.get(connection.id)!;
                // Rows saved before a failure stay, so the failed job reports them too.
                let transactionsSaved = 0;
                try {
                    const result = await this.transactionImportService.importTransactions(
                        userId,
                        candidates,
                        defaultCurrencyCode,
                        scraperJobId,
                    );

                    totalTransactions += result.transactionsSynced;
                    transactionsSaved = result.transactionsSynced;
                    totalAccounts += result.accountsCreated;

                    // The importer reports its own failures instead of throwing. The rows it did save stay
                    // (the next sync adds only what is missing), but the connection must not read as synced.
                    if (!result.success) throw new Error(result.error ?? "Import failed");

                    // Balances are secondary to transactions: never let a balance failure flip an
                    // otherwise-successful scraper job to `failed`. Runs after the import so account
                    // rows for transaction-bearing accounts already exist.
                    let accountsSynced = result.accountsCreated;
                    try {
                        const { recorded, accountsCreated } = await this.accountBalanceService.recordBalances(userId, {
                            balances,
                            kind: getBalanceKind(connection.companyId),
                            scraperJobId,
                            defaultCurrencyCode,
                        });
                        totalAccounts += accountsCreated;
                        accountsSynced += accountsCreated;
                        if (recorded > 0) {
                            this.logger.log(`Recorded ${recorded} balance(s) for ${connection.displayName}`);
                        }
                    } catch (balanceError) {
                        const message = (balanceError as Error).message ?? "Unknown error";
                        this.logger.warn(`Balance recording failed for ${connection.displayName}: ${message}`);
                    }

                    // Outside the balance try/catch on purpose: a provider whose balance we can't
                    // interpret still tells us whether its accounts are cards or bank accounts.
                    // Its own try/catch so it can never flip an otherwise-good job to `failed`.
                    // Deliberately not folded into `accountsSynced` — that counter means "accounts
                    // created", and nothing is created here.
                    try {
                        const accountNumbers = [
                            ...new Set(
                                [...candidates.map((c) => c.accountNumber), ...balances.map((b) => b.accountNumber)]
                                    // ImportCandidate.accountNumber can be empty, and an `undefined`
                                    // inside `{ in: [...] }` is a Prisma runtime error.
                                    .filter((n): n is string => typeof n === "string" && n !== ""),
                            ),
                        ];
                        const reclassified = await this.accountsService.upgradeUnknownAccountTypes(
                            userId,
                            accountNumbers,
                            getScrapedAccountType(connection.companyId),
                        );
                        if (reclassified > 0) {
                            this.logger.log(
                                `Classified ${reclassified} previously-unknown account(s) for ${connection.displayName}`,
                            );
                        }
                    } catch (typeError) {
                        const message = (typeError as Error).message ?? "Unknown error";
                        this.logger.warn(
                            `Account type classification failed for ${connection.displayName}: ${message}`,
                        );
                    }

                    await Promise.all([
                        this.prisma.scraperJob.update({
                            where: { id: scraperJobId },
                            data: {
                                status: "success",
                                transactionsSynced: result.transactionsSynced,
                                accountsSynced,
                                finishedAt: new Date(),
                            },
                        }),
                        this.prisma.scraperConnection.update({
                            where: { id: connection.id },
                            data: { lastSyncedAt: new Date() },
                        }),
                    ]);
                    succeededConnectionIds.add(connection.id);
                } catch (error) {
                    const errorMessage = (error as Error).message ?? "Unknown error";
                    this.logger.error(`Import failed for ${connection.displayName}: ${errorMessage}`);
                    await this.prisma.scraperJob.update({
                        where: { id: scraperJobId },
                        data: {
                            status: "failed",
                            error: errorMessage,
                            errorCode: "IMPORT_FAILED",
                            transactionsSynced: transactionsSaved,
                            finishedAt: new Date(),
                        },
                    });
                    await this.notifyConnectionFailed(source, connection.id, "IMPORT_FAILED");
                    failedConnections.push({
                        id: connection.id,
                        displayName: connection.displayName,
                        code: "IMPORT_FAILED",
                    });
                }
            }

            // Re-read child statuses to compute aggregate accurately
            const childStatuses = await this.prisma.scraperJob.findMany({
                where: { syncJobId: jobId },
                select: { status: true },
            });
            const allFailed = childStatuses.every((s) => s.status === "failed");
            const anyFailed = childStatuses.some((s) => s.status === "failed");
            const overallStatus = allFailed ? "failed" : anyFailed ? "partial" : "success";

            await this.prisma.syncJob.update({
                where: { id: jobId },
                data: {
                    status: overallStatus,
                    transactionsSynced: totalTransactions,
                    accountsSynced: totalAccounts,
                    finishedAt: new Date(),
                },
            });

            await this.notifySyncFinished(source, {
                jobId,
                status: overallStatus,
                newTransactions: totalTransactions,
                failedConnections,
            });
        } catch (error) {
            // Catastrophic unexpected failure
            const message = (error as Error).message ?? "Unknown error";
            const finishedAt = new Date();
            // Every connection that did not finish counts as failed, so an auto run's "Syncing…" notification closes.
            const unfinished = connections
                .filter(
                    (connection) =>
                        !succeededConnectionIds.has(connection.id) &&
                        !failedConnections.some((failure) => failure.id === connection.id),
                )
                .map((connection) => ({
                    id: connection.id,
                    displayName: connection.displayName,
                    code: "UNKNOWN" as const,
                }));
            try {
                await this.prisma.syncJob.update({
                    where: { id: jobId },
                    data: {
                        status: "failed",
                        error: message,
                        finishedAt,
                        transactionsSynced: totalTransactions,
                        accountsSynced: totalAccounts,
                    },
                });
                // Close this run's unfinished scraper jobs so none is left pending or running.
                await this.prisma.scraperJob.updateMany({
                    where: { syncJobId: jobId, status: "pending" },
                    data: { status: "failed", errorCode: "SYNC_START_FAILED", error: message, finishedAt },
                });
                await this.prisma.scraperJob.updateMany({
                    where: { syncJobId: jobId, status: "running" },
                    data: { status: "failed", errorCode: "UNKNOWN", error: message, finishedAt },
                });
            } finally {
                // Sent after the job is marked failed, as on the happy path, and even when one of those writes
                // throws, so transactions imported before the crash are still reported.
                await this.notifySyncFinished(source, {
                    jobId,
                    status: "failed",
                    newTransactions: totalTransactions,
                    failedConnections: [...failedConnections, ...unfinished],
                });
            }
        }
    }

    /** Non-mirror transactions per scraper job, deleted ones included. Makes no query when there are no ids. */
    private async linkedCounts(userId: string, scraperJobIds: string[]): Promise<Map<string, number>> {
        const counts = new Map<string, number>();
        if (scraperJobIds.length === 0) return counts;
        const groups = await this.prisma.transaction.groupBy({
            by: ["scraperJobId"],
            where: { userId, scraperJobId: { in: scraperJobIds }, counterpartOfId: null },
            _count: { _all: true },
        });
        for (const group of groups) {
            if (group.scraperJobId) counts.set(group.scraperJobId, group._count._all);
        }
        return counts;
    }

    async getJob(userId: string, jobId: string) {
        const job = await this.prisma.syncJob.findFirst({
            where: { id: jobId, userId },
            include: SYNC_JOB_INCLUDE,
        });
        if (!job) throw new NotFoundException("Job not found");
        const counts = await this.linkedCounts(
            userId,
            job.scraperJobs.map((scraperJob) => scraperJob.id),
        );
        return toSyncJobResponse(job, counts);
    }

    async getActiveJob(userId: string) {
        const job = await this.prisma.syncJob.findFirst({
            where: { userId, status: { in: ["pending", "running"] } },
            orderBy: { createdAt: "desc" },
            include: SYNC_JOB_INCLUDE,
        });
        if (!job) return null;
        const counts = await this.linkedCounts(
            userId,
            job.scraperJobs.map((scraperJob) => scraperJob.id),
        );
        return toSyncJobResponse(job, counts);
    }

    /** Run history across all of the user's connections, newest first, cursor-paged by job id. */
    async listJobs(
        userId: string,
        { limit = DEFAULT_SYNC_JOB_PAGE_SIZE, cursor }: { limit?: number; cursor?: string },
    ) {
        // One extra row tells us whether another page exists.
        const rows = await this.prisma.syncJob.findMany({
            where: { userId },
            orderBy: [{ startedAt: "desc" }, { id: "desc" }],
            take: limit + 1,
            ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
            include: SYNC_JOB_INCLUDE,
        });
        const page = rows.slice(0, limit);
        const counts = await this.linkedCounts(
            userId,
            page.flatMap((job) => job.scraperJobs.map((scraperJob) => scraperJob.id)),
        );
        return {
            items: page.map((job) => toSyncJobResponse(job, counts)),
            nextCursor: rows.length > limit ? rows[limit - 1].id : null,
        };
    }

    /** Transactions one scraper job inserted, mirrors excluded, deleted ones included (flagged). */
    async listImportedTransactions(
        userId: string,
        jobId: string,
        scraperJobId: string,
    ): Promise<ISyncImportedTransaction[]> {
        const job = await this.prisma.scraperJob.findFirst({
            where: { id: scraperJobId, syncJobId: jobId, syncJob: { userId } },
            select: { id: true },
        });
        if (!job) throw new NotFoundException("Job not found");
        const rows = await this.prisma.transaction.findMany({
            where: { scraperJobId, userId, counterpartOfId: null },
            orderBy: [{ transactionDate: "desc" }, { createdAt: "desc" }, { id: "desc" }],
            select: {
                id: true,
                description: true,
                transactionDate: true,
                amount: true,
                type: true,
                transferDirection: true,
                deletedAt: true,
                currency: { select: { code: true } },
            },
        });
        return rows.map((row) => ({
            id: row.id,
            description: row.description,
            transactionDate: row.transactionDate,
            amount: Number(row.amount),
            currencyCode: row.currency.code,
            type: row.type as ISyncImportedTransaction["type"],
            transferDirection: row.transferDirection as ISyncImportedTransaction["transferDirection"],
            deleted: row.deletedAt !== null,
        }));
    }
}
