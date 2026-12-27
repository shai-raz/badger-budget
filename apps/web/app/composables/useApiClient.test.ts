import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useApiClient } from "./useApiClient";

const { keyStore, captured } = vi.hoisted(() => ({
    keyStore: { clear: vi.fn() },
    captured: {
        config: null as {
            clearTokens?: () => Promise<void>;
            withRefreshLock?: <T>(fn: () => Promise<T>) => Promise<T>;
        } | null,
    },
}));

vi.mock("@badger/api-client", () => ({
    ApiClient: vi.fn(function (config: { clearTokens?: () => Promise<void> }) {
        captured.config = config;
    }),
}));
vi.mock("~/utils/push/autoSyncKeyStore", () => ({
    clearAutoSyncKey: (...args: unknown[]) => keyStore.clear(...args),
}));

describe("useApiClient forced sign-out", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        keyStore.clear.mockResolvedValue(undefined);
        vi.stubGlobal("useRuntimeConfig", () => ({ public: { apiBaseUrl: "https://api.test/api/v1" } }));
        vi.stubGlobal("useRouter", () => ({ currentRoute: { value: { path: "/", fullPath: "/" } }, push: vi.fn() }));
    });

    it("drops the device auto-sync key when the refresh token is rejected", async () => {
        useApiClient();

        await captured.config?.clearTokens?.();

        expect(keyStore.clear).toHaveBeenCalledTimes(1);
    });
});

describe("useApiClient refresh lock", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.stubGlobal("useRuntimeConfig", () => ({ public: { apiBaseUrl: "https://api.test/api/v1" } }));
        vi.stubGlobal("useRouter", () => ({ currentRoute: { value: { path: "/", fullPath: "/" } }, push: vi.fn() }));
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it("runs the refresh under the cross-tab auth lock when the browser provides one", async () => {
        const request = vi.fn((_name: string, fn: () => Promise<string>) => fn());
        vi.stubGlobal("navigator", { locks: { request } });
        useApiClient();

        const result = await captured.config?.withRefreshLock?.(() => Promise.resolve("refreshed"));

        expect(request).toHaveBeenCalledWith("badger-auth-refresh", expect.any(Function));
        expect(result).toBe("refreshed");
    });

    it("runs the refresh directly when the browser has no lock manager", async () => {
        vi.stubGlobal("navigator", {});
        useApiClient();

        await expect(captured.config?.withRefreshLock?.(() => Promise.resolve("refreshed"))).resolves.toBe("refreshed");
    });
});
