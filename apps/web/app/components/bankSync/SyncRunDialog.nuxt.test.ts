import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mountSuspended } from "@nuxt/test-utils/runtime";
import { useNuxtApp, useRouter } from "#app";
import { flushPromises, type VueWrapper } from "@vue/test-utils";
import { nextTick, type Ref } from "vue";
import type { IScraperConnectionResponse, IScraperJob, ISyncImportedTransaction, ISyncJob } from "@badger/types";
import SyncRunDialog from "./SyncRunDialog.vue";
import { useSyncRunDialog } from "../../composables/bankSync/useSyncRunDialog";
import { syncErrorCopy } from "../../utils/syncErrors";

const api = vi.hoisted(() => ({
    getSyncJob: vi.fn(),
    getScraperConnections: vi.fn(),
    getSyncImportedTransactions: vi.fn(),
}));
const toastAdd = vi.hoisted(() => vi.fn());
const flow = vi.hoisted(() => ({ requestSync: vi.fn(), busy: null as Ref<boolean> | null }));
const editor = vi.hoisted(() => ({ openEdit: vi.fn() }));

// The real queries run against this fake API; the sync flow and toast are stubbed.
vi.mock("../../composables/useApiClient", () => ({ useApiClient: () => api }));
// The sync flow is stubbed with a settable busy flag, and the connection editor with a spy for Update login.
vi.mock("../../composables/bankSync/useBankSyncFlow", async () => {
    const { ref } = await import("vue");
    flow.busy = ref(false);
    return { useBankSyncFlow: () => ({ requestSync: flow.requestSync, busy: flow.busy }) };
});
vi.mock("../../composables/bankSync/useConnectionEditor", () => ({ useConnectionEditor: () => editor }));
vi.mock("primevue/usetoast", () => ({ useToast: () => ({ add: toastAdd }) }));

const RAW_ERROR = "Login failed: invalid credentials for user ***";

const connection = (id: string, displayName: string, companyId: string): IScraperConnectionResponse => ({
    id,
    companyId,
    displayName,
    scrapeLookbackDays: 30,
    isActive: true,
    lastSyncedAt: null,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    latestJob: null,
});

const connections = [
    connection("conn-a", "Visa Cal", "visaCal"),
    connection("conn-b", "Hapoalim", "hapoalim"),
    connection("conn-c", "Leumi", "leumi"),
];

const scraperJob = (overrides: Partial<IScraperJob>): IScraperJob => ({
    id: "job-a",
    syncJobId: "run-1",
    scraperConnectionId: "conn-a",
    companyId: "visaCal",
    displayName: "Visa Cal",
    status: "success",
    transactionsSynced: 12,
    accountsSynced: 1,
    linkedTransactionCount: 0,
    error: null,
    errorCode: null,
    startedAt: new Date("2026-03-01T10:00:00Z"),
    finishedAt: new Date("2026-03-01T10:00:30Z"),
    createdAt: new Date("2026-03-01T10:00:00Z"),
    ...overrides,
});

const run: ISyncJob = {
    id: "run-1",
    userId: "user-1",
    status: "partial",
    transactionsSynced: 12,
    accountsSynced: 1,
    error: null,
    startedAt: new Date("2026-03-01T10:00:00Z"),
    finishedAt: new Date("2026-03-01T10:01:05Z"),
    createdAt: new Date("2026-03-01T10:00:00Z"),
    scraperJobs: [
        scraperJob({ id: "job-a", scraperConnectionId: "conn-a", displayName: "Visa Cal", status: "success" }),
        scraperJob({
            id: "job-b",
            scraperConnectionId: "conn-b",
            companyId: "hapoalim",
            displayName: "Hapoalim",
            status: "failed",
            transactionsSynced: 0,
            error: RAW_ERROR,
            errorCode: "INVALID_PASSWORD",
        }),
        scraperJob({
            id: "job-c",
            scraperConnectionId: "conn-c",
            companyId: "leumi",
            displayName: "Leumi",
            status: "failed",
            transactionsSynced: 0,
            error: "Timeout after 90000ms",
            errorCode: "TIMEOUT",
        }),
    ],
};

const mounted: VueWrapper[] = [];

