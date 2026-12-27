import {
    attachRegistration,
    checkForUpdate,
    handleControllerChange,
    recordSwEvent,
    setActiveAtLoad,
    startUpdateScheduler,
    switchToWaitingAtOpen,
    trackInteraction,
    watchInstalling,
} from "../composables/useSwUpdate";
import { UPDATE_FLOW_MARKER } from "../utils/swUpdate";

// The only code that registers the service worker and the only place that reloads for a new one: the PWA module's
// own registration is off (nuxt.config.ts, pwa.client.registerPlugin). Not awaited, so app start is not held up.
async function startServiceWorker(): Promise<void> {
    trackInteraction();
    // Created before registering: the worker reads the marker when it installs (sw/sw-push.ts).
    try {
        await caches.open(UPDATE_FLOW_MARKER);
    } catch {
        // No Cache Storage: the worker then waits for SKIP_WAITING like any other.
    }
    const container = navigator.serviceWorker;
    container.addEventListener("controllerchange", () => handleControllerChange(() => window.location.reload()));

    // Read before registering: register() can resolve only after a download it started has finished. A worker waiting
    // then arrived after the page opened, so it follows the interaction rule (A4), not the at-open rule (A3). Watching
    // from here also catches a download that began before this code ran. An active worker, not a controller, is what
    // the page updates from: a hard reload has an active worker but no controller.
    const existing = await container.getRegistration("/").catch(() => undefined);
    const waitingAtOpen = Boolean(existing?.waiting);
    setActiveAtLoad(Boolean(existing?.active));
    if (existing) {
        existing.addEventListener("updatefound", () => watchInstalling(existing.installing));
        watchInstalling(existing.installing);
    }

    let registration: ServiceWorkerRegistration;
    try {
        registration = await container.register("/sw.js", { scope: "/" });
    } catch {
        recordSwEvent("register-failed");
        return;
    }
    attachRegistration(registration);
    if (!existing) registration.addEventListener("updatefound", () => watchInstalling(registration.installing));
    if (waitingAtOpen) switchToWaitingAtOpen();
    startUpdateScheduler();
    await checkForUpdate();
}

export default defineNuxtPlugin(() => {
    if (!("serviceWorker" in navigator)) return;
    void startServiceWorker();
});
