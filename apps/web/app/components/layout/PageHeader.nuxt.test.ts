import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mountSuspended } from "@nuxt/test-utils/runtime";
import { flushPromises, type VueWrapper } from "@vue/test-utils";
import PageHeader from "./PageHeader.vue";

// The other composables PageHeader reads are faked, so only the back behaviour is real.
const m = await vi.hoisted(async () => {
    const { ref } = await import("vue");
    return {
        phase: ref<null>(null),
        updateVisible: ref(false),
    };
});

vi.mock("../../composables/useIsDesktop", () => ({ useIsDesktop: () => ({ value: false }) }));
vi.mock("../../composables/useNavDrawer", () => ({ useNavDrawer: () => ({ openDrawer: vi.fn() }) }));
vi.mock("../../composables/useUpdateNotice", () => ({
    useUpdateNotice: () => ({ visible: m.updateVisible }),
}));
vi.mock("../../composables/useUpgrade", () => ({ useUpgrade: () => ({ phase: m.phase }) }));

let pageTop: HTMLElement;
let mounted: VueWrapper[] = [];

beforeEach(() => {
    pageTop = document.createElement("div");
    pageTop.id = "page-top-bar";
    document.body.appendChild(pageTop);
});

afterEach(() => {
    vi.restoreAllMocks();
    mounted.forEach((wrapper) => wrapper.unmount());
    mounted = [];
    pageTop.remove();
    window.history.replaceState({}, "");
});

// Sets the browser's back entry, the way Vue Router records the previous route.
const setBackEntry = (path: string) => window.history.replaceState({ back: path }, "");

async function mountHeader(props: Record<string, unknown>): Promise<VueWrapper> {
    const wrapper = await mountSuspended(PageHeader, { props: { title: "Transaction", ...props } });
    mounted.push(wrapper);
    await flushPromises();
    return wrapper;
}

const backButton = () => document.querySelector<HTMLButtonElement>('#page-top-bar button[aria-label="Back"]');

describe("PageHeader back button", () => {
    it("returns through history to the sync dialog when backToSyncDialog is set", async () => {
        setBackEntry("/bank-connections?sync=x");
        const router = useRouter();
        const back = vi.spyOn(router, "back").mockImplementation(() => {});
        const push = vi.spyOn(router, "push").mockResolvedValue(undefined as never);
        await mountHeader({ backTo: "/transactions", backToSyncDialog: true });

        backButton()?.click();

        expect(back).toHaveBeenCalledTimes(1);
        expect(push).not.toHaveBeenCalled();
    });

    it("pushes backTo when the previous entry has the sync dialog but backToSyncDialog is not set", async () => {
        setBackEntry("/bank-connections?sync=x");
        const router = useRouter();
        const back = vi.spyOn(router, "back").mockImplementation(() => {});
        const push = vi.spyOn(router, "push").mockResolvedValue(undefined as never);
        await mountHeader({ backTo: "/transactions" });

        backButton()?.click();

        expect(back).not.toHaveBeenCalled();
        expect(push).toHaveBeenCalledWith("/transactions");
    });
});
