# Web Architecture (`apps/web`)

Nuxt 4 SPA (`ssr: false`; Vite 8 / Rolldown, Lightning CSS minification). `nuxt` is pinned `~4.5.2` because 4.6.x needs Node ^22.22.3, above `.node-version`; the Docker image pins its own Node (`NODE_VERSION` in the `Dockerfile`).

- **UI**: PrimeVue 4 (Aura with a custom near-black primary ramp, `app/theme/preset.ts`) + Tailwind CSS 3 + PrimeIcons. Visual rules: [DESIGN.md](DESIGN.md).
- **State**: Pinia (`app/stores/`) for client state, TanStack Query (`@peterbud/nuxt-query`) for server state. Components call composables, never the API client directly. A page's month range lives in the URL, not Pinia: `useMonthRangeQuery` reads and writes `?from=YYYY-MM&to=YYYY-MM`. Sync dialog's open state lives in the URL (`sync`, `open`; `composables/bankSync/useSyncRunDialog.ts`); query writers build on `latestQuery` and keep keys they don't own.
- **API base URL** is the same-origin `/api/v1`. `NUXT_PUBLIC_API_BASE_URL` overrides it at build time only. In `pnpm dev:web`, `nitro.devProxy` forwards `/api` and `/.well-known` to port 3000.
- **Instance flags**: `useInstanceConfig()` wraps the public `GET /config`. Gate UI through the helpers in `utils/appConfig.ts`; unknown (loading or failed) config hides or skips, never guesses.
- **Bank sync**: `useBankSyncFlow()` is provided by the `app` layout, so sync controls only work inside it. The passkey unlock (`useSyncUnlock`, `utils/syncPasskey*`) never persists the PIN client-side.
- **PWA**: `@vite-pwa/nuxt`. `/api`, `/.well-known` and `/oauth` are excluded from the SPA navigation fallback; keep them out. Not loaded under vitest (`nuxt.config.ts`), since its client plugin imports a virtual module the test env cannot resolve. The worker stays generated (generateSW): custom push code is `sw/sw-push.ts`, bundled to `sw-push.js` by `modules/sw-push.ts` and loaded via `workbox.importScripts`; never switch to injectManifest.
- **Tests**: Vitest has two projects. `unit` is node (`*.test.ts`); pure logic belongs in `utils/` with node tests. `nuxt` mounts real components (`*.nuxt.test.ts`, `mountSuspended`) on happy-dom.
- **Pages** mirror API resources. `pages/auth/` and `pages/oauth/` are standalone (no layout).

## CSS layer order

PrimeVue injects its CSS at runtime, which lands after the bundled Tailwind CSS in production but before it in dev, so equal-specificity rules would win differently in each. `app/assets/css/tailwind.css` pins the order, and the PrimeVue `cssLayer` option in `nuxt.config.ts` puts its CSS in the middle layer:

```
tailwind-base  <  primevue  <  tailwind-utilities
```

- Both halves are required; changing one without the other reintroduces the dev/prod mismatch.
- In dev, Tailwind emits `dark:` variants outside the layers (prod keeps them inside), so a layered `!important` base class beats `dark:!…` there. Keep `!` off any property a `dark:` variant changes.
- Tailwind utilities (including global `pt` classes) override PrimeVue styles. Unlayered CSS beats all layers, so SFC `<style>` blocks win over utilities: keep them on bespoke class names.
- Verify changes here with a production build (`pnpm build`, then `node .output/server/index.mjs`); dev and prod can disagree (see the `dark:` note above), so check both. Lightning CSS drops the `@layer a, b, c;` statement and keeps first-appearance order, which still gives the same result; if a prod-only mismatch appears, check the built CSS before renaming layers.

## Theme

