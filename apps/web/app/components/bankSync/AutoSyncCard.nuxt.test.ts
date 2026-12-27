import { beforeEach, describe, expect, it, vi } from "vitest";
import { mountSuspended } from "@nuxt/test-utils/runtime";
import { computed, nextTick, ref } from "vue";
import { flushPromises, type VueWrapper } from "@vue/test-utils";
import type { IAutoSyncStatus } from "@badger/types";
import type { AutoSync } from "../../composables/bankSync/useAutoSync";
import { AutoSyncError, AUTO_SYNC_ERROR_MESSAGES } from "../../composables/bankSync/useAutoSync";
import { SyncUnlockError } from "../../utils/syncPasskeyWebAuthn";
import AutoSyncCard from "./AutoSyncCard.vue";

// A PIN is set, so the passkey list loads (useSyncPasskeysQuery waits on the PIN status).
const api = vi.hoisted(() => ({
    getSyncPasskeys: vi.fn(async () => []),
    getSyncPinStatus: vi.fn(async () => ({ hasPinSet: true })),
}));
const confirmRequire = vi.hoisted(() => vi.fn());
const toastAdd = vi.hoisted(() => vi.fn());
const unlockMocks = vi.hoisted(() => ({ available: vi.fn(() => false), unlock: vi.fn(async () => "1234") }));
// The device's push state, which decides the iOS Home Screen case.
const push = await vi.hoisted(async () => {
    const { ref: vueRef } = await import("vue");
    return { state: vueRef<string>("off"), refresh: vi.fn(async () => {}) };
});

vi.mock("../../composables/useApiClient", () => ({ useApiClient: () => api }));
vi.mock("../../composables/bankSync/useSyncUnlock", () => ({
    useSyncUnlock: () => ({ isWebAuthnAvailable: unlockMocks.available, unlock: unlockMocks.unlock }),
}));
vi.mock("../../composables/notifications/usePushDevice", () => ({ usePushDevice: () => push }));
vi.mock("primevue/useconfirm", () => ({ useConfirm: () => ({ require: confirmRequire }) }));
vi.mock("primevue/usetoast", () => ({ useToast: () => ({ add: toastAdd }) }));

const DAY_MS = 24 * 60 * 60 * 1000;
const daysFromNow = (days: number) => new Date(Date.now() + days * DAY_MS).toISOString();

const status = (overrides: Partial<IAutoSyncStatus> = {}): IAutoSyncStatus =>
    ({
        id: "grant-1",
        intervalUnit: "hours",
        intervalCount: 4,
        windowStartMinute: 420,
        windowEndMinute: 1320,
        runAtMinute: null,
        timeZone: "Europe/London",
        deviceLabel: "Chrome on Windows",
        pushSubscriptionId: "sub-1",
        durationDays: 30,
        expiresAt: daysFromNow(30),
        nextRunAt: "2026-11-12T13:00:00.000Z",
        lastRunAt: null,
        missedRuns: 0,
        unreachable: false,
        createdAt: "2026-11-12T00:00:00.000Z",
        includedConnections: [],
        notIncludedConnections: [],
        ...overrides,
    }) as IAutoSyncStatus;

function fakeAutoSync(
    current: IAutoSyncStatus | null,
    holdsGrant: boolean,
    options: { paused?: boolean; attach?: () => Promise<IAutoSyncStatus> } = {},
): AutoSync {
    // A successful default attach clears the pause, as the real composable does.
    const pausedState = ref(options.paused ?? false);
    return {
        status: ref(current),
        loading: ref(false),
        holdsGrant: computed(() => holdsGrant),
        paused: computed(() => pausedState.value),
        refresh: vi.fn(),
        attach: vi.fn(
            options.attach ??
                (async () => {
                    pausedState.value = false;
                    return current as IAutoSyncStatus;
                }),
        ),
        enable: vi.fn(async () => current as IAutoSyncStatus),
        updateSchedule: vi.fn(async () => current as IAutoSyncStatus),
        disable: vi.fn(async () => {}),
        renew: vi.fn(async () => current as IAutoSyncStatus),
    } as unknown as AutoSync;
}

const text = (wrapper: VueWrapper) => wrapper.text().replace(/\s+/g, " ").trim();
const buttonIn = (wrapper: VueWrapper, label: string) =>
    wrapper.findAll("button").find((b) => b.text().trim() === label);
