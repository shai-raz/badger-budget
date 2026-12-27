import { randomBytes, randomUUID } from "crypto";
import {
    BadRequestException,
    ForbiddenException,
    Injectable,
    Logger,
    NotFoundException,
    UnauthorizedException,
} from "@nestjs/common";
import {
    AUTO_SYNC_KEY_BYTES,
    DEFAULT_AUTO_SYNC_DURATION_DAYS,
    autoSyncRunTokenTtlMs,
    isAutoSyncDurationAllowed,
    isAutoSyncDurationDays,
    isAutoSyncIntervalUnit,
    isCredentialErrorCode,
    type AutoSyncIntervalUnit,
    type AutoSyncSchedule,
    type NotificationContent,
} from "@badger/shared-data";
import type { IAutoSyncStatus } from "@badger/types";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";
import { CredentialCryptoService, GrantDecryptError } from "../crypto/credential-crypto.service";
import { BankSyncService } from "./bank-sync.service";
import type { CredentialSource, SyncJobSummary } from "./credential-source";
import { EnableAutoSyncDto } from "./dto/enable-auto-sync.dto";
import { AutoSyncScheduleDto } from "./dto/auto-sync-schedule.dto";
import { UpdateAutoSyncScheduleDto } from "./dto/update-auto-sync-schedule.dto";
import { AttachAutoSyncDto } from "./dto/attach-auto-sync.dto";
import { canonicalTimeZone, jitterRunAt, nextScheduledRunAt, parseAutoSyncSchedule } from "./auto-sync-schedule";
import { sha256Hex } from "../oauth/oauth-crypto";
import { PushService } from "../notifications/push.service";

/** A grant is shown as unreachable once it has missed this many runs and none has run for this long. */
export const AUTO_SYNC_UNREACHABLE_MISSES = 2;
export const AUTO_SYNC_UNREACHABLE_AFTER_MS = 24 * 3_600_000;

const DAY_MS = 86_400_000;

/** The one refusal every failed run gets, so a caller cannot tell which check failed. */
const runRejected = () => new UnauthorizedException("Auto-sync run rejected");

/** A wrong device key on attach is a 403, not a 401, so the web client does not treat it as an expired session. */
const attachKeyRejected = () => new ForbiddenException("Auto-sync device key rejected");

/** Deletes a grant and its credential copies, for a device whose subscription was removed or moved to another user. */
export async function deleteAutoSyncGrant(prisma: PrismaService, grantId: string): Promise<void> {
    await prisma.autoSyncCredential.deleteMany({ where: { grantId } });
    await prisma.autoSyncGrant.deleteMany({ where: { id: grantId } });
}

/**
 * Unlinks a grant from a device subscription that is gone for good, keeping the grant and its credential copies. The
 * subscription match is conditional, so a late failure never undoes a re-attach to a new subscription.
 */
export async function detachAutoSyncGrant(
    prisma: PrismaService,
    grantId: string,
    subscriptionId: string | null,
): Promise<void> {
    await prisma.autoSyncGrant.updateMany({
        where: { id: grantId, OR: [{ pushSubscriptionId: subscriptionId }, { pushSubscriptionId: null }] },
        data: { pushSubscriptionId: null, runTokenHash: null, runTokenExpiresAt: null },
    });
}

/**
 * "owned" while the grant's push subscription is live and belongs to its user; "removed" when it was removed or moved
 * to another user; "dead" when the row is gone or the grant has no subscription.
 */
export async function grantSubscriptionState(
    prisma: PrismaService,
    grant: { userId: string; pushSubscriptionId: string | null },
): Promise<"owned" | "dead" | "removed"> {
    if (grant.pushSubscriptionId === null) return "dead";
    const owned = await prisma.pushSubscription.findFirst({
        where: { id: grant.pushSubscriptionId, userId: grant.userId, removedAt: null },
        select: { id: true },
    });
    if (owned) return "owned";
    const row = await prisma.pushSubscription.findUnique({
        where: { id: grant.pushSubscriptionId },
        select: { id: true },
    });
    return row ? "removed" : "dead";
}

