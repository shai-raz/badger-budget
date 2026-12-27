import { describe, expect, it, vi, type Mock } from "vitest";
import { ApiClient, type ApiClientConfig } from "@badger/api-client";

interface FakeConfig {
    url?: string;
    headers?: { Authorization?: string };
}

// Mimics an axios adapter: a 4xx/5xx reply rejects with an error carrying `response`, as axios does.
function respond(config: FakeConfig, status: number, data: unknown) {
    if (status >= 400) {
        throw Object.assign(new Error(`Request failed with status code ${status}`), {
            isAxiosError: true,
            config,
            response: { status, statusText: "", headers: {}, config, data },
        });
    }
    return { data, status, statusText: "OK", headers: {}, config, request: {} };
}

// Accepts only the `new-access` token, so a request sent with the stale `access` token gets a 401.
function protectedRoute(config: FakeConfig, body: unknown) {
    return config.headers?.Authorization === "Bearer new-access"
        ? respond(config, 200, body)
        : respond(config, 401, {});
}

// The stored tokens behave like localStorage: setTokens is what the next request's interceptor reads back.
function createApi(adapter: Mock, overrides: Partial<ApiClientConfig> = {}) {
    const tokens = { access: "access", refresh: "refresh" };
    const config = {
        baseURL: "http://api.test",
        getAccessToken: () => Promise.resolve(tokens.access),
        getRefreshToken: () => Promise.resolve(tokens.refresh),
        setTokens: vi.fn((accessToken: string, refreshToken: string) => {
            tokens.access = accessToken;
            tokens.refresh = refreshToken;
            return Promise.resolve();
        }),
        clearTokens: vi.fn(),
        onAuthRequired: vi.fn(),
        ...overrides,
    };
    const api = new ApiClient(config);
    (api as unknown as { client: { defaults: { adapter: unknown } } }).client.defaults.adapter = adapter;
    return { api, config };
}

const refreshCalls = (adapter: Mock) => adapter.mock.calls.filter(([config]) => config.url?.includes("/auth/refresh"));

// Each refresh attempt waits here so both requests reach their 401 before it settles.
function gate() {
    let open!: () => void;
    const wait = new Promise<void>((resolve) => (open = resolve));
    return { wait, open };
}

describe("api client refresh failures", () => {
    it("keeps tokens and rejects with the refresh error on a 5xx refresh", async () => {
        const adapter = vi.fn(async (config: FakeConfig) =>
            config.url?.includes("/auth/refresh") ? respond(config, 500, {}) : respond(config, 401, {}),
        );
        const { api, config } = createApi(adapter);

        const error = await api.getMe().catch((err: unknown) => err);

        expect(error).toMatchObject({ response: { status: 500 } });
        expect(config.clearTokens).not.toHaveBeenCalled();
        expect(config.onAuthRequired).not.toHaveBeenCalled();
    });

    it("keeps tokens and rejects with the refresh error on a timed-out refresh", async () => {
        const adapter = vi.fn(async (config: FakeConfig) => {
            if (config.url?.includes("/auth/refresh")) {
                throw Object.assign(new Error("timeout of 30000ms exceeded"), { code: "ECONNABORTED", config });
            }
            return respond(config, 401, {});
        });
        const { api, config } = createApi(adapter);

        await expect(api.getMe()).rejects.toMatchObject({ code: "ECONNABORTED" });
        expect(config.clearTokens).not.toHaveBeenCalled();
        expect(config.onAuthRequired).not.toHaveBeenCalled();
    });

    it("clears tokens and signals sign-in when /auth/refresh answers 401", async () => {
        const adapter = vi.fn(async (config: FakeConfig) => respond(config, 401, {}));
        const { api, config } = createApi(adapter);

        await expect(api.getMe()).rejects.toMatchObject({ response: { status: 401 } });
        expect(refreshCalls(adapter)).toHaveLength(1);
        expect(config.clearTokens).toHaveBeenCalledTimes(1);
        expect(config.onAuthRequired).toHaveBeenCalledTimes(1);
    });

    it("clears tokens without calling /auth/refresh when no refresh token is stored", async () => {
        const adapter = vi.fn(async (config: FakeConfig) => respond(config, 401, {}));
        const { api, config } = createApi(adapter, { getRefreshToken: () => Promise.resolve(null) });

        await expect(api.getMe()).rejects.toThrow("No refresh token available");
        expect(refreshCalls(adapter)).toHaveLength(0);
        expect(config.clearTokens).toHaveBeenCalledTimes(1);
        expect(config.onAuthRequired).toHaveBeenCalledTimes(1);
    });

    it("rejects queued requests with the refresh error when the refresh fails transiently", async () => {
        const hold = gate();
        const adapter = vi.fn(async (config: FakeConfig) => {
            if (config.url?.includes("/auth/refresh")) {
                await hold.wait;
                return respond(config, 503, {});
            }
            return respond(config, 401, {});
        });
        const { api, config } = createApi(adapter);

        const first = api.getMe().catch((err: unknown) => err);
        const second = api.getAccount("acc-1").catch((err: unknown) => err);
        await new Promise((resolve) => setTimeout(resolve, 0));
        hold.open();

        expect(await first).toMatchObject({ response: { status: 503 } });
        expect(await second).toMatchObject({ response: { status: 503 } });
        expect(refreshCalls(adapter)).toHaveLength(1);
        expect(config.clearTokens).not.toHaveBeenCalled();
    });

    it("resolves queued requests with the refreshed token", async () => {
        const hold = gate();
        const adapter = vi.fn(async (config: FakeConfig) => {
            if (config.url?.includes("/auth/refresh")) {
                await hold.wait;
                return respond(config, 200, { accessToken: "new-access", refreshToken: "new-refresh" });
            }
            return protectedRoute(config, { url: config.url });
        });
        const { api, config } = createApi(adapter);

        const first = api.getMe();
        const second = api.getAccount("acc-1");
        await new Promise((resolve) => setTimeout(resolve, 0));
        hold.open();

        await expect(first).resolves.toEqual({ url: "/auth/me" });
        await expect(second).resolves.toEqual({ url: "/accounts/acc-1" });
        expect(refreshCalls(adapter)).toHaveLength(1);
        expect(config.setTokens).toHaveBeenCalledWith("new-access", "new-refresh");
        expect(config.clearTokens).not.toHaveBeenCalled();
    });

    it("settles a request that 401s while clearTokens is still awaited", async () => {
        const hold = gate();
        const adapter = vi.fn(async (config: FakeConfig) => respond(config, 401, {}));
        const { api, config } = createApi(adapter, { clearTokens: vi.fn(() => hold.wait) });

        const first = api.getMe().catch((err: unknown) => err);
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(config.clearTokens).toHaveBeenCalledTimes(1);

        // Arrives while clearTokens is held: it queues behind the failed refresh.
        const second = api.getAccount("acc-1").catch((err: unknown) => err);
        await new Promise((resolve) => setTimeout(resolve, 0));
        hold.open();

        expect(await first).toMatchObject({ response: { status: 401 } });
        expect(await second).toMatchObject({ response: { status: 401 } });
        expect(refreshCalls(adapter)).toHaveLength(1);
        expect(config.onAuthRequired).toHaveBeenCalledTimes(1);
    });
});

