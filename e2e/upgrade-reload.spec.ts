import { expect, test, type Page } from "@playwright/test";
import { markWhatsNewSeen, signInAsDemo } from "./helpers/auth";
import { buildIdOf, serveBuild, waitForServiceWorker } from "./helpers/server";
import {
    delayAppRequests,
    failAppRequests,
    holdAppRequests,
    isInstalling,
    pageBuildId,
    stubSystemInfo,
    trackRegistrations,
    type RegistrationTracker,
} from "./helpers/sw";

// localStorage key from apps/web/app/utils/upgradeTracking.ts (PENDING_UPGRADE_KEY). The e2e tsconfig does not reach
// the web app, so it is repeated here.
const PENDING_UPGRADE_KEY = "pendingUpgrade";
const TARGET_VERSION = "9.9.9";

/** Opens the app as the demo user with its worker controlling the page; returns the registration's id and tracker. */
async function openInstalled(page: Page): Promise<{ registrations: RegistrationTracker; id: string }> {
    const registrations = await trackRegistrations(page);
    await signInAsDemo(page);
    await page.goto("/");
    await markWhatsNewSeen(page);
    await waitForServiceWorker(page);
    await expect.poll(() => registrations.ids().length).toBe(1);
    return { registrations, id: registrations.ids()[0]! };
}

/** The registration is the one the page started with: never unregistered, never replaced. */
function expectRegistrationKept(registrations: RegistrationTracker, id: string): void {
    expect(registrations.deleted()).toEqual([]);
    expect(registrations.ids()).toEqual([id]);
}

/** Records an upgrade to TARGET_VERSION started from `fromBuildId`, as the page does when it starts one. */
async function setPendingUpgrade(page: Page, fromBuildId: string): Promise<void> {
    const userId = await page.evaluate(async () => {
        const token = localStorage.getItem("access_token");
        const response = await fetch("/api/v1/auth/me", { headers: { authorization: `Bearer ${token}` } });
        return ((await response.json()) as { id: string }).id;
    });
    const pending = {
        userId,
        targetVersion: TARGET_VERSION,
        fromVersion: "0.22.0",
        fromBuildId,
        startedAt: Date.now(),
    };
    await page.evaluate(({ key, value }) => localStorage.setItem(key, value), {
        key: PENDING_UPGRADE_KEY,
        value: JSON.stringify(pending),
    });
}

/** The toast's ready message, with or without a target version. */
const readyToast = (page: Page) => page.locator(".p-toast").getByText(/is ready$/);
const toastReload = (page: Page) => page.locator(".p-toast").getByRole("button", { name: "Reload", exact: true });
/** A nav item label; the sidebar and the drawer both render one, so only the visible copy counts. */
const navLabel = (page: Page, text: string) => page.getByText(text, { exact: true }).filter({ visible: true });

/** Counts the full page loads of this page from now on. Client-side route changes are not loads. */
function countPageLoads(page: Page): () => number {
    let count = 0;
    page.on("load", () => {
        count += 1;
    });
    return () => count;
}

/**
 * A keypress that counts as the user using the page (A4). The app shell mounts after the client plugins run, so the
 * page is listening for input once the toast container is attached; a worker can start installing before that.
 */
async function useThePage(page: Page): Promise<void> {
    await page.locator(".p-toast").first().waitFor({ state: "attached" });
    await page.keyboard.press("Shift");
}

/** Waits until a new worker is downloading, then uses the page while it downloads (A4). */
async function startDownloadWhileUsing(page: Page): Promise<void> {
    await expect.poll(() => isInstalling(page)).toBe(true);
    await useThePage(page);
}

