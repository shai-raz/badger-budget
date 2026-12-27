import type { BrowserContext, Page, Route } from "@playwright/test";

// Service-worker helpers for the update-flow specs: which build a page runs, what happens to the registration, and how
// to slow, hold or fail the new build's download.

/** The Nuxt build id the loaded page was rendered from; null while a navigation is in flight, so a poll retries. */
export const pageBuildId = (page: Page): Promise<string | null> =>
    page
        .evaluate(
            () =>
                (window as unknown as { __NUXT__?: { config?: { app?: { buildId?: string } } } }).__NUXT__?.config?.app
                    ?.buildId ?? null,
        )
        .catch(() => null);

export interface RegistrationTracker {
    /** Ids of the registrations that exist now. */
    ids(): string[];
    /** Ids of registrations the browser has deleted (unregister). */
    deleted(): string[];
}

/**
 * Records the page's service-worker registrations over CDP (ServiceWorker.workerRegistrationUpdated). A registration keeps
 * its id across updates and reloads; unregistering deletes it, and a later registration gets a new id. Attach before the
 * worker is registered.
 */
export async function trackRegistrations(page: Page): Promise<RegistrationTracker> {
    const cdp = await page.context().newCDPSession(page);
    const seen = new Map<string, boolean>();
    cdp.on("ServiceWorker.workerRegistrationUpdated", (event: { registrations: RegistrationInfo[] }) => {
        for (const registration of event.registrations) seen.set(registration.registrationId, registration.isDeleted);
    });
    await cdp.send("ServiceWorker.enable");
    return {
        ids: () => [...seen].filter(([, deleted]) => !deleted).map(([id]) => id),
        deleted: () => [...seen].filter(([, deleted]) => deleted).map(([id]) => id),
    };
}

interface RegistrationInfo {
    registrationId: string;
    isDeleted: boolean;
}

/** Whether the page's registration is downloading a new worker (its `installing` is set). */
export const isInstalling = (page: Page): Promise<boolean> =>
    page.evaluate(async () => !!(await navigator.serviceWorker.getRegistration())?.installing).catch(() => false);

/** A GET /system/info body that reports `version` as the running version, with the latest release unchanged. */
export const systemInfo = (version: string) => ({
    version,
    commit: null,
    latest: version,
    updateAvailable: false,
    updateComparable: true,
    checkedAt: new Date().toISOString(),
    updateCheckEnabled: false,
    upgradeAvailable: false,
    releaseUrl: null,
});

/** Stubs GET /system/info on the page: the server reports `version` as running, so an upgrade to it reads as live. */
export async function stubSystemInfo(page: Page, version: string): Promise<void> {
    await page.route("**/api/v1/system/info", (route) => route.fulfill({ json: systemInfo(version) }));
}

/**
 * The worker script and the scripts it imports when it starts. Never held, delayed or failed: the worker must start
 * before its precache download, which is what the helpers below act on.
 */
const isWorkerScript = (pathname: string): boolean =>
    pathname === "/sw.js" || /^\/(workbox-[\w-]+\.js|sw-push\.js)$/.test(pathname);

/** Routes every web-app request that is not the API or the worker script through `handler`; returns the unroute. */
async function onAppRequests(
    context: BrowserContext,
    handler: (route: Route) => Promise<void>,
): Promise<() => Promise<void>> {
    const route = async (request: Route) => {
        const { pathname } = new URL(request.request().url());
        if (pathname.startsWith("/api/") || isWorkerScript(pathname)) return request.fallback();
        await handler(request);
    };
    await context.route("**/*", route);
    return () => context.unroute("**/*", route);
}

/**
 * Holds every web-app request (the page's and the worker's precache downloads) until `release()`. While held, a new
 * build's download is in progress. Returns the release and the unroute.
 */
export async function holdAppRequests(context: BrowserContext): Promise<{ release(): void }> {
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    // Stays registered after release (it then passes requests straight through): unrouting while requests are held
    // leaves them unhandled.
    await onAppRequests(context, async (route) => {
        await gate;
        await route.continue();
    });
    return { release: () => open() };
}

/** Delays every web-app request by `ms`. Returns the unroute. */
export function delayAppRequests(context: BrowserContext, ms: number): Promise<() => Promise<void>> {
    return onAppRequests(context, async (route) => {
        await new Promise((resolve) => setTimeout(resolve, ms));
        await route.continue();
    });
}

/** Fails every web-app request. Returns the unroute. */
export function failAppRequests(context: BrowserContext): Promise<() => Promise<void>> {
    return onAppRequests(context, (route) => route.abort());
}