const bodyText = () => document.body.textContent?.replace(/\s+/g, " ") ?? "";
// The dialog is teleported to the end of the body, so its save button is the last match.
const lastButtonWith = (label: string) =>
    Array.from(document.querySelectorAll("button"))
        .filter((b) => b.textContent?.trim() === label)
        .at(-1);

beforeEach(() => {
    vi.clearAllMocks();
    push.state.value = "off";
    unlockMocks.available.mockReturnValue(false);
    unlockMocks.unlock.mockResolvedValue("1234");
    api.getSyncPasskeys.mockResolvedValue([]);
    api.getSyncPinStatus.mockResolvedValue({ hasPinSet: true });
});

describe("AutoSyncCard", () => {
    it("offers to turn auto-sync on when it is off", async () => {
        const wrapper = await mountSuspended(AutoSyncCard, {
            props: { autoSync: fakeAutoSync(null, false) },
        });
        expect(text(wrapper)).toContain("Sync on a schedule, even when Badger is closed.");
        expect(buttonIn(wrapper, "Turn on auto-sync")).toBeDefined();
        wrapper.unmount();
    });

    it("shows the on-until date in the header and the schedule as the last row", async () => {
        const wrapper = await mountSuspended(AutoSyncCard, {
            props: { autoSync: fakeAutoSync(status(), true) },
        });
        const copy = text(wrapper);
        expect(copy).toContain("Sync automatically");
        expect(copy).toContain("From this device");
        expect(copy).toContain("On until");
        expect(copy).toContain("Every 4 hours, 07:00–22:00");
        expect(copy).toContain("Next sync");
        expect(copy).not.toContain("Runs from");
        expect(buttonIn(wrapper, "Turn off auto-sync")).toBeUndefined();
        expect(wrapper.findAll('button[aria-label="Change schedule"]')).toHaveLength(1);
        // The section heading itself has a mobile and desktop label; the card body must not.
        expect(wrapper.find(".transition-opacity").html()).not.toMatch(/md:hidden|hidden md:/);
        wrapper.unmount();
    });

    it("puts the on-until hint in the header with its tooltip and default size", async () => {
        const wrapper = await mountSuspended(AutoSyncCard, {
            props: { autoSync: fakeAutoSync(status(), true) },
        });
        const hint = wrapper.get('[aria-label="About keeping auto-sync on"]');
        expect(hint.element.closest("p")?.textContent).toContain("On until");
        expect(hint.classes()).not.toContain("h-11");
        expect(hint.classes()).not.toContain("w-11");
        await hint.trigger("focus");
        await vi.waitFor(() =>
            expect(document.querySelector(".p-tooltip-text")?.textContent).toBe(
                "Each unlock on this device restarts the countdown.",
            ),
        );
        wrapper.unmount();
    });

    it("opens the schedule form from Change schedule", async () => {
        const autoSync = fakeAutoSync(status(), true);
        const wrapper = await mountSuspended(AutoSyncCard, { props: { autoSync } });
        wrapper.get('button[aria-label="Change schedule"]').trigger("click");
        await nextTick();
        expect(document.body.textContent).toContain("Change schedule");
        expect(Array.from(document.querySelectorAll("button")).some((b) => b.textContent?.trim() === "Save")).toBe(
            true,
        );
        wrapper.unmount();
    });

    it("shows the schedule and the next sync in one row that opens the schedule form", async () => {
        const nextRun = new Date();
        nextRun.setHours(13, 0, 0, 0);
        const autoSync = fakeAutoSync(
            status({ intervalCount: 6, windowEndMinute: 1380, nextRunAt: nextRun.toISOString() }),
            true,
        );
        const wrapper = await mountSuspended(AutoSyncCard, { props: { autoSync } });
        expect(text(wrapper)).toContain("Every 6 hours, 07:00–23:00");
        expect(text(wrapper)).toContain("Next sync today at 13:00");
        wrapper.get('button[aria-label="Change schedule"]').trigger("click");
        await nextTick();
        expect(document.body.textContent).toContain("Change schedule");
        wrapper.unmount();
    });

    it("shows the other device and offers to move auto-sync here", async () => {
        const wrapper = await mountSuspended(AutoSyncCard, {
            props: { autoSync: fakeAutoSync(status({ deviceLabel: "Safari on iPhone" }), false) },
        });
        const copy = text(wrapper);
        expect(copy).toContain("On, from Safari on iPhone");
        expect(copy).not.toContain("On until");
        expect(copy).toContain("Every 4 hours, 07:00–22:00");
        expect(buttonIn(wrapper, "Move here")).toBeDefined();
        expect(buttonIn(wrapper, "Turn off auto-sync")).toBeUndefined();
        wrapper.unmount();
    });

    it("asks before turning auto-sync off", async () => {
        const autoSync = fakeAutoSync(status(), true);
        const wrapper = await mountSuspended(AutoSyncCard, { props: { autoSync } });
        wrapper.get('[role="switch"]').trigger("change");
        expect(confirmRequire).toHaveBeenCalledTimes(1);
        expect(autoSync.disable).not.toHaveBeenCalled();
        const options = confirmRequire.mock.calls[0]?.[0] as { accept: () => Promise<void> };
        await options.accept();
        expect(autoSync.disable).toHaveBeenCalledTimes(1);
        wrapper.unmount();
    });
});