// The dialog teleports to <body>, so its rows are queried there rather than through the wrapper.
const failedRowButtons = () => Array.from(document.body.querySelectorAll<HTMLButtonElement>("button[aria-expanded]"));
const failedRowButton = (name: string) => failedRowButtons().find((b) => b.textContent?.includes(name)) ?? null;
const technicalDetailsToggle = () =>
    Array.from(document.body.querySelectorAll<HTMLButtonElement>("button")).find(
        (b) => b.textContent?.trim() === "Technical details",
    ) ?? null;

async function openDialog(options: { expandConnectionId?: string } = {}) {
    const wrapper = await mountSuspended(SyncRunDialog);
    mounted.push(wrapper);
    useSyncRunDialog().open("run-1", options);
    await vi.waitFor(() => expect(failedRowButton("Hapoalim")).not.toBeNull());
    return wrapper;
}

// The dialog's open state is in the route query, so tests assert on the router rather than on component state.
const routeQuery = () => useRouter().currentRoute.value.query;

beforeEach(async () => {
    vi.clearAllMocks();
    flow.busy!.value = false;
    // The query client is shared across mounts in this file, so each test starts from an empty cache and a closed dialog.
    useNuxtApp().$queryClient.clear();
    useSyncRunDialog().state.value = { jobId: null, expandConnectionId: null };
    await useRouter().replace({ query: {} });
    api.getSyncJob.mockResolvedValue(run);
    api.getScraperConnections.mockResolvedValue(connections);
    api.getSyncImportedTransactions.mockResolvedValue([]);
});

afterEach(() => {
    mounted.splice(0).forEach((wrapper) => wrapper.unmount());
});

describe("SyncRunDialog failed rows", () => {
    it("renders failed rows collapsed by default", async () => {
        await openDialog();

        expect(failedRowButton("Hapoalim")?.getAttribute("aria-expanded")).toBe("false");
        expect(failedRowButton("Leumi")?.getAttribute("aria-expanded")).toBe("false");
        expect(document.body.textContent).not.toContain(syncErrorCopy("INVALID_PASSWORD").explain);
    });

    it("renders the row of expandConnectionId expanded", async () => {
        await openDialog({ expandConnectionId: "conn-b" });

        expect(failedRowButton("Hapoalim")?.getAttribute("aria-expanded")).toBe("true");
        expect(document.body.textContent).toContain(syncErrorCopy("INVALID_PASSWORD").explain);
        expect(failedRowButton("Leumi")?.getAttribute("aria-expanded")).toBe("false");
    });

    it("expands a collapsed failed row when its header is clicked", async () => {
        await openDialog();

        failedRowButton("Leumi")?.click();

        await vi.waitFor(() => expect(failedRowButton("Leumi")?.getAttribute("aria-expanded")).toBe("true"));
        expect(document.body.textContent).toContain(syncErrorCopy("TIMEOUT").explain);
        expect(failedRowButton("Hapoalim")?.getAttribute("aria-expanded")).toBe("false");
    });

    it("gives success rows no expand button", async () => {
        await openDialog();

        const successButtons = Array.from(document.body.querySelectorAll<HTMLButtonElement>("button")).filter((b) =>
            b.textContent?.includes("Visa Cal"),
        );
        expect(successButtons).toHaveLength(0);
        expect(failedRowButtons()).toHaveLength(2);
    });

    it("reveals the raw error under Technical details", async () => {
        await openDialog({ expandConnectionId: "conn-b" });

        expect(document.body.querySelector("pre")).toBeNull();
        await vi.waitFor(() => expect(technicalDetailsToggle()).not.toBeNull());
        technicalDetailsToggle()?.click();

        await vi.waitFor(() => expect(document.body.querySelector("pre")?.textContent).toContain(RAW_ERROR));
    });
});

// Dialog-wide buttons by their visible label (the row action and Technical details live in the teleported dialog).
const actionButton = (label: string) =>
    Array.from(document.body.querySelectorAll<HTMLButtonElement>("button")).find(
        (b) => b.textContent?.trim() === label,
    ) ?? null;
const copyButton = () => document.body.querySelector<HTMLButtonElement>('button[aria-label="Copy technical details"]');