const GRANT_STATUS_SELECT = {
    id: true,
    deviceLabel: true,
    pushSubscriptionId: true,
    intervalUnit: true,
    intervalCount: true,
    windowStartMinute: true,
    windowEndMinute: true,
    runAtMinute: true,
    timeZone: true,
    durationDays: true,
    expiresAt: true,
    scheduledRunAt: true,
    lastRunAt: true,
    missedRuns: true,
    createdAt: true,
};

type GrantStatusRow = {
    id: string;
    deviceLabel: string;
    pushSubscriptionId: string | null;
    intervalUnit: string;
    intervalCount: number;
    windowStartMinute: number | null;
    windowEndMinute: number | null;
    runAtMinute: number | null;
    timeZone: string;
    durationDays: number;
    expiresAt: Date;
    scheduledRunAt: Date;
    lastRunAt: Date | null;
    missedRuns: number;
    createdAt: Date;
};

type ConnectionRef = { id: string; displayName: string };

/** The grant fields a run needs to report its result, captured when the run starts. */
type RunGrant = {
    id: string;
    userId: string;
    pushSubscriptionId: string | null;
    intervalUnit: AutoSyncIntervalUnit;
    intervalCount: number;
};

/**
 * The quiet variant, for a run that changed nothing: empty title and body; the device replaces "Syncing…" with a
 * silent notice it writes itself.
 */
function quietResult(summary: SyncJobSummary): NotificationContent {
    return {
        type: "auto-sync.result",
        title: "",
        body: "",
        url: "/",
        data: {
            quiet: true,
            newTransactions: summary.newTransactions,
            failedConnectionCount: summary.failedConnections.length,
        },
    };
}

/** A failure outranks new transactions: one failed connection is named, several are counted. */
function changedResult(summary: SyncJobSummary): NotificationContent {
    const failures = summary.failedConnections;
    const data = {
        quiet: false,
        newTransactions: summary.newTransactions,
        failedConnectionCount: failures.length,
    };
    if (failures.length === 1) {
        return {
            type: "auto-sync.result",
            title: `${failures[0].displayName} didn't sync`,
            body: "Tap for details.",
            url: "/bank-connections",
            data,
        };
    }
    if (failures.length > 1) {
        return {
            type: "auto-sync.result",
            title: `${failures.length} connections didn't sync`,
            body: "Tap for details.",
            url: "/bank-connections",
            data,
        };
    }
    return {
        type: "auto-sync.result",
        title: summary.newTransactions === 1 ? "1 new transaction" : `${summary.newTransactions} new transactions`,
        body: "",
        url: "/transactions",
        data,
    };
}

/** The schedule columns for a parsed schedule; the other unit's columns are null. */
function scheduleColumns(schedule: AutoSyncSchedule) {
    return schedule.intervalUnit === "hours"
        ? {
              windowStartMinute: schedule.windowStartMinute,
              windowEndMinute: schedule.windowEndMinute,
              runAtMinute: null,
          }
        : {
              windowStartMinute: null,
              windowEndMinute: null,
              runAtMinute: schedule.runAtMinute,
          };
}