describe("AutoSyncCard iOS outside the Home Screen", () => {
    it("explains the Home Screen install and disables turning auto-sync on", async () => {
        push.state.value = "ios-install";
        const wrapper = await mountSuspended(AutoSyncCard, {
            props: { autoSync: fakeAutoSync(null, false) },
        });
        expect(text(wrapper)).toContain("Add Badger to your Home Screen first");
        expect(text(wrapper)).toContain("On iPhone and iPad, auto-sync only runs from the Home Screen app.");
        expect(text(wrapper)).toContain("Tap Share, then Add to Home Screen.");
        const message = wrapper.get(".p-message.p-message-secondary");
        expect(message.text()).toContain("Add Badger to your Home Screen first");
        expect(text(wrapper)).not.toContain("First add Badger to your Home Screen: Share › Add to Home Screen.");
        expect(buttonIn(wrapper, "Turn on auto-sync")!.attributes("disabled")).toBeDefined();
        wrapper.unmount();
    });

    it("disables Move here on the other device", async () => {
        push.state.value = "ios-install";
        const wrapper = await mountSuspended(AutoSyncCard, {
            props: { autoSync: fakeAutoSync(status({ deviceLabel: "Chrome on Windows" }), false) },
        });
        expect(buttonIn(wrapper, "Move here")!.attributes("disabled")).toBeDefined();
        wrapper.unmount();
    });

    it("keeps turn on enabled when the device can receive push", async () => {
        const wrapper = await mountSuspended(AutoSyncCard, {
            props: { autoSync: fakeAutoSync(null, false) },
        });
        expect(text(wrapper)).not.toContain("Home Screen");
        expect(buttonIn(wrapper, "Turn on auto-sync")!.attributes("disabled")).toBeUndefined();
        wrapper.unmount();
    });
});

describe("AutoSyncCard unreachable device", () => {
    it("says when the other device last synced", async () => {
        const yesterdayNoon = new Date();
        yesterdayNoon.setDate(yesterdayNoon.getDate() - 1);
        yesterdayNoon.setHours(12, 0, 0, 0);
        const wrapper = await mountSuspended(AutoSyncCard, {
            props: {
                autoSync: fakeAutoSync(
                    status({
                        deviceLabel: "Safari on iPhone",
                        unreachable: true,
                        lastRunAt: yesterdayNoon.toISOString(),
                    }),
                    false,
                ),
            },
        });
        expect(text(wrapper)).toContain("Can't reach Safari on iPhone. No sync since yesterday.");
        expect(buttonIn(wrapper, "Move here")).toBeDefined();
        wrapper.unmount();
    });

    it("measures from creation when the device has never run", async () => {
        const wrapper = await mountSuspended(AutoSyncCard, {
            props: {
                autoSync: fakeAutoSync(
                    status({ deviceLabel: "Safari on iPhone", unreachable: true, lastRunAt: null }),
                    false,
                ),
            },
        });
        expect(text(wrapper)).toContain("Can't reach Safari on iPhone. No sync since");
        wrapper.unmount();
    });

    it("does not warn about a reachable device", async () => {
        const wrapper = await mountSuspended(AutoSyncCard, {
            props: { autoSync: fakeAutoSync(status({ deviceLabel: "Safari on iPhone" }), false) },
        });
        expect(text(wrapper)).not.toContain("Can't reach");
        wrapper.unmount();
    });
});

