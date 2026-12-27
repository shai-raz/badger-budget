import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RELOAD_SWAP_TIMEOUT_MS, controllerChangedWithin, reloadNow, type ReloadNowDeps } from "./reloadNow";
import type { SwState } from "./swUpdate";

/** Stand-in for the service worker container: only controllerchange matters to Reload. */
class FakeContainer extends EventTarget {
    /** Simulates the browser swapping the controlling worker. */
    takeOver(): void {
        this.dispatchEvent(new Event("controllerchange"));
    }
}

function deps(state: SwState, overrides: Partial<ReloadNowDeps> = {}) {
    const container = new FakeContainer();
    const set = {
        state,
        activateWaiting: vi.fn(() => true),
        checkForUpdate: vi.fn(() => Promise.resolve()),
        controllerChanged: vi.fn((ms: number) => controllerChangedWithin(container, ms)),
        markPlainReload: vi.fn(),
        reload: vi.fn(),
        ...overrides,
    };
    return { container, deps: set as ReloadNowDeps & typeof set };
}

describe("reloadNow", () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    describe("with a waiting worker", () => {
        it("posts SKIP_WAITING and leaves the reload to the controllerchange listener", async () => {
            const { container, deps: d } = deps("waiting");
            const done = reloadNow(d);
            await vi.advanceTimersByTimeAsync(0);

            expect(d.activateWaiting).toHaveBeenCalledTimes(1);
            container.takeOver();
            await done;
            expect(d.reload).not.toHaveBeenCalled();
        });

        it("reloads the page itself when the new worker never takes over", async () => {
            const { deps: d } = deps("waiting");
            const done = reloadNow(d);

            await vi.advanceTimersByTimeAsync(RELOAD_SWAP_TIMEOUT_MS - 1);
            expect(d.reload).not.toHaveBeenCalled();

            await vi.advanceTimersByTimeAsync(1);
            await done;
            expect(d.reload).toHaveBeenCalledTimes(1);
        });

        it("never unregisters the worker or checks again", async () => {
            const { deps: d } = deps("waiting");
            const done = reloadNow(d);
            await vi.advanceTimersByTimeAsync(RELOAD_SWAP_TIMEOUT_MS);
            await done;
            expect(d.checkForUpdate).not.toHaveBeenCalled();
        });

        it("does not stamp a plain reload", async () => {
            const { container, deps: d } = deps("waiting");
            const done = reloadNow(d);
            container.takeOver();
            await done;
            expect(d.markPlainReload).not.toHaveBeenCalled();
        });
    });

    describe("with the current or no worker", () => {
        it.each<SwState>(["current", "none"])("makes a plain reload when the state is %s", async (state) => {
            const { deps: d } = deps(state);
            await reloadNow(d);
            expect(d.reload).toHaveBeenCalledTimes(1);
            expect(d.activateWaiting).not.toHaveBeenCalled();
        });

        it("stamps the plain reload before reloading", async () => {
            const order: string[] = [];
            const { deps: d } = deps("current", {
                markPlainReload: vi.fn(() => order.push("stamp")),
                reload: vi.fn(() => order.push("reload")),
            });
            await reloadNow(d);
            expect(order).toEqual(["stamp", "reload"]);
        });

        it("reloads without a stamp when the upgrade is not live", async () => {
            const { deps: d } = deps("current", { markPlainReload: undefined });
            await reloadNow(d);
            expect(d.reload).toHaveBeenCalledTimes(1);
        });

        it("never unregisters the worker", async () => {
            const { deps: d } = deps("current");
            await reloadNow(d);
            expect(d.checkForUpdate).not.toHaveBeenCalled();
        });
    });

    describe("while a check or download is still running", () => {
        it.each<SwState>(["checking", "downloading", "failed"])(
            "only checks again when the state is %s, and does not reload",
            async (state) => {
                const { deps: d } = deps(state);
                await reloadNow(d);
                expect(d.checkForUpdate).toHaveBeenCalledTimes(1);
                expect(d.reload).not.toHaveBeenCalled();
                expect(d.markPlainReload).not.toHaveBeenCalled();
                expect(d.activateWaiting).not.toHaveBeenCalled();
            },
        );
    });
});

describe("controllerChangedWithin", () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it("resolves true when the controller changes in time", async () => {
        const container = new FakeContainer();
        const changed = controllerChangedWithin(container, 10_000);
        container.takeOver();
        await expect(changed).resolves.toBe(true);
    });

    it("resolves false on timeout and removes its listener", async () => {
        const container = new FakeContainer();
        const removeSpy = vi.spyOn(container, "removeEventListener");
        const changed = controllerChangedWithin(container, 10_000);
        await vi.advanceTimersByTimeAsync(10_000);
        await expect(changed).resolves.toBe(false);
        expect(removeSpy).toHaveBeenCalledWith("controllerchange", expect.any(Function));
    });
});
