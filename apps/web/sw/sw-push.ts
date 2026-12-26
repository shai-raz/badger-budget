// Push and notification-click listeners, bundled to sw-push.js (modules/sw-push.ts) and imported by the generated
// worker through workbox.importScripts. Logic lives in app/utils/push/swHandlers.ts; this file is wiring only.
import { loadAutoSyncKey } from "../app/utils/push/autoSyncKeyStore";
import { closeTaggedNotifications } from "../app/utils/push/autoSyncNotices";
import { handleNotificationClick, handlePush } from "../app/utils/push/swHandlers";
import { UPDATE_FLOW_MARKER } from "../app/utils/swUpdate";

declare const self: ServiceWorkerGlobalScope;

// Apps installed before the marker existed never send SKIP_WAITING, so a worker that waited would be unregistered
// by their Reload. Without the marker this worker activates itself; with it, the new version waits for SKIP_WAITING.
self.addEventListener("install", (event) =>
    event.waitUntil(caches.has(UPDATE_FLOW_MARKER).then((ok) => (ok ? undefined : self.skipWaiting()))),
);

self.addEventListener("push", (event) =>
    keepAlive(
        event,
        handlePush(event.data?.text() ?? null, {
            showNotification: (title, options) => self.registration.showNotification(title, options),
            fetch: self.fetch.bind(self),
            loadAutoSyncKey,
            closeNotifications: (tag) => closeTaggedNotifications(self.registration, tag),
            origin: self.location.origin,
        }),
    ),
);

self.addEventListener("notificationclick", (event) => {
    event.notification.close();
    keepAlive(
        event,
        handleNotificationClick(
            { action: event.action, data: event.notification.data },
            { clients: self.clients, origin: self.location.origin },
        ),
    );
});

function keepAlive(event: ExtendableEvent, work: Promise<void>): void {
    try {
        event.waitUntil(work);
    } catch {
        // Untrusted (synthetic) events, used by the E2E suite, reject waitUntil; the work still runs.
    }
}

export {};