function toStatus(
    grant: GrantStatusRow,
    included: ConnectionRef[],
    notIncluded: ConnectionRef[],
    now: Date,
): IAutoSyncStatus {
    if (!isAutoSyncIntervalUnit(grant.intervalUnit)) {
        throw new Error(`Auto-sync grant ${grant.id} has an unknown interval unit`);
    }
    if (!isAutoSyncDurationDays(grant.durationDays)) {
        throw new Error(`Auto-sync grant ${grant.id} has an unknown duration`);
    }

    const lastActivity = grant.lastRunAt ?? grant.createdAt;
    // A detached grant has no device to receive its runs, so it is unreachable from the start.
    const unreachable =
        grant.pushSubscriptionId === null ||
        (grant.missedRuns >= AUTO_SYNC_UNREACHABLE_MISSES &&
            now.getTime() - lastActivity.getTime() >= AUTO_SYNC_UNREACHABLE_AFTER_MS);

    return {
        id: grant.id,
        deviceLabel: grant.deviceLabel,
        pushSubscriptionId: grant.pushSubscriptionId,
        intervalUnit: grant.intervalUnit,
        intervalCount: grant.intervalCount,
        windowStartMinute: grant.windowStartMinute,
        windowEndMinute: grant.windowEndMinute,
        runAtMinute: grant.runAtMinute,
        timeZone: grant.timeZone,
        durationDays: grant.durationDays,
        expiresAt: grant.expiresAt.toISOString(),
        nextRunAt: grant.scheduledRunAt.toISOString(),
        lastRunAt: grant.lastRunAt ? grant.lastRunAt.toISOString() : null,
        missedRuns: grant.missedRuns,
        unreachable,
        createdAt: grant.createdAt.toISOString(),
        includedConnections: included,
        notIncludedConnections: notIncluded,
    };
}

@Injectable()
export class AutoSyncService {
    private readonly logger = new Logger(AutoSyncService.name);

    constructor(
        private readonly prisma: PrismaService,
        private readonly credentialCryptoService: CredentialCryptoService,
        private readonly bankSyncService: BankSyncService,
        private readonly pushService: PushService,
    ) {}

    /** The live grant, or null when there is none or it has expired. */
    async getStatus(userId: string, now: Date = new Date()): Promise<IAutoSyncStatus | null> {
        const grant = await this.prisma.autoSyncGrant.findFirst({
            where: { userId, expiresAt: { gt: now } },
            select: GRANT_STATUS_SELECT,
        });
        if (!grant) {
            return null;
        }
        return this.buildStatus(userId, grant, now);
    }

    /** Idempotent: deletes the grant and its credential copies, if any. */
    async disable(userId: string): Promise<void> {
        await this.prisma.$transaction(async (tx) => {
            await tx.autoSyncCredential.deleteMany({ where: { grant: { userId } } });
            await tx.autoSyncGrant.deleteMany({ where: { userId } });
        });
    }

    /** Validates the schedule; the time zone is returned in canonical form so equal zones store equal strings. */
    private parseSchedule(input: AutoSyncScheduleDto): { schedule: AutoSyncSchedule; timeZone: string } {
        const parsed = parseAutoSyncSchedule(input);
        if (parsed.ok === false) {
            throw new BadRequestException(parsed.message);
        }
        const timeZone = canonicalTimeZone(input.timeZone);
        if (timeZone === null) {
            throw new BadRequestException("Unknown time zone");
        }
        return { schedule: parsed.schedule, timeZone };
    }

