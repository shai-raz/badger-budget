import {
    attachRegistration,
    checkForUpdate,
    handleControllerChange,
    recordSwEvent,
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
    const controllerAtLoad = container.controller !== null;
    container.addEventListener("controllerchange", () => handleControllerChange(() => window.location.reload()));

    let registration: ServiceWorkerRegistration;
    try {
        registration = await container.register("/sw.js", { scope: "/" });
    } catch {
        recordSwEvent("register-failed");
        return;
    }
    attachRegistration(registration, controllerAtLoad);
    registration.addEventListener("updatefound", () => watchInstalling(registration.installing));
    if (registration.waiting) switchToWaitingAtOpen();
    startUpdateScheduler();
    await checkForUpdate();
}

export default defineNuxtPlugin(() => {
    if (!("serviceWorker" in navigator)) return;
    void startServiceWorker();
});
