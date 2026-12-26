import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useNuxtApp } from "#app";
import { createPinia, setActivePinia } from "pinia";
import type { IAuthUser } from "@badger/types";
import { useAuthStore } from "~/stores/auth";
import authInit from "./auth-init";

const { api, repair } = vi.hoisted(() => ({
    api: {
        getMe: vi.fn(),
        backfillCurrencies: vi.fn(),
    },
    repair: vi.fn(),
}));

vi.mock("~/composables/useApiClient", () => ({ useApiClient: () => api }));
vi.mock("~/composables/bankSync/useAutoSyncRepair", () => ({ runRepair: repair }));

const user = {
    id: "u1",
    email: "a@example.com",
    firstName: "A",
    lastName: "B",
    role: "USER",
    colorTheme: null,
    isDemo: false,
} satisfies IAuthUser;

describe("auth-init plugin auto-sync repair", () => {
    beforeEach(() => {
        setActivePinia(createPinia());
        localStorage.clear();
        vi.resetAllMocks();
        api.backfillCurrencies.mockResolvedValue(undefined);
        repair.mockResolvedValue("skipped");
    });

    afterEach(() => {
        localStorage.clear();
    });

    it("runs the auto-sync repair on start for a signed-in user, after the session is restored", async () => {
        localStorage.setItem("access_token", "access");
        api.getMe.mockResolvedValue(user);
        let authenticatedWhenRepairStarted: boolean | undefined;
        repair.mockImplementation(() => {
            authenticatedWhenRepairStarted = useAuthStore().isAuthenticated;
            return Promise.resolve("skipped");
        });

        await authInit(useNuxtApp());

        expect(repair).toHaveBeenCalledTimes(1);
        expect(repair).toHaveBeenCalledWith(api);
        expect(authenticatedWhenRepairStarted).toBe(true);
    });

    it("does not run the auto-sync repair for the demo user", async () => {
        localStorage.setItem("access_token", "access");
        api.getMe.mockResolvedValue({ ...user, isDemo: true });

        await authInit(useNuxtApp());

        expect(useAuthStore().isAuthenticated).toBe(true);
        expect(repair).not.toHaveBeenCalled();
    });

    it("does not run the auto-sync repair without a session", async () => {
        await authInit(useNuxtApp());

        expect(api.getMe).not.toHaveBeenCalled();
        expect(repair).not.toHaveBeenCalled();
    });

    it("does not run the auto-sync repair when the session cannot be restored", async () => {
        localStorage.setItem("access_token", "access");
        api.getMe.mockRejectedValue({ response: { status: 401 } });

        await authInit(useNuxtApp());

        expect(useAuthStore().isAuthenticated).toBe(false);
        expect(repair).not.toHaveBeenCalled();
    });

    it("does not block app start when the repair fails", async () => {
        localStorage.setItem("access_token", "access");
        api.getMe.mockResolvedValue(user);
        repair.mockRejectedValue(new Error("offline"));

        await expect(authInit(useNuxtApp())).resolves.toBeUndefined();
        expect(useAuthStore().isAuthenticated).toBe(true);
    });
});
