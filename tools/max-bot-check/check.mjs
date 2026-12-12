// Opens Max's website with several browser-automation setups and reports which ones get Radware's
// bot challenge. It only loads pages: no login, no credentials. See README.md.
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";

const { values } = parseArgs({
    options: {
        url: { type: "string", multiple: true },
        runs: { type: "string", default: "2" },
        wait: { type: "string", default: "15" },
        only: { type: "string" },
    },
});
const URLS = values.url?.length ? values.url : ["https://www.max.co.il/"];
const RUNS = Number(values.runs);
const WAIT_MS = Number(values.wait) * 1000;
const CHROMIUM = process.env.CHROMIUM_PATH ?? "/usr/bin/chromium";
const OUT = process.env.OUT_DIR ?? "out";
// The same flags Badger's Docker image passes (PUPPETEER_ARGS).
const ARGS = ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage"];
const CHALLENGE_URL = /perfdrive|radware|shieldsquare/i;
const CHALLENGE_TEXT = /captcha|not a robot|verify you are (a )?human|please verify|אינני רובוט|אני לא רובוט/i;

async function puppeteerSetup(pkg, stealth) {
    const lib = (await import(pkg)).default;
    if (!stealth) return lib;
    const extra = await import("puppeteer-extra");
    const addExtra = extra.addExtra ?? extra.default.addExtra;
    const Stealth = (await import("puppeteer-extra-plugin-stealth")).default;
    const wrapped = addExtra(lib);
    wrapped.use(Stealth());
    return wrapped;
}

const VARIANTS = {
    // What Badger does today: puppeteer-extra with the stealth plugin over puppeteer 24.
    "badger-today": async (headless) => {
        const lib = await puppeteerSetup("puppeteer-core", true);
        const browser = await lib.launch({ executablePath: CHROMIUM, args: ARGS, headless });
        return { browser, page: await browser.newPage(), close: () => browser.close() };
    },
    // rebrowser's patched puppeteer (fixes the Runtime.enable leak), without the stealth plugin.
    rebrowser: async (headless) => {
        const lib = await puppeteerSetup("rebrowser-puppeteer-core", false);
        const browser = await lib.launch({ executablePath: CHROMIUM, args: ARGS, headless });
        return { browser, page: await browser.newPage(), close: () => browser.close() };
    },
    // rebrowser with the stealth plugin, the closest swap for Badger's current setup.
    "rebrowser-stealth": async (headless) => {
        const lib = await puppeteerSetup("rebrowser-puppeteer-core", true);
        const browser = await lib.launch({ executablePath: CHROMIUM, args: ARGS, headless });
        return { browser, page: await browser.newPage(), close: () => browser.close() };
    },
    // patchright (patched Playwright). Badger would have to drive Max with Playwright to use it.
    patchright: async (headless) => {
        const { chromium } = await import("patchright");
        const browser = await chromium.launch({
            executablePath: CHROMIUM,
            args: ["--disable-dev-shm-usage"],
            headless,
        });
        const context = await browser.newContext({ viewport: null });
        return { browser, page: await context.newPage(), close: () => browser.close() };
    },
};

async function visit(page, url) {
    const response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45_000 });
    await new Promise((resolve) => setTimeout(resolve, WAIT_MS));
    const frameUrls = page.frames().map((f) => f.url());
    const text = await page.evaluate(() => document.body?.innerText ?? "").catch(() => "");
    const title = await page.title().catch(() => "");
    const challenged = frameUrls.some((u) => CHALLENGE_URL.test(u)) || CHALLENGE_TEXT.test(`${title}\n${text}`);
    return { status: response?.status() ?? null, finalUrl: page.url(), title, challenged };
}

async function main() {
    await mkdir(OUT, { recursive: true });
    const modes = process.env.DISPLAY ? [true, false] : [true];
    if (!process.env.DISPLAY)
        console.log("No DISPLAY: running headless only (run under xvfb-run to test headful too).");
    const names = values.only ? values.only.split(",") : Object.keys(VARIANTS);
    const results = [];

    for (const url of URLS) {
        for (const name of names) {
            for (const headless of modes) {
                for (let run = 1; run <= RUNS; run++) {
                    const label = `${name} ${headless ? "headless" : "headful"} #${run}`;
                    let session;
                    const row = { url, variant: name, mode: headless ? "headless" : "headful", run };
                    try {
                        session = await VARIANTS[name](headless);
                        Object.assign(row, await visit(session.page, url));
                        const shot = join(OUT, `${results.length + 1}-${name}-${row.mode}-${run}.png`);
                        await session.page.screenshot({ path: shot });
                        row.screenshot = shot;
                    } catch (e) {
                        row.error = e instanceof Error ? e.message.split("\n")[0] : String(e);
                    } finally {
                        await session?.close().catch(() => undefined);
                    }
                    results.push(row);
                    const verdict = row.error ? `ERROR ${row.error}` : row.challenged ? "CHALLENGED" : "passed";
                    console.log(
                        `${label.padEnd(32)} ${verdict.padEnd(12)} HTTP ${row.status ?? "-"}  ${row.finalUrl ?? ""}`,
                    );
                }
            }
        }
    }

    await writeFile(join(OUT, "results.json"), JSON.stringify(results, null, 2));
    console.log(`\nScreenshots and results.json are in ${OUT}/`);
}

await main();
