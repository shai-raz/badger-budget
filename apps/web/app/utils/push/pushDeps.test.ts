import { describe, expect, it, vi } from "vitest";
import {
    waitForActiveRegistration,
    type ActiveRegistrationDeps,
    type WorkerLike,
    type WorkerRegistrationLike,
} from "./pushDeps";

function fakeWorker(state: string): WorkerLike & { set(next: string): void } {
    const listeners = new Set<() => void>();
    const worker = {
        state,
        addEventListener: (_type: "statechange", listener: () => void) => listeners.add(listener),
        removeEventListener: (_type: "statechange", listener: () => void) => listeners.delete(listener),
        set(next: string) {
            worker.state = next;
            listeners.forEach((listener) => listener());
        },
    };
    return worker;
}

function registration(overrides: Partial<WorkerRegistrationLike> = {}): WorkerRegistrationLike {
    return {
        active: null,
        installing: null,
        pushManager: {
            getSubscription: vi.fn(() => Promise.resolve(null)),
            subscribe: vi.fn(() => Promise.reject(new Error("unused"))),
        },
        ...overrides,
    };
}

function deps(overrides: Partial<ActiveRegistrationDeps> = {}): ActiveRegistrationDeps {
    return {
        getRegistration: vi.fn(() => Promise.resolve(undefined)),
        ready: vi.fn(() => new Promise<WorkerRegistrationLike>(() => undefined)),
        ...overrides,
    };
}

// Lets the wait attach its listener before the test changes the worker state.
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("waitForActiveRegistration", () => {
    it("resolves at once with an active registration", async () => {
        const active = registration({ active: fakeWorker("activated") });
        const testDeps = deps({ getRegistration: vi.fn(() => Promise.resolve(active)) });

        expect(await waitForActiveRegistration(1000, testDeps)).toBe(active);
        expect(testDeps.ready).not.toHaveBeenCalled();
    });

    it("waits for the installing worker to activate", async () => {
        const installing = fakeWorker("installing");
        const reg = registration({ installing: installing });
        const testDeps = deps({ getRegistration: vi.fn(() => Promise.resolve(reg)) });

        const pending = waitForActiveRegistration(1000, testDeps);
        await flush();
        reg.active = fakeWorker("activated");
        installing.set("activated");

        expect(await pending).toBe(reg);
    });

    it("resolves null when the installing worker becomes redundant", async () => {
        const installing = fakeWorker("installing");
        const reg = registration({ installing: installing });
        const testDeps = deps({ getRegistration: vi.fn(() => Promise.resolve(reg)) });

        const pending = waitForActiveRegistration(1000, testDeps);
        await flush();
        installing.set("redundant");

        expect(await pending).toBeNull();
    });

    it("waits on navigator.serviceWorker.ready when no worker is installing", async () => {
        const ready = registration({ active: fakeWorker("activated") });
        const testDeps = deps({ ready: vi.fn(() => Promise.resolve(ready)) });

        expect(await waitForActiveRegistration(1000, testDeps)).toBe(ready);
        expect(testDeps.ready).toHaveBeenCalledTimes(1);
    });

    it("resolves null within the timeout when ready never settles", async () => {
        const testDeps = deps();
        expect(await waitForActiveRegistration(20, testDeps)).toBeNull();
    });

    it("resolves null and never rejects when reading the registration throws", async () => {
        const testDeps = deps({ getRegistration: vi.fn(() => Promise.reject(new Error("no sw"))) });
        expect(await waitForActiveRegistration(1000, testDeps)).toBeNull();
    });
});