    /** Replaces any existing grant: each active connection login is re-encrypted under a key only the device holds. */
    async enable(userId: string, dto: EnableAutoSyncDto, now: Date = new Date()): Promise<IAutoSyncStatus> {
        // Checked before anything else: a grant must have a live push subscription that belongs to this user.
        const pushSubscription = await this.prisma.pushSubscription.findFirst({
            where: { id: dto.pushSubscriptionId, userId, removedAt: null },
            select: { id: true },
        });
        if (!pushSubscription) {
            throw new BadRequestException("Unknown push subscription");
        }

        const { schedule, timeZone } = this.parseSchedule(dto);
        const durationDays = dto.durationDays ?? DEFAULT_AUTO_SYNC_DURATION_DAYS;
        if (!isAutoSyncDurationAllowed(durationDays, schedule.intervalUnit, schedule.intervalCount)) {
            throw new BadRequestException("Keep auto-sync on for at least two intervals");
        }

        await this.bankSyncService.verifyUserPin(userId, dto.pin);

        const connections = await this.prisma.scraperConnection.findMany({
            where: { userId, isActive: true, deletedAt: null },
            select: {
                id: true,
                displayName: true,
                credentialsCt: true,
                credentialsIv: true,
                credentialsAuthTag: true,
                credentialsSalt: true,
            },
        });
        if (connections.length === 0) {
            throw new BadRequestException("No active scraper connections");
        }

        // Everything is decrypted and re-encrypted before the transaction, so a failure stores nothing.
        const grantId = randomUUID();
        const grantKey = this.credentialCryptoService.deriveGrantKey(Buffer.from(dto.key, "base64url"), grantId);
        const credentialRows = connections.map((connection) => {
            let plaintext: string;
            try {
                plaintext = this.credentialCryptoService.decrypt(
                    {
                        ciphertext: connection.credentialsCt,
                        iv: connection.credentialsIv,
                        authTag: connection.credentialsAuthTag,
                        salt: connection.credentialsSalt,
                    },
                    dto.pin,
                );
            } catch {
                throw new BadRequestException(
                    `Can't read the saved login for "${connection.displayName}". Update its credentials and try again.`,
                );
            }
            return {
                connectionId: connection.id,
                ...this.credentialCryptoService.encryptForGrant(plaintext, grantKey, grantId, connection.id),
            };
        });

        const scheduledRunAt = nextScheduledRunAt(schedule, timeZone, now, null);
        const keyCheck = this.credentialCryptoService.createGrantKeyCheck(grantKey, grantId);

        const grant = await this.prisma.$transaction(async (tx) => {
            await tx.autoSyncCredential.deleteMany({ where: { grant: { userId } } });
            await tx.autoSyncGrant.deleteMany({ where: { userId } });

            const created = await tx.autoSyncGrant.create({
                data: {
                    id: grantId,
                    userId,
                    deviceLabel: dto.deviceLabel,
                    pushSubscriptionId: pushSubscription.id,
                    intervalUnit: schedule.intervalUnit,
                    intervalCount: schedule.intervalCount,
                    ...scheduleColumns(schedule),
                    timeZone,
                    durationDays,
                    expiresAt: new Date(now.getTime() + durationDays * DAY_MS),
                    keyCheckCt: keyCheck.ciphertext,
                    keyCheckIv: keyCheck.iv,
                    keyCheckAuthTag: keyCheck.authTag,
                    scheduledRunAt,
                    dueAt: jitterRunAt(scheduledRunAt, schedule.intervalUnit),
                },
                select: GRANT_STATUS_SELECT,
            });

            await tx.autoSyncCredential.createMany({
                data: credentialRows.map((row) => ({
                    grantId,
                    connectionId: row.connectionId,
                    ciphertext: row.ciphertext,
                    iv: row.iv,
                    authTag: row.authTag,
                })),
            });

            return created;
        });

        return this.buildStatus(userId, grant, now);
    }

    /** Changes the schedule only: no PIN, no duration change, no credential change. */
    async updateSchedule(
        userId: string,
        dto: UpdateAutoSyncScheduleDto,
        now: Date = new Date(),
    ): Promise<IAutoSyncStatus> {
        const existing = await this.prisma.autoSyncGrant.findFirst({
            where: { userId, expiresAt: { gt: now } },
            select: GRANT_STATUS_SELECT,
        });
        if (!existing) {
            throw new NotFoundException("Auto-sync is not on");
        }

        const { schedule, timeZone } = this.parseSchedule(dto);
        const durationDays = existing.durationDays;
        if (
            !isAutoSyncDurationDays(durationDays) ||
            !isAutoSyncDurationAllowed(durationDays, schedule.intervalUnit, schedule.intervalCount)
        ) {
            throw new BadRequestException("Keep auto-sync on for at least two intervals");
        }

        const scheduledRunAt = nextScheduledRunAt(schedule, timeZone, now, null);
        const updated = await this.prisma.autoSyncGrant.update({
            where: { id: existing.id },
            data: {
                intervalUnit: schedule.intervalUnit,
                intervalCount: schedule.intervalCount,
                ...scheduleColumns(schedule),
                timeZone,
                scheduledRunAt,
                dueAt: jitterRunAt(scheduledRunAt, schedule.intervalUnit),
            },
            select: GRANT_STATUS_SELECT,
        });

        return this.buildStatus(userId, updated, now);
    }