- Light/dark is per device: `.dark` on `<html>` (PrimeVue's `darkModeSelector`, owned by `stores/theme.ts`). A saved `theme-preference` pins it; "System" clears it and the OS preference applies live.
- Colour themes are defined only in `app/theme/themes.ts` (`Record<ColorThemeName, ThemeDefinition>`; names from `COLOR_THEMES` in `@badger/shared-data`). `buildPreset` (`app/theme/preset.ts`) turns one into a PrimeVue preset.
- `plugins/theme.client.ts` swaps presets live with `usePreset`. The store never imports PrimeVue.
- The account's `colorTheme` wins over the `color-theme` cache, except for the demo account (`isDemo`), which stays device-only.
- `THEME_INIT_SCRIPT` (`utils/theme.ts`, an ES5 inline script in the head) paints each theme's surface before first paint through `--boot-surface`. Never set `--p-*` inline: it beats PrimeVue's stylesheet and blocks later swaps. Its parity test (`utils/theme.test.ts`) must stay green.
- `theme-color` follows the theme. iOS standalone ignores it, so `apple-mobile-web-app-status-bar-style` stays at its default.

## Breakpoints

`md` (768px) is the mobile/desktop divide. Templates use `md:`; script uses `useIsDesktop()` (VueUse `breakpointsTailwind`), never a literal. `BELOW_MD` (`utils/breakpoints.ts`) is the same divide as a media-query string for props like PrimeVue's `breakpoints`. `tailwind.config.ts` keeps the default `screens`; overriding them would need a matching breakpoints object everywhere `breakpointsTailwind` is used.

## Dialogs

Visual rules are in [DESIGN.md](DESIGN.md#dialogs-and-forms).

- Global `pt.dialog` in `nuxt.config.ts` makes every `Dialog` fullscreen below `md` (`Dialog` has no prop for it). Compact prompts opt out with `class="dialog-compact"`. `ConfirmDialog` is excluded automatically.
- Form dialogs use `SharedFormDialog` (`components/shared/FormDialog.vue`); its required `initialFocus` decides where focus starts. A dialog stacked on another sets `isolateEscape`, and the one underneath sets `suspendEscape` while the child is open: PrimeVue closes every open dialog on Escape.
- Dialogs reachable from several places are mounted once in `layouts/app.vue` and opened through a composable (`useBudgetFormDialog()`, `useReimbursementPicker()`, `useWhatsNewDialog()`).

## Layout contract (`layouts/app.vue`)

- `.app-shell` is a 100dvh flex column, padded by the top and side safe-area insets: the sidebar/content row above an in-flow `AppBottomBar` (mobile only). The document never scrolls (`app-layout-body` on `<body>`); the content scroller gets exactly the leftover height, so a page can use `h-full` for a pinned header with an inner scroll.
- Mobile `fixed` elements above the bottom bar offset by `calc(4rem+env(safe-area-inset-bottom))`.
- Every page renders `LayoutPageHeader` into the `#page-top-bar` teleport target, above the scroller; its leading control comes from `resolveHeaderLeading` (`utils/pageHeader.ts`).
- `utils/navigation.ts` is the single source of nav labels, icons and order for the sidebar, bottom bar and `NavDrawer`.
- `definePageMeta({ fullBleed: true })` drops the scroller's padding below `md` for edge-to-edge bands; sticky elements in such a page use `md:top-4`. Custom page-meta keys are typed in `app/types/page-meta.d.ts`.

## In-app upgrade

- The worker is prompt-mode (`registerType: "prompt"`, no `skipWaiting`). `plugins/sw-update.client.ts` is the only registrar and reloader: it reloads once on `controllerchange`, skipping only the claim of a first install. Never unregister the worker.
- `sw/sw-push.ts` skips waiting only when the `UPDATE_FLOW_MARKER` cache exists (`utils/swUpdate.ts`). Never delete or rename it; older installs need it.
- Display phase = server phase + worker state (`displayPhase()`). `failed` never offers Reload; retries back off.
- Reload is `reloadNow` (`utils/reloadNow.ts`), never called from polling.
- `useUpgrade` keeps `pendingUpgrade` in localStorage per user; the server is the source of truth. Rules: `utils/upgradeTracking.ts`, `utils/swUpdate.ts`.
- `UpgradeToast` owns the `upgrade` toast group and the `/system/info` poll (in-flight upgrades only). Announce toasts in `onMounted`, not setup.
- `useSystemInfo` is keyed per user.

## Cross-cutting rules

- Transaction edit locks (synced rows, transfer mirrors) live in `utils/transactionForm.ts` and mirror the API's rules (`apps/api/src/transactions/AGENTS.md`); change both together.
- Reports' monthly strip (`useMonthlySpending`) fetches 24-month pages with a 30-minute `staleTime`, which bounds the FX provider calls; keep the page size and stale time together. Transaction create/update/delete must invalidate `reportKeys.all`, or the strip's cached bars disagree with the report beside them.
- Transaction attachments: validation and the parallel uploader live in `utils/attachments.ts` and `utils/attachmentUploads.ts`; gates go through `utils/appConfig.ts`; presigned URLs are fetched on demand (`useAttachmentUrl`) and never cached in vue-query.
- Ledger accounts (cash, savings; `isLedgerAccountType`): the client never computes a balance difference. It posts the new amount to `POST /accounts/:id/balance` and the API records the adjustment.
- Reimbursement mutations (`composables/transactions/useReimbursements.ts`) and card-payoff retags (`invalidateReimbursementAffected`) must invalidate transactions, budgets, reports and accounts.
- OAuth consent (`pages/oauth/consent.vue`) is reachable by client-side navigation from any route, so the API frame-blocks every response. Allow stays disabled until the page has been visible for ~1s and a trusted input arrived (`utils/consentGate.ts`, clickjacking guard). Redirect paths go through `sanitizeRedirectPath` (same-origin relative only).
