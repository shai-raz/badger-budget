import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mountSuspended } from "@nuxt/test-utils/runtime";
import { defineComponent, h } from "vue";
import type { VueWrapper } from "@vue/test-utils";
import type { ToastMessageOptions } from "primevue/toast";
import { useToast } from "primevue/usetoast";
import SyncResultToast from "./SyncResultToast.vue";
import { SYNC_RESULT_TOAST_GROUP, type SyncResultToastData } from "../../composables/bankSync/useBankSyncFlow";
import { useSyncRunDialog } from "../../composables/bankSync/useSyncRunDialog";

const mounted: VueWrapper[] = [];

// Mounts the board beside a host that injects the app's real toast service, so results go through the same add path the sync flow uses.
async function mountBoard() {
    let toast!: ReturnType<typeof useToast>;
    const Host = defineComponent({
        setup() {
            toast = useToast();
            return () => h(SyncResultToast);
        },
    });
    const wrapper = await mountSuspended(Host);
    mounted.push(wrapper);
    return toast;
}

// The toast renders into a teleport on document.body, outside the wrapper.
const toastText = () => document.body.textContent ?? "";
const linkNamed = (label: string) =>
    [...document.querySelectorAll("button")].find((button) => button.textContent?.trim() === label);

const addResult = (toast: ReturnType<typeof useToast>, summary: string, data: SyncResultToastData) => {
    const message: ToastMessageOptions & { data: SyncResultToastData } = {
        group: SYNC_RESULT_TOAST_GROUP,
        severity: "error",
        summary,
        detail: "Wrong username or password.",
        life: 60000,
        data,
    };
    toast.add(message);
};

beforeEach(() => {
    useSyncRunDialog().state.value = { jobId: null, expandConnectionId: null };
});

afterEach(() => {
    mounted.splice(0).forEach((wrapper) => wrapper.unmount());
    vi.restoreAllMocks();
});

describe("SyncResultToast", () => {
    it("renders the link label from the toast data and opens that run's dialog with every row collapsed, clearing the toast group", async () => {
        const toast = await mountBoard();
        const removeGroup = vi.spyOn(toast, "removeGroup");
        addResult(toast, "Sync failed", { jobId: "run-9", link: "See why" });
        await vi.waitFor(() => expect(toastText()).toContain("Sync failed"));

        const link = linkNamed("See why");
        expect(link).toBeDefined();
        link!.click();

        expect(removeGroup).toHaveBeenCalledWith(SYNC_RESULT_TOAST_GROUP);
        expect(useSyncRunDialog().visible.value).toBe(true);
        expect(useSyncRunDialog().state.value).toEqual({ jobId: "run-9", expandConnectionId: null });
    });

    it("renders a custom link label from the toast data", async () => {
        const toast = await mountBoard();
        addResult(toast, "Sync complete", { jobId: "run-11", link: "See them" });
        await vi.waitFor(() => expect(toastText()).toContain("Sync complete"));

        expect(linkNamed("See them")).toBeDefined();
        expect(linkNamed("See why")).toBeUndefined();
    });

    it("shows no link for a toast whose link is null", async () => {
        const toast = await mountBoard();
        addResult(toast, "Sync interrupted", { jobId: "run-10", link: null });
        await vi.waitFor(() => expect(toastText()).toContain("Sync interrupted"));

        expect(document.querySelector(".p-toast-detail button")).toBeNull();
    });
});
