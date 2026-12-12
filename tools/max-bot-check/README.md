# Max bot-check test

Which browser-automation setups get Max's Radware bot challenge, from the machine Badger runs on. It only opens pages: no login, no credentials. It isn't part of the pnpm workspace and has its own dependencies.

It opens each URL with four setups, each headless and with a visible window (a virtual display, Xvfb), twice by default:

| Setup               | What it is                                                                                        |
| ------------------- | ------------------------------------------------------------------------------------------------- |
| `badger-today`      | What Badger does now: puppeteer 24 with puppeteer-extra's stealth plugin                          |
| `rebrowser`         | `rebrowser-puppeteer-core`, a patched puppeteer that hides the `Runtime.enable` automation signal |
| `rebrowser-stealth` | The same, plus the stealth plugin: the closest swap for Badger's current setup                    |
| `patchright`        | patchright, a patched Playwright. Using it would mean driving Max with Playwright instead of IBS  |

All four use the same Chromium as Badger's Docker image (Debian's `chromium` package).

## Run it

Run it on the server Badger runs on: the server's IP is part of what Radware judges. It needs Docker and takes about 5 minutes.

1. Copy this folder to the server, for example `scp -r tools/max-bot-check you@your-server:~/max-bot-check`.
2. Pick the URL to test. Badger logs a line like `[DEBUG failure] max url=...` when the Max sync fails: that URL is where the challenge appeared. Without `--url` the script opens `https://www.max.co.il/`.
3. On the server:

    ```bash
    cd ~/max-bot-check
    docker run --rm -v "$PWD":/work node:22-bookworm-slim sh /work/run.sh --url "https://www.max.co.il/"
    ```

    Options: `--url` (repeat it for several pages), `--runs 3`, `--wait 20` (seconds to wait after loading), `--only rebrowser,patchright`.

## Reading it

Each line says `passed`, `CHALLENGED` or `ERROR`. A page counts as challenged when a frame comes from Radware (`perfdrive`, `radware`, `shieldsquare`) or the page asks for a captcha. Check the screenshots in `out/` too: a challenge the script doesn't recognise still shows on them.

- **`badger-today` passes too:** this page doesn't trigger the challenge. It may come only after submitting the login form, which this test doesn't do.
- **Only some setups pass:** those are the candidates. Run again later to see if it holds.
- **Headful passes but headless doesn't:** Badger could run Chromium with a visible window on a virtual display.

The output holds no personal data, so you can share the table.

## Clean up

`out/` is written by the container as root, so delete it through Docker, then the folder and the image:

```bash
docker run --rm -v "$PWD":/work node:22-bookworm-slim rm -rf /work/out
cd ~ && rm -r ~/max-bot-check
docker image rm node:22-bookworm-slim   # unless something else uses it
```