    /**
     * Re-links a grant to a live device subscription, typically after its device's subscription died and detached the
     * grant. The device key proves the device. Re-attaching restarts the schedule from now and clears any run in flight.
     */
    async attach(userId: string, dto: AttachAutoSyncDto, now: Date = new Date()): Promise<IAutoSyncStatus> {
        const grant = await this.prisma.autoSyncGrant.findFirst({
            where: { userId, expiresAt: { gt: now } },
            select: { ...GRANT_STATUS_SELECT, keyCheckCt: true, keyCheckIv: true, keyCheckAuthTag: true },
        });
        if (!grant) {
            throw new NotFoundException("Auto-sync is not on");
        }

        const deviceKey = Buffer.from(dto.key, "base64url");
        if (deviceKey.length !== AUTO_SYNC_KEY_BYTES) throw attachKeyRejected();
        const grantKey = this.credentialCryptoService.deriveGrantKey(deviceKey, grant.id);
        const keyCheck = { ciphertext: grant.keyCheckCt, iv: grant.keyCheckIv, authTag: grant.keyCheckAuthTag };
        if (!this.credentialCryptoService.verifyGrantKeyCheck(keyCheck, grantKey, grant.id)) {
            throw attachKeyRejected();
        }

        const subscription = await this.prisma.pushSubscription.findFirst({
            where: { id: dto.pushSubscriptionId, userId, removedAt: null },
            select: { id: true },
        });
        if (!subscription) {
            throw new NotFoundException("Push subscription not found");
        }
        if (grant.pushSubscriptionId === subscription.id) {
            return this.buildStatus(userId, grant, now);
        }

        if (!isAutoSyncIntervalUnit(grant.intervalUnit)) {
            throw new Error(`Auto-sync grant ${grant.id} has an unknown interval unit`);
        }
        const parsed = parseAutoSyncSchedule({
            intervalUnit: grant.intervalUnit,
            intervalCount: grant.intervalCount,
            windowStartMinute: grant.windowStartMinute,
            windowEndMinute: grant.windowEndMinute,
            runAtMinute: grant.runAtMinute,
        });
        if (parsed.ok === false) {
            throw new Error(`Auto-sync grant ${grant.id} has an invalid schedule`);
        }

        const scheduledRunAt = nextScheduledRunAt(parsed.schedule, grant.timeZone, now, null);
        const updated = await this.prisma.autoSyncGrant
            .update({
                where: { id: grant.id },
                data: {
                    pushSubscriptionId: subscription.id,
                    runTokenHash: null,
                    runTokenExpiresAt: null,
                    missedRuns: 0,
                    scheduledRunAt,
                    dueAt: jitterRunAt(scheduledRunAt, parsed.schedule.intervalUnit),
                },
                select: GRANT_STATUS_SELECT,
            })
            .catch((error: unknown): never => {
                // Deleted (turned off or re-enabled) after the read above: the same answer as the lookup.
                if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025") {
                    throw new NotFoundException("Auto-sync is not on");
                }
                throw error;
            });