// happy-dom never finishes the Dialog's leave transition, so these tests emit the after-hide that PrimeVue emits once
// it has. Actions wait for that event, which is what the close-then-act handoff relies on.
const finishHide = (wrapper: VueWrapper) => wrapper.findComponent({ name: "Dialog" }).vm.$emit("after-hide");

describe("SyncRunDialog actions", () => {
    it("gives Update login its key icon and Retry its refresh icon", async () => {
        await openDialog({ expandConnectionId: "conn-b" });
        await vi.waitFor(() => expect(actionButton("Update login")).not.toBeNull());
        expect(actionButton("Update login")?.querySelector(".pi-key")).not.toBeNull();

        failedRowButton("Leumi")?.click();
        await vi.waitFor(() => expect(actionButton("Retry")).not.toBeNull());
        expect(actionButton("Retry")?.querySelector(".pi-refresh")).not.toBeNull();
    });

    it("Retry closes the dialog, then requests a sync once it has hidden", async () => {
        const wrapper = await openDialog();
        failedRowButton("Leumi")?.click();
        await vi.waitFor(() => expect(actionButton("Retry")).not.toBeNull());

        actionButton("Retry")?.click();
        await nextTick();

        await vi.waitFor(() => expect(routeQuery().sync).toBeUndefined());
        expect(flow.requestSync).not.toHaveBeenCalled();
        finishHide(wrapper);
        expect(flow.requestSync).toHaveBeenCalledWith({ connectionId: "conn-c" });
    });

    it("Update login closes the dialog, then opens the connection on its login field", async () => {
        const wrapper = await openDialog({ expandConnectionId: "conn-b" });
        await vi.waitFor(() => expect(actionButton("Update login")).not.toBeNull());

        actionButton("Update login")?.click();
        await nextTick();

        expect(editor.openEdit).not.toHaveBeenCalled();
        finishHide(wrapper);
        expect(editor.openEdit).toHaveBeenCalledWith(expect.objectContaining({ id: "conn-b" }), { updateLogin: true });
        expect(flow.requestSync).not.toHaveBeenCalled();
    });

    it("shows Update login but no Retry for a paused connection", async () => {
        api.getScraperConnections.mockResolvedValue(connections.map((c) => ({ ...c, isActive: false })));
        await openDialog({ expandConnectionId: "conn-b" });
        await vi.waitFor(() => expect(actionButton("Update login")).not.toBeNull());

        failedRowButton("Leumi")?.click();

        await vi.waitFor(() => expect(failedRowButton("Leumi")?.getAttribute("aria-expanded")).toBe("true"));
        expect(actionButton("Retry")).toBeNull();
    });

    it("shows no action for an account the bank blocked", async () => {
        api.getSyncJob.mockResolvedValue({
            ...run,
            scraperJobs: [
                ...run.scraperJobs.slice(0, 2),
                scraperJob({
                    id: "job-c",
                    scraperConnectionId: "conn-c",
                    companyId: "leumi",
                    displayName: "Leumi",
                    status: "failed",
                    error: "Account blocked",
                    errorCode: "ACCOUNT_BLOCKED",
                }),
            ],
        });
        await openDialog({ expandConnectionId: "conn-b" });
        failedRowButton("Leumi")?.click();
        await vi.waitFor(() => expect(document.body.textContent).toContain(syncErrorCopy("ACCOUNT_BLOCKED").explain));
        // Connections load in the background; wait for them so a missing action is not just missing data.
        await vi.waitFor(() => expect(api.getScraperConnections).toHaveBeenCalled());
        await flushPromises();

        expect(actionButton("Retry")).toBeNull();
        expect(actionButton("Update login")).not.toBeNull();
    });

    it("disables Retry while another sync is running, as the failure strip does", async () => {
        flow.busy!.value = true;
        await openDialog({ expandConnectionId: "conn-b" });
        await vi.waitFor(() => expect(actionButton("Update login")).not.toBeNull());
        failedRowButton("Leumi")?.click();
        await vi.waitFor(() => expect(actionButton("Retry")).not.toBeNull());

        expect(actionButton("Retry")?.disabled).toBe(true);
        expect(actionButton("Update login")?.disabled).toBe(false);
    });

    it("copies the raw error from Technical details", async () => {
        const writeText = vi.fn().mockResolvedValue(undefined);
        Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
        try {
            await openDialog({ expandConnectionId: "conn-b" });
            await vi.waitFor(() => expect(technicalDetailsToggle()).not.toBeNull());
            technicalDetailsToggle()?.click();
            await vi.waitFor(() => expect(copyButton()).not.toBeNull());

            copyButton()?.click();

            await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith(RAW_ERROR));
            expect(toastAdd).toHaveBeenCalledWith(expect.objectContaining({ severity: "success" }));
        } finally {
            Reflect.deleteProperty(navigator, "clipboard");
        }
    });

    it("drops the run once the dialog has hidden, so its query stops polling", async () => {
        const wrapper = await openDialog();

        useSyncRunDialog().close();
        await nextTick();
        expect(useSyncRunDialog().state.value.jobId).toBe("run-1");

        finishHide(wrapper);
        expect(useSyncRunDialog().state.value.jobId).toBeNull();
    });
});