// Each test serves the build it needs (serveBuild) before it loads the app. Builds: old = v0.22.0, a = this code,
// b = this code with a different build id, so the switch from a to b is a real new version.
test.describe.serial("update flow across real builds", () => {
    test.describe.configure({ timeout: 180_000 });

    test.afterAll(() => {
        serveBuild("a");
    });

    test("AC1: an installed v0.22.0 app upgrades through its Reload and keeps its registration", async ({ page }) => {
        serveBuild("old");
        const { registrations, id } = await openInstalled(page);
        await expect.poll(() => pageBuildId(page)).toBe(buildIdOf("old"));

        // The server reports the target as running, so this tab on v0.22.0 reaches "ready".
        await stubSystemInfo(page, TARGET_VERSION);
        await setPendingUpgrade(page, buildIdOf("old"));
        await page.reload();
        await expect(readyToast(page)).toBeVisible();
        expect(await pageBuildId(page)).toBe(buildIdOf("old"));

        serveBuild("a");
        await toastReload(page).click();

        await expect.poll(() => pageBuildId(page), { timeout: 60_000 }).toBe(buildIdOf("a"));
        await expect(page.getByText(`Upgraded to v${TARGET_VERSION}`)).toBeVisible();
        expectRegistrationKept(registrations, id);
    });

    test("AC1: an installed v0.22.0 app reopened after the new build is out upgrades with its registration kept", async ({
        page,
        context,
    }) => {
        serveBuild("old");
        const { id } = await openInstalled(page);
        await stubSystemInfo(page, TARGET_VERSION);
        await setPendingUpgrade(page, buildIdOf("old"));
        await page.reload();
        await expect(readyToast(page)).toBeVisible();
        await page.close();

        // Close and reopen, leaving the app open: no Reload is tapped.
        serveBuild("a");
        const reopened = await context.newPage();
        const registrations = await trackRegistrations(reopened);
        await stubSystemInfo(reopened, TARGET_VERSION);
        await signInAsDemo(reopened);
        await reopened.goto("/");

        await expect.poll(() => pageBuildId(reopened), { timeout: 60_000 }).toBe(buildIdOf("a"));
        expectRegistrationKept(registrations, id);
    });

    test("AC2: a new build waits, its toast comes after the download, and Reload lands on it", async ({
        page,
        context,
    }) => {
        serveBuild("a");
        const { registrations, id } = await openInstalled(page);

        const hold = await holdAppRequests(context);
        serveBuild("b");
        await page.reload();
        await startDownloadWhileUsing(page);
        await expect(readyToast(page)).toBeHidden();

        hold.release();
        await expect(readyToast(page)).toBeVisible({ timeout: 60_000 });
        expect(await pageBuildId(page)).toBe(buildIdOf("a"));

        const loads = countPageLoads(page);
        await toastReload(page).click();
        await expect.poll(() => pageBuildId(page), { timeout: 60_000 }).toBe(buildIdOf("b"));
        await page.waitForTimeout(3_000);
        // One navigation for the switch: no tab reloads twice.
        expect(loads()).toBe(1);
        expectRegistrationKept(registrations, id);
    });

    test("AC3: while the new build downloads, the nav item says Downloading and offers no Reload", async ({
        page,
        context,
    }) => {
        serveBuild("a");
        const { registrations, id } = await openInstalled(page);
        await stubSystemInfo(page, TARGET_VERSION);
        await setPendingUpgrade(page, buildIdOf("a"));

        const hold = await holdAppRequests(context);
        serveBuild("b");
        await page.reload();
        await expect.poll(() => isInstalling(page)).toBe(true);

        await expect(navLabel(page, `Downloading v${TARGET_VERSION}…`)).toBeVisible();
        await expect(navLabel(page, `Reload to v${TARGET_VERSION}`)).toHaveCount(0);
        await expect(toastReload(page)).toHaveCount(0);

        await useThePage(page);
        hold.release();
        await expect(readyToast(page)).toBeVisible({ timeout: 60_000 });
        await toastReload(page).click();
        await expect.poll(() => pageBuildId(page), { timeout: 60_000 }).toBe(buildIdOf("b"));
        expectRegistrationKept(registrations, id);
    });

    test("AC4: a slow download never unregisters the worker, and it finishes", async ({ page, context }) => {
        serveBuild("a");
        const { registrations, id } = await openInstalled(page);

        const slow = await delayAppRequests(context, 100);
        serveBuild("b");
        await page.reload();
        await expect.poll(() => isInstalling(page)).toBe(true);

        // Untouched page: the finished download switches it (A4).
        await expect.poll(() => pageBuildId(page), { timeout: 150_000 }).toBe(buildIdOf("b"));
        await slow();
        expectRegistrationKept(registrations, id);
    });

    test("AC5: with a version waiting, a tab opened later switches, and the other tab follows", async ({
        page,
        context,
    }) => {
        serveBuild("a");
        const { registrations, id } = await openInstalled(page);

        const hold = await holdAppRequests(context);
        serveBuild("b");
        await page.reload();
        await startDownloadWhileUsing(page);
        hold.release();
        await expect(readyToast(page)).toBeVisible({ timeout: 60_000 });
        expect(await pageBuildId(page)).toBe(buildIdOf("a"));

        const second = await context.newPage();
        await signInAsDemo(second);
        await second.goto("/");

        await expect.poll(() => pageBuildId(second), { timeout: 60_000 }).toBe(buildIdOf("b"));
        await expect.poll(() => pageBuildId(page), { timeout: 60_000 }).toBe(buildIdOf("b"));
        expectRegistrationKept(registrations, id);
    });

    test("AC6: a download that finishes on an untouched page switches it without a toast", async ({
        page,
        context,
    }) => {
        serveBuild("a");
        const { registrations, id } = await openInstalled(page);

        const hold = await holdAppRequests(context);
        serveBuild("b");
        await page.reload();
        await expect.poll(() => isInstalling(page)).toBe(true);
        hold.release();

        await expect.poll(() => pageBuildId(page), { timeout: 60_000 }).toBe(buildIdOf("b"));
        await expect(page.locator(".p-toast-message")).toHaveCount(0);
        expectRegistrationKept(registrations, id);
    });

    test("AC6: a download that finishes on a page the user has touched shows the toast and waits for Reload", async ({
        page,
        context,
    }) => {
        serveBuild("a");
        const { registrations, id } = await openInstalled(page);

        const hold = await holdAppRequests(context);
        serveBuild("b");
        await page.reload();
        await startDownloadWhileUsing(page);
        hold.release();

        await expect(readyToast(page)).toBeVisible({ timeout: 60_000 });
        // The user has used the page, so nothing switches under them while the toast is up.
        await page.waitForTimeout(3_000);
        expect(await pageBuildId(page)).toBe(buildIdOf("a"));

        await toastReload(page).click();
        await expect.poll(() => pageBuildId(page), { timeout: 60_000 }).toBe(buildIdOf("b"));
        expectRegistrationKept(registrations, id);
    });

    test("AC7: the first install does not reload the page", async ({ page }) => {
        const registrations = await trackRegistrations(page);
        const loads = countPageLoads(page);
        serveBuild("a");
        await signInAsDemo(page);
        await page.goto("/");

        await expect
            .poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null), { timeout: 60_000 })
            .toBe(true);
        await page.waitForTimeout(3_000);
        expect(loads()).toBe(1);
        expect(registrations.ids()).toHaveLength(1);
    });

    test("a failed download keeps Downloading, retries after a backoff, and then offers Reload", async ({
        page,
        context,
    }) => {
        serveBuild("a");
        const { registrations, id } = await openInstalled(page);
        await stubSystemInfo(page, TARGET_VERSION);
        await setPendingUpgrade(page, buildIdOf("a"));

        // The new build's precache requests fail, so its install goes redundant (the worker script still loads).
        const failing = await failAppRequests(context);
        serveBuild("b");
        await page.reload();
        await expect(navLabel(page, `Downloading v${TARGET_VERSION}…`)).toBeVisible();

        await page.waitForTimeout(5_000);
        await expect(navLabel(page, `Downloading v${TARGET_VERSION}…`)).toBeVisible();
        await expect(readyToast(page)).toHaveCount(0);
        await expect(toastReload(page)).toHaveCount(0);

        // The page is in use, so the retry's download shows the toast rather than switching. The retry comes after
        // the 10 s first backoff.
        await useThePage(page);
        await failing();
        await expect(readyToast(page)).toBeVisible({ timeout: 30_000 });
        expect(await pageBuildId(page)).toBe(buildIdOf("a"));

        await toastReload(page).click();
        await expect.poll(() => pageBuildId(page), { timeout: 60_000 }).toBe(buildIdOf("b"));
        expectRegistrationKept(registrations, id);
    });
});
