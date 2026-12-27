import { cpSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Page } from "@playwright/test";

// Shared by the Playwright config (which starts the API) and the specs (which talk to it).

export const E2E_PORT = Number(process.env.E2E_PORT ?? 8091);
export const BASE_URL = `http://localhost:${E2E_PORT}`;
export const DATABASE_URL =
    process.env.E2E_DATABASE_URL ?? "postgresql://badger:badger_password@localhost:5433/badger_e2e";

export const E2E_DIR = resolve(__dirname, "..");
export const ROOT_DIR = resolve(E2E_DIR, "..");
export const API_DIR = resolve(ROOT_DIR, "apps/api");
export const BUILDS_DIR = resolve(E2E_DIR, ".builds");
export const CURRENT_BUILD_DIR = resolve(BUILDS_DIR, "current");
export const DATA_DIR = resolve(E2E_DIR, ".data");

/**
 * The builds scripts/build.mjs makes. `old` is the last release before the update flow (no update-flow marker);
 * `a` and `b` are the current code, with different build ids.
 */
export type BuildName = "old" | "a" | "b";

/** The Nuxt build id of a built bundle, which every page renders into `window.__NUXT__`. */
export const buildIdOf = (name: BuildName): string =>
    JSON.parse(readFileSync(join(BUILDS_DIR, name, "_nuxt/builds/latest.json"), "utf8")).id;

/** Makes e2e/.builds/current a copy of the named build; the API serves it per request, so no restart is needed. */
export function serveBuild(name: BuildName): void {
    rmSync(CURRENT_BUILD_DIR, { recursive: true, force: true });
    cpSync(join(BUILDS_DIR, name), CURRENT_BUILD_DIR, { recursive: true });
}

/** Opens the app and waits until its service worker controls the page. */
export async function waitForServiceWorker(page: Page): Promise<void> {
    await page.goto("/");
    // The first load only installs the worker; a reload lets it take control of the page.
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
    await page.reload();
    await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
}