describe("SyncRunDialog URL state", () => {
    it("shows the run a ?sync= query names, and nothing without one", async () => {
        const wrapper = await mountSuspended(SyncRunDialog);
        mounted.push(wrapper);
        expect(failedRowButton("Hapoalim")).toBeNull();

        await useRouter().replace({ query: { sync: "run-1" } });

        await vi.waitFor(() => expect(failedRowButton("Hapoalim")).not.toBeNull());
        expect(api.getSyncJob).toHaveBeenCalledWith("run-1");
    });

    it("renders the failed row named by ?open= expanded", async () => {
        const wrapper = await mountSuspended(SyncRunDialog);
        mounted.push(wrapper);

        await useRouter().replace({ query: { sync: "run-1", open: "job-b" } });

        await vi.waitFor(() => expect(failedRowButton("Hapoalim")?.getAttribute("aria-expanded")).toBe("true"));
        expect(failedRowButton("Leumi")?.getAttribute("aria-expanded")).toBe("false");
    });

    it("Close removes sync and open but keeps unrelated query keys", async () => {
        const wrapper = await mountSuspended(SyncRunDialog);
        mounted.push(wrapper);
        await useRouter().replace({ query: { from: "2026-07", sync: "run-1", open: "job-b" } });
        await vi.waitFor(() => expect(actionButton("Close")).not.toBeNull());

        actionButton("Close")?.click();

        await vi.waitFor(() => expect(routeQuery()).toEqual({ from: "2026-07" }));
    });

    it("open(jobId, { expandConnectionId }) writes the failed job's id to ?open= once the run loads", async () => {
        await openDialog({ expandConnectionId: "conn-b" });

        await vi.waitFor(() => expect(routeQuery().open).toBe("job-b"));
        expect(routeQuery().sync).toBe("run-1");
    });

    it("toggling a failed row adds and removes its id in ?open=", async () => {
        await openDialog();

        failedRowButton("Leumi")?.click();
        await vi.waitFor(() => expect(routeQuery().open).toBe("job-c"));

        failedRowButton("Leumi")?.click();
        await vi.waitFor(() => expect(routeQuery().open).toBeUndefined());
    });

    it("writes open, toggle and close with replace, so Back cannot reopen the dialog", async () => {
        const push = vi.spyOn(useRouter(), "push");
        const replace = vi.spyOn(useRouter(), "replace");
        try {
            await openDialog();
            failedRowButton("Leumi")?.click();
            await vi.waitFor(() => expect(routeQuery().open).toBe("job-c"));
            actionButton("Close")?.click();
            await vi.waitFor(() => expect(routeQuery().sync).toBeUndefined());

            expect(push).not.toHaveBeenCalled();
            expect(replace).toHaveBeenCalled();
        } finally {
            push.mockRestore();
            replace.mockRestore();
        }
    });

    it("shows the load error at once for a 404, without retrying", async () => {
        api.getSyncJob.mockRejectedValue(Object.assign(new Error("Not Found"), { response: { status: 404 } }));
        const wrapper = await mountSuspended(SyncRunDialog);
        mounted.push(wrapper);

        useSyncRunDialog().open("run-1");

        await vi.waitFor(() => expect(document.body.textContent).toContain("Couldn't load this sync."));
        expect(api.getSyncJob).toHaveBeenCalledTimes(1);
    });
});

