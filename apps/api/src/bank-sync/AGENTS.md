# bank-sync

Scrapes Israeli banks with `israeli-bank-scrapers` (IBS) + `puppeteer-extra` (stealth). Overview in `apps/api/ARCHITECTURE.md`.

- Credentials are encrypted with the user's sync **PIN** (see `crypto/AGENTS.md`); no connection can be created before a PIN is set. Changing the PIN re-encrypts the verifier and deletes `SyncPasskey` rows, but not stored connection credentials.
- An `AutoSyncCredential` row must be deleted wherever a connection's credentials change or it is deleted (soft delete: the cascade won't fire). A PIN change deletes the auto-sync grant with the passkeys.
- A grant's `pushSubscriptionId` is `SET NULL` on delete, so a dead device detaches its grant (`detachAutoSyncGrant`) and detached grants never run; deliberate removals delete the grant. `POST bank-sync/auto-sync/attach` re-links one; a wrong device key is 403, never 401 (401 triggers the web client's session refresh).
- `SyncPasskey` rows hold only a browser-wrapped PIN (no server-side WebAuthn); registration needs `verifyPin` and is capped at `MAX_PASSKEYS`.
- `POST bank-sync/auto-sync/run` is public and throttled, with one uniform 401. It checks the device key before consuming the run token. K, PIN and token never reach logs or errors.
- Scraped rows go through `transactions/transaction-import.service.ts`, never straight to `Transaction`.
- Without `BROWSERLESS_URL`, launch Chromium through `puppeteer-extra` and pass it to IBS; IBS's own puppeteer loses stealth. IBS is the shai-raz fork pinned to a commit (upstream breaks `visaCal`). `BANK_SYNC_CONCURRENCY` caps sessions.
- `CAL_PROXY_URL` runs `visaCal` in a proxied context (Cal blocks datacenter IPs); one direct retry, never after a credential error (avoids lockouts).
- Debug artifacts are bank-page content: R2 when configured, local disk only with `STORE_SCRAPER_DEBUG_LOCALLY=true`, otherwise nothing.
- Every failure path must set `errorCode` (`withSyncErrorCode` / `syncErrorCodeOf`); the web copy map is total over `SYNC_ERROR_CODES`.
- `SyncRecoveryService` interrupts every pending/running run on boot (single API instance only).

## Balances

- Balances come off scraped accounts, not summed transactions. `AccountBalanceService` saves them in its own try/catch, so a balance failure never fails the sync; the account-type sweep has its own.
- **`balance` means different things per provider**: money in the account (banks), next charge (`visaCal`), or consumed credit (`max`, `isracard`, `amex`). `BALANCE_KIND_BY_COMPANY` (`@badger/shared-data`) is total, so a new provider won't compile until its kind is declared. Never sum across kinds, nor `cardFrame` across accounts.

## Dates

IBS's first scrape sets `moment.tz.setDefault('Asia/Jerusalem')` globally, leaking into every later `moment()`. Scraped dates become UTC midnight of the provider's local day (`scraped-date.util.ts`, zone from `SOURCE_TIMEZONE_BY_COMPANY`). Never pass `new Date(txn.date)` to a `@db.Date` column.