describe("AutoSyncCard expiring grant", () => {
    it("shows the stop date, the days left and Keep on on this device", async () => {
        const wrapper = await mountSuspended(AutoSyncCard, {
            props: { autoSync: fakeAutoSync(status({ expiresAt: daysFromNow(2) }), true) },
        });
        expect(text(wrapper)).toContain("Stops on");
        expect(text(wrapper)).toContain("2 days left");
        expect(buttonIn(wrapper, "Keep on")).toBeDefined();
        wrapper.unmount();
    });

    it("hides the on-until header while the grant is expiring", async () => {
        const wrapper = await mountSuspended(AutoSyncCard, {
            props: { autoSync: fakeAutoSync(status({ expiresAt: daysFromNow(2) }), true) },
        });
        expect(text(wrapper)).not.toContain("On until");
        expect(text(wrapper)).toContain("Stops on");
        wrapper.unmount();
    });

    it("uses the singular for one day left", async () => {
        const wrapper = await mountSuspended(AutoSyncCard, {
            props: { autoSync: fakeAutoSync(status({ expiresAt: daysFromNow(1) }), true) },
        });
        expect(text(wrapper)).toContain("1 day left");
        expect(text(wrapper)).not.toContain("1 days left");
        wrapper.unmount();
    });

    it("shows the stop date without Keep on on the other device", async () => {
        const wrapper = await mountSuspended(AutoSyncCard, {
            props: {
                autoSync: fakeAutoSync(status({ deviceLabel: "Safari on iPhone", expiresAt: daysFromNow(3) }), false),
            },
        });
        expect(text(wrapper)).toContain("Stops on");
        expect(text(wrapper)).toContain("3 days left");
        expect(buttonIn(wrapper, "Keep on")).toBeUndefined();
        wrapper.unmount();
    });

    it("shows no expiry while the grant has more than three days left", async () => {
        const wrapper = await mountSuspended(AutoSyncCard, {
            props: { autoSync: fakeAutoSync(status({ expiresAt: daysFromNow(10) }), true) },
        });
        expect(text(wrapper)).toContain("On until");
        expect(text(wrapper)).not.toContain("days left");
        expect(buttonIn(wrapper, "Keep on")).toBeUndefined();
        wrapper.unmount();
    });

    it("renews the grant with the passkey when Keep on is clicked", async () => {
        unlockMocks.available.mockReturnValue(true);
        api.getSyncPasskeys.mockResolvedValue([{ credentialId: "passkey-1" }] as never);
        const autoSync = fakeAutoSync(status({ expiresAt: daysFromNow(2) }), true);
        const wrapper = await mountSuspended(AutoSyncCard, { props: { autoSync } });
        await vi.waitFor(() => expect(api.getSyncPasskeys).toHaveBeenCalled());
        await flushPromises();

        buttonIn(wrapper, "Keep on")!.trigger("click");
        await vi.waitFor(() => expect(autoSync.renew).toHaveBeenCalledWith("1234"));
        expect(toastAdd).toHaveBeenCalledWith(expect.objectContaining({ severity: "success" }));
        wrapper.unmount();
    });

    it("asks for the PIN when there is no passkey, then renews with it", async () => {
        const autoSync = fakeAutoSync(status({ expiresAt: daysFromNow(2) }), true);
        const wrapper = await mountSuspended(AutoSyncCard, { props: { autoSync } });
        buttonIn(wrapper, "Keep on")!.trigger("click");
        await nextTick();
        expect(bodyText()).toContain("Keep auto-sync on");

        const pinInput = document.querySelector<HTMLInputElement>('input[placeholder="Enter your sync PIN"]');
        expect(pinInput!.id).toBe("auto-sync-keep-pin");
        pinInput!.value = "9876";
        pinInput!.dispatchEvent(new Event("input"));
        await nextTick();
        lastButtonWith("Keep on")!.click();

        await vi.waitFor(() => expect(autoSync.renew).toHaveBeenCalledWith("9876"));
        wrapper.unmount();
    });

    it("falls back to the PIN with the reason when the passkey is cancelled", async () => {
        unlockMocks.available.mockReturnValue(true);
        unlockMocks.unlock.mockRejectedValue(new SyncUnlockError("cancelled"));
        api.getSyncPasskeys.mockResolvedValue([{ credentialId: "passkey-1" }] as never);
        const autoSync = fakeAutoSync(status({ expiresAt: daysFromNow(2) }), true);
        const wrapper = await mountSuspended(AutoSyncCard, { props: { autoSync } });
        await vi.waitFor(() => expect(api.getSyncPasskeys).toHaveBeenCalled());
        await flushPromises();

        buttonIn(wrapper, "Keep on")!.trigger("click");
        await vi.waitFor(() => expect(bodyText()).toContain("Passkey cancelled or not available on this device."));
        expect(autoSync.renew).not.toHaveBeenCalled();
        wrapper.unmount();
    });

    it("tells the user when this device cannot receive notifications for the renewal", async () => {
        const autoSync = fakeAutoSync(status({ expiresAt: daysFromNow(2) }), true);
        vi.mocked(autoSync.renew).mockRejectedValue(new AutoSyncError("push-denied"));
        const wrapper = await mountSuspended(AutoSyncCard, { props: { autoSync } });
        buttonIn(wrapper, "Keep on")!.trigger("click");
        await nextTick();
        const pinInput = document.querySelector<HTMLInputElement>('input[placeholder="Enter your sync PIN"]');
        pinInput!.value = "9876";
        pinInput!.dispatchEvent(new Event("input"));
        await nextTick();
        lastButtonWith("Keep on")!.click();

        await vi.waitFor(() => expect(bodyText()).toContain(AUTO_SYNC_ERROR_MESSAGES["push-denied"]));
        wrapper.unmount();
    });
});