const imported = (id: string): ISyncImportedTransaction => ({
    id,
    description: `Purchase ${id}`,
    transactionDate: new Date("2026-03-01T00:00:00Z"),
    amount: 20,
    currencyCode: "ILS",
    type: "expense",
    transferDirection: null,
    deleted: false,
});
const importedRows = (count: number) => Array.from({ length: count }, (_, i) => imported(`t-${i}`));

// Renders a run with the given scraper jobs and waits for its rows.
async function openRun(scraperJobs: IScraperJob[]) {
    api.getSyncJob.mockResolvedValue({ ...run, scraperJobs });
    const wrapper = await mountSuspended(SyncRunDialog);
    mounted.push(wrapper);
    useSyncRunDialog().open("run-1");
    await vi.waitFor(() => expect(rowFor("Visa Cal") ?? rowFor("Hapoalim") ?? rowFor("Leumi")).not.toBeNull());
    return wrapper;
}

// A dialog row by the connection name it shows; expandable rows are buttons, the rest plain divs.
const rowFor = (name: string) =>
    Array.from(document.body.querySelectorAll("li")).find((li) => li.textContent?.includes(name)) ?? null;
const rowButtonFor = (name: string) => rowFor(name)?.querySelector("button") ?? null;
const listLines = (jobId: string) => document.querySelectorAll(`#sync-run-job-${jobId} li`);
const OLDER_NOTE = "The list of transactions isn't available for this sync.";