// Fake cross-tab lock: runs callers one at a time, in arrival order (the same contract as navigator.locks).
function fakeLock() {
    let tail: Promise<unknown> = Promise.resolve();
    return <T>(fn: () => Promise<T>): Promise<T> => {
        const run = tail.then(fn);
        tail = run.catch(() => undefined);
        return run;
    };
}

describe("api client refresh across tabs", () => {
    it("lets a second tab reuse the token the first tab rotated, without spending the refresh token again", async () => {
        const storage = { access_token: "stale", refresh_token: "r1" };
        const usedRefreshTokens = new Set<string>();
        const withRefreshLock = fakeLock();
        const adapter = vi.fn(async (config: FakeConfig & { data?: string }) => {
            if (config.url?.includes("/auth/refresh")) {
                const { refreshToken } = JSON.parse(config.data ?? "{}") as { refreshToken: string };
                if (usedRefreshTokens.has(refreshToken)) return respond(config, 401, {});
                usedRefreshTokens.add(refreshToken);
                return respond(config, 200, { accessToken: "new-access", refreshToken: "r2" });
            }
            return protectedRoute(config, { url: config.url });
        });
        const tabConfig: Partial<ApiClientConfig> = {
            getAccessToken: () => Promise.resolve(storage.access_token),
            getRefreshToken: () => Promise.resolve(storage.refresh_token),
            setTokens: vi.fn((accessToken: string, refreshToken: string) => {
                storage.access_token = accessToken;
                storage.refresh_token = refreshToken;
                return Promise.resolve();
            }),
            clearTokens: vi.fn(() => {
                storage.access_token = "";
                storage.refresh_token = "";
                return Promise.resolve();
            }),
            withRefreshLock,
        };
        const tabA = createApi(adapter, tabConfig);
        const tabB = createApi(adapter, tabConfig);

        await expect(Promise.all([tabA.api.getMe(), tabB.api.getMe()])).resolves.toEqual([
            { url: "/auth/me" },
            { url: "/auth/me" },
        ]);
        expect(refreshCalls(adapter)).toHaveLength(1);
        expect(storage).toEqual({ access_token: "new-access", refresh_token: "r2" });
        expect(tabConfig.clearTokens).not.toHaveBeenCalled();
    });
});