        return this.buildStatus(userId, updated, now);
    }

    /**
     * Issues the one-time token a scheduled run presents; only its hash is stored. Issuing over a token that was
     * never used counts that token's run as missed.
     */
    async issueRunToken(grantId: string, now: Date = new Date()): Promise<{ token: string; expiresAt: Date }> {
        const grant = await this.prisma.autoSyncGrant.findUnique({
            where: { id: grantId },
            select: { intervalUnit: true, intervalCount: true, runTokenHash: true, expiresAt: true },
        });
        if (!grant || grant.expiresAt.getTime() <= now.getTime()) {
            throw new NotFoundException("Auto-sync is not on");
        }
        if (!isAutoSyncIntervalUnit(grant.intervalUnit)) {
            throw new Error(`Auto-sync grant ${grantId} has an unknown interval unit`);
        }

        const token = randomBytes(32).toString("base64url");
        const expiresAt = new Date(now.getTime() + autoSyncRunTokenTtlMs(grant.intervalUnit, grant.intervalCount));
        await this.prisma.autoSyncGrant.update({
            where: { id: grantId },
            data: {
                runTokenHash: sha256Hex(token),
                runTokenExpiresAt: expiresAt,
                ...(grant.runTokenHash !== null ? { missedRuns: { increment: 1 } } : {}),
            },
        });
        return { token, expiresAt };
    }

    /**
     * Starts a sync for a grant from its device key and one-time run token. Every refusal is the same 401, so the
     * caller cannot tell which check failed. Once the token is spent, the run counts as done even if the job fails.
     */
    async run(
        input: { grantId: string; key: string; runToken: string },
        now: Date = new Date(),
    ): Promise<{ jobId: string }> {
        const grant = await this.prisma.autoSyncGrant.findUnique({
            where: { id: input.grantId },
            select: {
                id: true,
                userId: true,
                expiresAt: true,
                keyCheckCt: true,
                keyCheckIv: true,
                keyCheckAuthTag: true,
                pushSubscriptionId: true,
                intervalUnit: true,
                intervalCount: true,
            },
        });
        if (!grant || grant.expiresAt.getTime() <= now.getTime()) throw runRejected();

        const deviceKey = Buffer.from(input.key, "base64url");
        if (deviceKey.length !== AUTO_SYNC_KEY_BYTES) throw runRejected();
        const grantKey = this.credentialCryptoService.deriveGrantKey(deviceKey, grant.id);
        const keyCheck = { ciphertext: grant.keyCheckCt, iv: grant.keyCheckIv, authTag: grant.keyCheckAuthTag };
        if (!this.credentialCryptoService.verifyGrantKeyCheck(keyCheck, grantKey, grant.id)) throw runRejected();
        if (!isAutoSyncIntervalUnit(grant.intervalUnit)) {
            throw new Error(`Auto-sync grant ${grant.id} has an unknown interval unit`);
        }
        const runGrant: RunGrant = {
            id: grant.id,
            userId: grant.userId,
            pushSubscriptionId: grant.pushSubscriptionId,
            intervalUnit: grant.intervalUnit,
            intervalCount: grant.intervalCount,
        };

        // A device removed, moved to another user, or detached after the token was issued: refuse before the token is spent.
        if ((await grantSubscriptionState(this.prisma, runGrant)) !== "owned") throw runRejected();

        const rows = await this.prisma.autoSyncCredential.findMany({
            where: { grantId: grant.id, connection: { deletedAt: null, isActive: true } },
            include: { connection: true },
        });

        // The token is spent even when nothing is covered, but only a run that starts a job counts as one.
        const consumed = await this.prisma.autoSyncGrant.updateMany({
            where: {
                id: grant.id,
                runTokenHash: sha256Hex(input.runToken),
                runTokenExpiresAt: { gt: now },
                expiresAt: { gt: now },
            },
            data: {
                runTokenHash: null,
                runTokenExpiresAt: null,
                ...(rows.length > 0 ? { lastRunAt: now, missedRuns: 0 } : {}),
            },
        });
        if (consumed.count !== 1) throw runRejected();
        if (rows.length === 0) {
            await this.closeSpentRun(runGrant);
            throw new BadRequestException("Nothing to sync");
        }

        // Decrypted up front so a renewal during the run cannot break it. grantKey stays inside this closure.
        const credentials = new Map<string, Record<string, string> | GrantDecryptError>();
        for (const row of rows) {
            try {
                const plaintext = this.credentialCryptoService.decryptForGrant(
                    { ciphertext: row.ciphertext, iv: row.iv, authTag: row.authTag },
                    grantKey,
                    grant.id,
                    row.connectionId,
                );
                credentials.set(row.connectionId, JSON.parse(plaintext) as Record<string, string>);
            } catch {
                credentials.set(row.connectionId, new GrantDecryptError());
            }
        }

        const source: CredentialSource = {
            resolve(connection) {
                const entry = credentials.get(connection.id) ?? new GrantDecryptError();
                if (entry instanceof GrantDecryptError) throw entry;
                return entry;
            },
            onConnectionFailed: async (connectionId, code) => {
                if (isCredentialErrorCode(code) || code === "CREDENTIALS_UNREADABLE") {
                    await this.prisma.autoSyncCredential.deleteMany({
                        where: { grantId: grant.id, connectionId },
                    });
                }
            },
            onFinished: (summary) => this.sendRunResult(runGrant, summary),
        };

        try {
            return await this.bankSyncService.startSyncJob(
                grant.userId,
                rows.map((row) => row.connection),
                source,
            );
        } catch (err) {
            // Thrown after the token was spent (for example a manual sync is running): no job will report back.
            await this.closeSpentRun(runGrant);
            throw err;
        }
    }

    /**
     * Pushes a run's result to the device that ran it, so "Syncing…" is always replaced. Auto-sync notices can't be
     * muted, so stored preferences are not consulted. A subscription that was removed, or now belongs to another user,
     * gets nothing and its grant is deleted; one that is gone for good detaches the grant instead.
     */
    private async sendRunResult(grant: RunGrant, summary: SyncJobSummary): Promise<void> {
        const state = await grantSubscriptionState(this.prisma, grant);
        if (state === "dead") {
            await detachAutoSyncGrant(this.prisma, grant.id, grant.pushSubscriptionId);
            return;
        }
        if (state === "removed") {
            await deleteAutoSyncGrant(this.prisma, grant.id);
            return;
        }

        const quiet = summary.newTransactions === 0 && summary.failedConnections.length === 0;
        const content = quiet ? quietResult(summary) : changedResult(summary);

        const results = await this.pushService.send({ subscriptionId: grant.pushSubscriptionId }, content, {
            tag: "auto-sync",
            ttl: autoSyncRunTokenTtlMs(grant.intervalUnit, grant.intervalCount) / 1000,
        });

        // The device subscription is gone for good: detach the grant so it never runs again, keeping its credentials.
        if (results.some((result) => result.outcome === "gone")) {
            await detachAutoSyncGrant(this.prisma, grant.id, grant.pushSubscriptionId);
        }
    }

    /** Closes the device's "Syncing…" for a run whose token was spent but which started no job. Never throws. */
    private async closeSpentRun(grant: RunGrant): Promise<void> {
        try {
            await this.sendRunResult(grant, { jobId: "", status: "failed", newTransactions: 0, failedConnections: [] });
        } catch (err) {
            this.logger.error(`Could not close the auto-sync notification for grant ${grant.id}`, err);
        }
    }

    /** Splits the connections into those this grant covers and those it does not (added since, or never). */
    private async buildStatus(userId: string, grant: GrantStatusRow, now: Date): Promise<IAutoSyncStatus> {
        const [credentials, connections] = await Promise.all([
            this.prisma.autoSyncCredential.findMany({
                where: { grantId: grant.id },
                select: { connectionId: true },
            }),
            this.prisma.scraperConnection.findMany({
                where: { userId, deletedAt: null },
                select: { id: true, displayName: true },
                orderBy: { createdAt: "desc" },
            }),
        ]);

        const covered = new Set(credentials.map((credential) => credential.connectionId));
        return toStatus(
            grant,
            connections.filter((connection) => covered.has(connection.id)),
            connections.filter((connection) => !covered.has(connection.id)),
            now,
        );
    }
}