describe("SyncRunDialog imported transactions", () => {
    it("shows N new and a chevron on a success row with linked transactions", async () => {
        await openRun([
            scraperJob({ id: "job-a", displayName: "Visa Cal", transactionsSynced: 12, linkedTransactionCount: 3 }),
        ]);

        const button = rowButtonFor("Visa Cal");
        expect(button?.getAttribute("aria-expanded")).toBe("false");
        expect(button?.querySelector(".pi-chevron-right")).not.toBeNull();
        expect(button?.textContent).toContain("3 new");
        // A native button, not PrimeVue's Button, which a dynamic `button` tag would resolve to.
        expect(button?.classList.contains("p-button")).toBe(false);
    });

    it("shows No new with no button for a success row that added nothing", async () => {
        await openRun([
            scraperJob({ id: "job-a", displayName: "Visa Cal", transactionsSynced: 0, linkedTransactionCount: 0 }),
        ]);

        expect(rowFor("Visa Cal")?.textContent).toContain("No new");
        expect(rowButtonFor("Visa Cal")).toBeNull();
        expect(document.body.textContent).not.toContain(OLDER_NOTE);
    });

    it("requests nothing until a row is expanded, then lists its transactions", async () => {
        api.getSyncImportedTransactions.mockResolvedValue(importedRows(3));
        await openRun([
            scraperJob({ id: "job-a", displayName: "Visa Cal", transactionsSynced: 3, linkedTransactionCount: 3 }),
        ]);
        expect(api.getSyncImportedTransactions).not.toHaveBeenCalled();

        rowButtonFor("Visa Cal")?.click();

        await vi.waitFor(() => expect(listLines("job-a")).toHaveLength(3));
        expect(api.getSyncImportedTransactions).toHaveBeenCalledTimes(1);
        expect(api.getSyncImportedTransactions).toHaveBeenCalledWith("run-1", "job-a");
        expect(rowButtonFor("Visa Cal")?.getAttribute("aria-expanded")).toBe("true");
    });

    it("keeps two rows open at once", async () => {
        api.getSyncImportedTransactions.mockResolvedValue(importedRows(2));
        await openRun([
            scraperJob({ id: "job-a", displayName: "Visa Cal", transactionsSynced: 2, linkedTransactionCount: 2 }),
            scraperJob({
                id: "job-c",
                scraperConnectionId: "conn-c",
                companyId: "leumi",
                displayName: "Leumi",
                transactionsSynced: 2,
                linkedTransactionCount: 2,
            }),
        ]);

        rowButtonFor("Visa Cal")?.click();
        await vi.waitFor(() => expect(rowButtonFor("Visa Cal")?.getAttribute("aria-expanded")).toBe("true"));
        rowButtonFor("Leumi")?.click();

        await vi.waitFor(() => expect(rowButtonFor("Leumi")?.getAttribute("aria-expanded")).toBe("true"));
        expect(rowButtonFor("Visa Cal")?.getAttribute("aria-expanded")).toBe("true");
        await vi.waitFor(() => expect(listLines("job-c")).toHaveLength(2));
        expect(listLines("job-a")).toHaveLength(2);
    });

    it("gives an older sync no chevron and shows the note", async () => {
        await openRun([
            scraperJob({ id: "job-a", displayName: "Visa Cal", transactionsSynced: 5, linkedTransactionCount: 0 }),
        ]);

        expect(rowFor("Visa Cal")?.textContent).toContain("5 new");
        expect(rowButtonFor("Visa Cal")).toBeNull();
        expect(document.body.textContent).toContain(OLDER_NOTE);
    });

    it("shows N new beside the error icon and opens a failed row to its error body and list", async () => {
        api.getSyncImportedTransactions.mockResolvedValue(importedRows(2));
        await openRun([
            scraperJob({
                id: "job-b",
                scraperConnectionId: "conn-b",
                companyId: "hapoalim",
                displayName: "Hapoalim",
                status: "failed",
                transactionsSynced: 0,
                linkedTransactionCount: 2,
                error: RAW_ERROR,
                errorCode: "INVALID_PASSWORD",
            }),
        ]);

        const button = rowButtonFor("Hapoalim");
        expect(button?.textContent).toContain("2 new");
        expect(button?.querySelector(".pi-exclamation-circle")).not.toBeNull();

        button?.click();

        await vi.waitFor(() => expect(listLines("job-b")).toHaveLength(2));
        expect(document.getElementById("sync-run-job-job-b")?.textContent).toContain(
            syncErrorCopy("INVALID_PASSWORD").explain,
        );
    });

    it("opens a failed row with nothing linked to its error body alone", async () => {
        await openRun([
            scraperJob({
                id: "job-b",
                scraperConnectionId: "conn-b",
                companyId: "hapoalim",
                displayName: "Hapoalim",
                status: "failed",
                transactionsSynced: 0,
                linkedTransactionCount: 0,
                error: RAW_ERROR,
                errorCode: "INVALID_PASSWORD",
            }),
        ]);

        expect(rowFor("Hapoalim")?.textContent).not.toMatch(/\d+ new|No new/);
        rowButtonFor("Hapoalim")?.click();

        await vi.waitFor(() => expect(document.body.textContent).toContain(syncErrorCopy("INVALID_PASSWORD").explain));
        expect(listLines("job-b")).toHaveLength(0);
        expect(api.getSyncImportedTransactions).not.toHaveBeenCalled();
    });

    it("lists the linked transactions of an interrupted failed job", async () => {
        api.getSyncImportedTransactions.mockResolvedValue(importedRows(3));
        await openRun([
            scraperJob({
                id: "job-a",
                displayName: "Visa Cal",
                status: "failed",
                transactionsSynced: 0,
                linkedTransactionCount: 3,
                error: "Interrupted",
                errorCode: "INTERRUPTED",
            }),
        ]);

        expect(rowButtonFor("Visa Cal")?.textContent).toContain("3 new");
        rowButtonFor("Visa Cal")?.click();

        await vi.waitFor(() => expect(listLines("job-a")).toHaveLength(3));
    });

    it("shows Waiting and Syncing… on pending and running rows, which do not expand", async () => {
        await openRun([
            scraperJob({ id: "job-a", displayName: "Visa Cal", status: "pending", transactionsSynced: 0 }),
            scraperJob({
                id: "job-c",
                scraperConnectionId: "conn-c",
                companyId: "leumi",
                displayName: "Leumi",
                status: "running",
                transactionsSynced: 0,
            }),
        ]);

        expect(rowFor("Visa Cal")?.textContent).toContain("Waiting");
        expect(rowButtonFor("Visa Cal")).toBeNull();
        expect(rowFor("Leumi")?.textContent).toContain("Syncing…");
        expect(rowButtonFor("Leumi")).toBeNull();
    });
});
