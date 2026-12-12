# Max mobile-API dry run

Checks whether syncing Max through [israeli-finance-scrapers](https://github.com/RebliNk17/israeli-finance-scrapers) (IFS, Max's mobile-app API, no browser) would line up with the Max transactions IBS already stored, before any of it is built into Badger.

1. `scrape_max.py` logs in to Max with IFS and saves what Max returns to a JSON file. It never touches Badger.
2. `compare.ts` runs that file through Badger's real duplicate matcher against a copy of your database and reports what would be skipped as already stored and what would be inserted. It writes nothing: every query runs in a read-only transaction.

## Before you start

- **The first run registers this script as a new phone with Max.** Max texts you a code to type in. Max may treat this as replacing your phone's registration, so the Max app might ask you to set it up again.
- **The script saves a device token**, so later runs don't need a new code. The token is in `~/badger-max-dryrun/max-device-token.json`. Treat it like your password: with your username and password, it skips the SMS check.
- **If the login fails, check you can still log in to Max's website or app before trying again.** Repeated failed logins can lock the account.
- **The output files hold your transactions.** Delete them when you're done (see [Clean up](#clean-up)).

## 1. Scrape Max

Needs [uv](https://docs.astral.sh/uv/getting-started/installation/), which fetches Python and the pinned IFS version itself. From the repo root:

```bash
uv run apps/api/src/scripts/max-mobile-dryrun/scrape_max.py --start-date 2026-08-01
```

- Pick a `--start-date` at least a couple of months before Max broke, so the scrape overlaps the period IBS already synced. That overlap is what the comparison checks.
- It asks for your Max username, password and the SMS code. Instead of typing the username and password, you can set them in the `MAX_USERNAME` and `MAX_PASSWORD` environment variables.
- It prints a summary per card and saves `~/badger-max-dryrun/max-scrape-<time>.json`.
- **A `WARNING` about months means Max reported an error for those months**, and their transactions may be missing. IFS itself would have hidden this.

## 2. Compare with Badger

Run it against a restored backup in your local dev Postgres, not against the live database. The production compose file doesn't expose the database anyway.

1. Copy the latest backup from your server, `backups/last/<db>-latest.sql.gz`, to the repo root.
2. Restore it into a separate database in the dev Postgres:

    ```bash
    docker compose -f docker-compose.dev.yml up -d postgres
    docker exec badger-postgres createdb -U badger badger_maxcheck
    docker cp badger-latest.sql.gz badger-postgres:/tmp/maxcheck.sql.gz
    docker exec badger-postgres sh -c "gunzip -c /tmp/maxcheck.sql.gz | psql -q -U badger -d badger_maxcheck"
    ```

    If your production database user isn't `badger`, the restore prints `role ... does not exist` errors for ownership lines. Those are harmless.

3. Install dependencies and run the comparison (`--email` is the email you sign in to Badger with):

    ```bash
    pnpm install
    pnpm --filter api prisma:generate
    DATABASE_URL="postgresql://badger:badger_password@localhost:5433/badger_maxcheck" \
      pnpm --filter api max:dryrun-compare --file="$HOME/badger-max-dryrun/max-scrape-<time>.json" --email=you@example.com
    ```

    On Windows PowerShell, set the variable first with `$env:DATABASE_URL="postgresql://..."` and pass `--file=$HOME\badger-max-dryrun\max-scrape-<time>.json`.

## Reading the report

- **Cards**: each Max card should map to an existing account. "NO existing account" means the card number format differs from IBS's, and every row would be imported again under a new account.
- **Two variants**:
    - **IFS output as-is.**
    - **IBS-shaped**: installment IDs and dates rewritten the way IBS writes them. This is what a port would do.

    For each variant:
    - **already stored**: would be skipped, broken down by which duplicate rule matched.
    - **would be inserted, dated after the last IBS sync**: expected, since Max hasn't synced since then.
    - **would be inserted, in the period IBS already synced**: likely duplicates. Each is listed with the stored rows it probably duplicates.
    - **stored rows this scrape didn't return**: data IFS is missing compared with IBS.

**The IBS-shaped variant should show close to zero likely duplicates and missing rows.** If it does, switching would be safe for your data. The counts section has no transaction details, so you can share it as is.

## Probe: register without signing the phone app out

Max allows one registered app device, so the scrape above signs the Max phone app out (it registers with `overrideRegistration: true`). `probe_override.py` asks Max to register a fresh device with `false` instead, and prints only Max's status codes, message and screen ids.

1. Sign in to the Max phone app.
2. Run `uv run apps/api/src/scripts/max-mobile-dryrun/probe_override.py`. If Max texts a code, enter it to finish registering, or leave it empty to stop there.
3. Check whether the phone app is still signed in.
4. If it registered, use the phone app as usual for a day, then check the probe's token still works: `uv run apps/api/src/scripts/max-mobile-dryrun/scrape_max.py --token-file ~/badger-max-dryrun/max-device-token-no-override.json`.

## Clean up

```bash
docker exec badger-postgres sh -c "dropdb -U badger badger_maxcheck; rm /tmp/maxcheck.sql.gz"
rm badger-latest.sql.gz
rm -r ~/badger-max-dryrun
```

Deleting the folder also deletes the device token. Keep `max-device-token.json` only if you plan to run the scrape again soon.
