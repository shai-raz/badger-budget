import type { SwState } from "./swUpdate";

/** How long Reload waits for the waiting worker to take over before it reloads the page itself. */
export const RELOAD_SWAP_TIMEOUT_MS = 10_000;

export interface ReloadNowDeps {
    /** The page's service-worker state when Reload was pressed. */
    state: SwState;
    /** Posts SKIP_WAITING to the waiting worker; false when none is waiting. */
    activateWaiting: () => boolean;
    /** Looks for a new worker and resolves once the check has ended. */
    checkForUpdate: () => Promise<void>;
    /** Resolves true when the controlling worker changes within `ms`, false when it does not. */
    controllerChanged: (ms: number) => Promise<boolean>;
    /** Records that a plain reload is about to be made from this build. Passed only while the upgrade is live. */
    markPlainReload?: () => void;
    reload: () => void;
}

/**
 * The user's Reload action. A waiting worker is switched to at once: the page's controllerchange listener reloads the
 * tab, and this reloads it only if that never happens. Without a waiting worker, a plain reload is made (it is what
 * the upgrade needs, so it is recorded first). While a check or download is still running, Reload only checks again.
 * The registration is never removed.
 */
export async function reloadNow(deps: ReloadNowDeps): Promise<void> {
    switch (deps.state) {
        case "waiting": {
            const swapped = deps.controllerChanged(RELOAD_SWAP_TIMEOUT_MS);
            deps.activateWaiting();
            if (!(await swapped)) deps.reload();
            return;
        }
        case "current":
        case "none":
            deps.markPlainReload?.();
            deps.reload();
            return;
        case "checking":
        case "downloading":
        case "failed":
            await deps.checkForUpdate();
            return;
    }
}

/** Resolves true when `container` fires controllerchange within `ms`, false on timeout. The listener is removed either way. */
export function controllerChangedWithin(container: EventTarget, ms: number): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    return new Promise((resolve) => {
        const onChange = () => {
            clearTimeout(timer);
            resolve(true);
        };
        timer = setTimeout(() => {
            container.removeEventListener("controllerchange", onChange);
            resolve(false);
        }, ms);
        container.addEventListener("controllerchange", onChange, { once: true });
    });
}