describe("AutoSyncCard paused", () => {
    it("shows Paused with the lost-connection copy and Fix auto-sync, and keeps the switch", async () => {
        const wrapper = await mountSuspended(AutoSyncCard, {
            props: { autoSync: fakeAutoSync(status(), true, { paused: true }) },
        });
        const copy = text(wrapper);
        expect(copy).toContain("Paused");
        expect(copy).toContain("This device lost its connection to auto-sync.");
        expect(copy).toContain("Paused until you fix it");
        expect(copy).not.toContain("Next sync");
        expect(copy).not.toContain("Keep on");
        expect(copy).not.toContain("On until");
        expect(buttonIn(wrapper, "Fix auto-sync")).toBeDefined();
        expect(buttonIn(wrapper, "Keep on")).toBeUndefined();
        expect(wrapper.find('[role="switch"]').exists()).toBe(true);
        expect(wrapper.find('button[aria-label="Change schedule"]').exists()).toBe(true);
        wrapper.unmount();
    });

    it("shows the paused tag beside an expiring grant and hides its Keep on row", async () => {
        const wrapper = await mountSuspended(AutoSyncCard, {
            props: {
                autoSync: fakeAutoSync(status({ expiresAt: daysFromNow(2) }), true, { paused: true }),
            },
        });
        expect(text(wrapper)).toContain("Paused");
        expect(text(wrapper)).not.toContain("days left");
        expect(buttonIn(wrapper, "Keep on")).toBeUndefined();
        wrapper.unmount();
    });

    it("never shows Paused while the repair is still running for the card", async () => {
        // The composable reports paused false during the card's wait, so the card must not show it.
        const wrapper = await mountSuspended(AutoSyncCard, {
            props: { autoSync: fakeAutoSync(status(), true, { paused: false }) },
        });
        expect(text(wrapper)).not.toContain("Paused");
        expect(text(wrapper)).not.toContain("lost its connection");
        expect(buttonIn(wrapper, "Fix auto-sync")).toBeUndefined();
        expect(text(wrapper)).toContain("Next sync");
        wrapper.unmount();
    });

    it("keeps the device without the key on its plain On card", async () => {
        const wrapper = await mountSuspended(AutoSyncCard, {
            props: { autoSync: fakeAutoSync(status({ deviceLabel: "Safari on iPhone" }), false, { paused: false }) },
        });
        expect(text(wrapper)).toContain("On, from Safari on iPhone");
        expect(text(wrapper)).not.toContain("Paused");
        expect(buttonIn(wrapper, "Fix auto-sync")).toBeUndefined();
        wrapper.unmount();
    });

    it("shows Fixing on the button while the attach runs, and calls attach on tap", async () => {
        let finish: () => void = () => {};
        const autoSync = fakeAutoSync(status(), true, {
            paused: true,
            attach: () =>
                new Promise<IAutoSyncStatus>((resolve) => {
                    finish = () => resolve(status());
                }),
        });
        const wrapper = await mountSuspended(AutoSyncCard, { props: { autoSync } });
        buttonIn(wrapper, "Fix auto-sync")!.trigger("click");
        await nextTick();
        expect(autoSync.attach).toHaveBeenCalledTimes(1);
        const fixing = buttonIn(wrapper, "Fix auto-sync")!;
        expect(fixing.attributes("disabled")).toBeDefined();
        expect(fixing.classes()).toContain("p-button-loading");
        // A second tap while the attach runs does nothing.
        fixing.trigger("click");
        expect(autoSync.attach).toHaveBeenCalledTimes(1);

        finish();
        await flushPromises();
        wrapper.unmount();
    });

    it("toasts and shows the normal card when the fix succeeds", async () => {
        const autoSync = fakeAutoSync(status({ expiresAt: daysFromNow(2) }), true, { paused: true });
        const wrapper = await mountSuspended(AutoSyncCard, { props: { autoSync } });
        buttonIn(wrapper, "Fix auto-sync")!.trigger("click");
        await flushPromises();

        expect(toastAdd).toHaveBeenCalledWith(
            expect.objectContaining({ severity: "success", summary: "Auto-sync is fixed" }),
        );
        const copy = text(wrapper);
        expect(copy).not.toContain("Paused");
        expect(copy).not.toContain("lost its connection");
        expect(copy).toContain("Sync automatically");
        expect(copy).toContain("Next sync");
        expect(buttonIn(wrapper, "Fix auto-sync")).toBeUndefined();
        expect(buttonIn(wrapper, "Keep on")).toBeDefined();
        wrapper.unmount();
    });

    it("shows the Blocked copy with Try again when notifications are denied", async () => {
        const autoSync = fakeAutoSync(status(), true, {
            paused: true,
            attach: async () => {
                throw new AutoSyncError("push-denied");
            },
        });
        const wrapper = await mountSuspended(AutoSyncCard, { props: { autoSync } });
        buttonIn(wrapper, "Fix auto-sync")!.trigger("click");
        await flushPromises();

        const copy = text(wrapper);
        expect(copy).toContain(AUTO_SYNC_ERROR_MESSAGES["push-denied"]);
        expect(copy).toContain("Paused");
        expect(copy).not.toContain("lost its connection");
        expect(buttonIn(wrapper, "Try again")).toBeDefined();
        expect(buttonIn(wrapper, "Fix auto-sync")).toBeUndefined();
        expect(toastAdd).not.toHaveBeenCalled();
        wrapper.unmount();
    });

    it("toasts the error and stays broken for any other failure", async () => {
        const autoSync = fakeAutoSync(status(), true, {
            paused: true,
            attach: async () => {
                throw new AutoSyncError("push-failed");
            },
        });
        const wrapper = await mountSuspended(AutoSyncCard, { props: { autoSync } });
        buttonIn(wrapper, "Fix auto-sync")!.trigger("click");
        await flushPromises();

        expect(toastAdd).toHaveBeenCalledWith(
            expect.objectContaining({ severity: "error", detail: AUTO_SYNC_ERROR_MESSAGES["push-failed"] }),
        );
        expect(text(wrapper)).toContain("This device lost its connection to auto-sync.");
        expect(buttonIn(wrapper, "Fix auto-sync")).toBeDefined();
        expect(buttonIn(wrapper, "Try again")).toBeUndefined();
        wrapper.unmount();
    });

    it("lets the switch turn auto-sync off while paused", async () => {
        const autoSync = fakeAutoSync(status(), true, { paused: true });
        const wrapper = await mountSuspended(AutoSyncCard, { props: { autoSync } });
        wrapper.get('[role="switch"]').trigger("change");
        expect(confirmRequire).toHaveBeenCalledTimes(1);
        const options = confirmRequire.mock.calls[0]?.[0] as { accept: () => Promise<void> };
        await options.accept();
        expect(autoSync.disable).toHaveBeenCalledTimes(1);
        wrapper.unmount();
    });
});
