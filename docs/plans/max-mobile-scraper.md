# Plan: Max through its mobile API, in a new `@badger/scrapers` package

Status: ready to implement. Working notes for the implementation PRs: delete this file once they've merged (the repo keeps no plan docs, see root `AGENTS.md`).

## Why

Max added a Radware captcha to its website, so the `max` scraper in israeli-bank-scrapers (IBS) fails. Max's Android app talks to a JSON API (`mpg.max.co.il/.../lcapi`) that has no captcha. The Python library israeli-finance-scrapers (IFS, Apache-2.0) already logs in to that API. It registers itself as a phone once, through an SMS code, and then keeps a device token.

We port that client to TypeScript in a new workspace package. Its output keeps the exact shape IBS produces for Max, so either source can import into the same accounts without duplicates. In bank-sync, the mobile API becomes Max's first choice and IBS its fallback.

## Evidence so far (dry run)

`apps/api/src/scripts/max-mobile-dryrun/` scrapes Max with IFS and compares the result against a restored backup using Badger's real dedup (`matchStoredRows`). We ran it on one real account, scraping about 4 months, with IBS's last successful sync on Dec 6.

| Check                                             | Result                                                                                   |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Rows scraped                                      | 125                                                                                      |
| Already stored                                    | 125: 119 `identical`, 6 `sameDay` (same id and day, amount or description differs)       |
| Likely duplicates (new rows in the synced period) | 0                                                                                        |
| Stored rows the scrape didn't return              | 0                                                                                        |
| Card mapping                                      | 2519 → existing account. 9711 → no account: an unused card with no rows in the period    |
| Month warning                                     | 01/2027: `Gen.Status=-1`, no `DO.Trans`. This is the upcoming billing month, still empty |

**Not covered by that run**, so the plan guards each of these explicitly:

- **Installments:** the account has none, and the as-is and IBS-shaped variants came out identical.
- **Pending charges:** there were none after Dec 3.
- **Field-level equality of matched rows:** the run didn't compare category, memo or currency.
- **Balances.**

**Confirmed since:** Max allows one registered app device per account. Registering Badger signed the Max phone app out, and signing back in to the app takes the registration back. Nobody with installments can run the dry run, so installments stay unverified against real data.

## Decisions

1. **New package `packages/scrapers`, named `@badger/scrapers`.** It holds browserless scrapers. Max is the first, and the layout lets more providers be added later.
2. **The package is framework-free.** It has no Nest, no Prisma, no Badger error codes and no global state. bank-sync wraps it.
3. **Its output contract is "what IBS returns for this provider"**, so the package owns the compatibility rules and tests them. The API maps that output into `ImportCandidate` the same way it maps IBS output.
4. **The person chooses the sync method; the app connection is opt-in.** Connections stay `companyId: "max"` and gain `syncMethod`:
    - `website` (IBS) is the default;
    - `app` (the mobile API) signs the person out of the Max phone app, so Badger never switches to it on its own, never uses it as a fallback for website connections, and states the sign-out before Max sends a code;
    - with `app`, IBS is the fallback: the website doesn't affect the phone app.
5. **One source per run.** Never merge rows from both sources in one run, and never import a partial mobile scrape.
6. **Device registration (enrollment) happens only when a person asks for it** (flows A and B in the [design canvas](https://claude.ai/artifact/PLuZ6LfZmVTGrALJFSDN9b)). A sync never registers a device, because each registration sends an SMS and may sign the person's phone out.
7. **The device token lives in the PIN-encrypted credentials blob**, next to the password. Nothing about it is stored in plaintext except `syncMethod` and a `deviceVerifiedAt` timestamp.

## 1. Package design

Model it on `packages/utils`, which is consumed from a compiled `dist` like `shared-data`, with the improvements below.

```
packages/scrapers/
  package.json
  tsconfig.json          # extends @repo/typescript-config/base.json
  tsconfig.build.json    # excludes **/*.spec.ts
  eslint.config.mjs      # same as utils
  vitest.config.ts
  NOTICE                 # IFS attribution (see Licensing)
  README.md              # for humans: purpose, how to add a provider
  src/
    index.ts             # public API only
    errors.ts            # ScraperError, ScraperErrorCode, phase
    http.ts              # fetch wrapper: timeout, AbortSignal, JSON, redacted trace
    types.ts             # ScrapeResult, ScrapedAccount, ScrapedTransaction
    max/
      index.ts
      client.ts          # envelope, commands, session state
      login.ts           # C391, C305
      enrollment.ts      # C660, C661, C666
      fetch.ts           # C495, C382, month loop
      map.ts             # raw row → ScrapedTransaction (IBS-compatible)
      guards.ts          # runtime checks on each response we read
      fixtures/          # synthetic JSON responses for tests
      *.spec.ts
```

`package.json`:

- `"private": true`, `"license": "AGPL-3.0-only"`, and `"engines": { "node": ">=22.19" }`.
- No `"type"` field, so the output is CommonJS. That's what the API runs (`apps/api` has no `"type": "module"`, and SWC and Jest emit CJS). An ESM-only package would break `require` in Jest and the Nest build.
- `"main": "./dist/index.js"`, `"types": "./dist/index.d.ts"`.
- `"exports": { ".": { "types": "./dist/index.d.ts", "default": "./dist/index.js" }, "./package.json": "./package.json" }`. Don't add the `"module": "./src/index.ts"` condition that `shared-data` has: that exists for the web's Vite build, and the web must never bundle this package.
- `"files": ["dist"]` and `"sideEffects": false`.
- Scripts:
    - `"build": "tsc -p tsconfig.build.json"`
    - `"dev": "tsc -p tsconfig.build.json --watch --preserveWatchOutput"`
    - `"lint": "eslint ."`
    - `"check-types": "tsc --noEmit"`
    - `"test": "vitest run"`
- **No runtime dependencies.** Use Node 22's global `fetch`, `AbortSignal.timeout` and `node:crypto` (`randomUUID`, `createHash`). Dev dependencies: `@types/node`, `vitest`, plus the shared eslint and typescript configs.

`tsconfig.json`:

- Extend base.
- `"module": "nodenext"`, `"moduleResolution": "nodenext"`, `"declaration": true`, `"declarationMap": true`, `"sourceMap": true`.
- `"lib": ["es2022"]` and `"types": ["node"]`, without `DOM`, so browser globals can't slip in.
- `rootDir: src`, `outDir: dist`.
- Base already sets `strict` and `noUncheckedIndexedAccess`. Keep both: this code parses untrusted JSON.

Rules inside the package:

- **No globals.** No `moment`-style default timezone, no module-level mutable state, no `console`. Take an optional `logger: { debug, info, warn }`, and log only command ids, HTTP status, `Gen.Status`/`RC` and counts. Never log a request or response body: they contain the password, OTP, device token and transactions.
- **Everything injectable:** `fetch` (for proxies and tests), `now()` (for month ranges), `signal`, `timeoutMs` per request (default 30s).
- **Dates are calendar strings (`YYYY-MM-DD`)**, as Max shows them in Israel, with no `Date` objects in the output. The API converts them (see section 3).
- **Errors:** throw `ScraperError` with:
    - `code`: one of `INVALID_CREDENTIALS | ACCOUNT_BLOCKED | CHANGE_PASSWORD | DEVICE_NOT_REGISTERED | INVALID_OTP | OTP_SESSION_EXPIRED | TIMEOUT | NETWORK | UNEXPECTED_RESPONSE | MONTH_FAILED | INSTALLMENT_UNREADABLE | APP_VERSION_REJECTED`;
    - `phase`: `"login" | "fetch"`;
    - `detail`: command id, RC and status only.
- **Validate before reading.** Every response goes through a hand-written guard for the fields we read. A missing or mistyped field throws `UNEXPECTED_RESPONSE` naming the command and field. A response that looks wrong must never pass as "no transactions".

Workspace wiring:

- `apps/api/package.json`: `"@badger/scrapers": "workspace:*"`.
- Turbo needs no change: `build`, `check-types`, `test` and `dev` already depend on `^build`, and `pnpm dev:api` builds `api^...`.
- `Dockerfile`:
    - add `COPY packages/scrapers/package.json packages/scrapers/` in both install stages (next to the `utils` lines);
    - add `COPY --from=build /app/packages/scrapers/dist ./node_modules/@badger/scrapers/dist` in the runtime stage.
    - Check: `docker build` then `node -e "require('@badger/scrapers')"` inside the image.
- Root `AGENTS.md` "Shared packages" line: add `scrapers` (browserless bank scrapers, compiled to CJS).

Licensing: IFS is Apache-2.0, which may be included in an AGPL-3.0 project. Keep `NOTICE` with IFS's copyright line (`Copyright 2026 RebliNk17`), a link to the repo, the Apache-2.0 text or link, and a statement that the Max client is a modified TypeScript port. Add a header comment in `src/max/client.ts` pointing at `NOTICE`.

## 2. The Max client

Protocol, taken from IFS 0.9.6 `providers/cards/max.py` (re-read that file when implementing):

**Endpoint and headers**

- Base URL `https://mpg.max.co.il/MPG49/DRS04/TPS2/lcapi`. Every call is a POST to `/C{id}/post`.
- Headers:
    - `Content-Type: application/json; charset=utf-8`
    - `Accept: application/json`
    - `Cache-Control: No-Transform`
    - `X-Requested-With: com.leumicard.wallet`
    - `User-Agent: okhttp/4.12.0`

**Envelope** (every body): `AppId "505"`, `AppTp "756"`, `DId`, `Fpr`, `FprSdkReqId`, `FprSdk`, `SId`, `Lang`, `Pl "16"`, `Cv "20.90.1"`, `BVer "20.90.1.37"`, plus `vars` when given.

- Make `Cv`/`BVer` options, defaulting to these values. If Max starts rejecting old app versions, an env var can fix it without a release. Map any "update the app" answer to `APP_VERSION_REJECTED`.
- `Lang`: IFS sends `"en"`, which may make merchant names, categories and the installment comment English. IBS reads the Hebrew website. Phase 0 settles which value reproduces IBS's text; default to that.

**Device identity**

- `DId = "LC_" + uuid`, `keyFp = uuid`, `Fpr = sha256_hex(keyFp + DId)`. `SId` is a fresh uuid per session, replaced by `NewSId` after login.
- The device token is `JSON.stringify({ dId, keyFp, fpr })`, and the package treats it as an opaque string.

**Login** (`scrape` with a token)

1. `C391`, vars `{ lat: 0, lon: 0, mod: "Pixel 3", osVer: "11", vnum: BVer }`.
2. `C305`, vars `{ uName, pass, uId: 0, eP: false, uRecreate: false, gistInfo: false, swUser: false, action: 0 }`.
    - Success: `DO.Gen.UAuth === true && DO.Gen.Status === 0`. Take `NewSId` and `DO.DLCards`.
    - `RC` in {4, 11, 14, 15}, or a message containing `שגויים` or `אינם נכונים` → `INVALID_CREDENTIALS`.
    - A message containing `נחסם`, `נעול` or `ננעל` → `ACCOUNT_BLOCKED`.
    - Find and add the change-password signal (IFS has none; IBS's `max.ts` has one) → `CHANGE_PASSWORD`.
    - **Anything else → `DEVICE_NOT_REGISTERED`, with the RC logged. Never continue to enrollment here** (IFS does, which would send an SMS from a background sync).

**Enrollment** (two calls, one session):

- `startEnrollment({ username, password })`:
    - runs C391 and C305 first. If C305 succeeds, the device is already registered: return the token, no SMS. A credential error stops here, before a second login attempt;
    - then `C660 {}` and `C661 { hash: "u52s/9PLKC2", overrideRegistration: true, password, sourceScreen: 2, username }`. RC 11 or the credential messages → `INVALID_CREDENTIALS`;
    - `DO.ScreenId === 3` means Max sent the SMS. Return `{ pendingState, sentAt }`. `pendingState` is serializable session state (`SId`, `DId`, `keyFp`, `Fpr`, `FprSdk*`); it has no password, and the API keeps it server-side.
- `completeEnrollment({ pendingState, otp })`:
    - generate a new `keyFp`, recompute `Fpr`, then `C666 { bioAllowed: false, otp, sourceScreen: 2 }`;
    - success: `DO.DO305.Gen.UAuth === true`. Return `{ deviceToken }`. Failure → `INVALID_OTP` (and `OTP_SESSION_EXPIRED` once we learn Max's signal for it).
    - Whether a wrong code can be retried in the same session is unknown: test it in Phase 0 and record the answer.

**Fetch**

- **Cards:** `DLCards` from login, else `C495` → `DO.Pnl.Cards`. Per card: `Number` (last 4, matches IBS `accountNumber`), `Index`, `Balance` (text: `יתרת מסגרת: ₪5,576.00 מתוך ₪10,000.00` → open-to-buy, limit).
- **Months:** every billing month from the start date's month through next month. `C382 { cIndexes: "<indices joined by ,>", cNum: "-1", month: "MMYYYY", sort: 0 }`.
- **Month checks** (IFS has none):
    - a response that isn't `CR.RS === 0`, `Gen.Status === 0` with `DO.Trans` → `MONTH_FAILED`;
    - **except next month**, where `Gen.Status === -1` with no `DO.Trans` means "nothing billed yet" (seen in the dry run) and counts as empty.
    - Keep this strict. If real accounts show `-1` for a past month that is genuinely empty, relax it with a fixture for that case.
- **Sections in `DO.Trans`:** `ListCycleDate`, `ListImmediate`, `ListForeign`, `ListMoneyPockets`, `ListRefunds`, `ListApprovals`. Approvals are pending; see the mapping rules. Keep only rows with `Type === 0`, and only cards in the card list.
- **Rows repeat across months:** dedupe within the scrape on (identifier, date, charged amount, installment number), as IFS does.

**Mapping: the IBS-compatibility contract**

Mirror IBS's `max` scraper exactly. On the implementer's machine, read the installed fork: `node_modules/israeli-bank-scrapers/lib/scrapers/max.js`, from the commit pinned in `apps/api/package.json`. Each rule below gets a unit test.

- **Identifier:** `OriginalARN` only. IBS uses `dealData.arn`. Don't fall back to `TId` as IFS does: IBS has no such fallback, so a TId row would be a row IBS never imported. No ARN → `identifier: null`, which bank-sync skips, as with IBS.
- **Installments:**
    - the identifier is `${arn}_${number}`;
    - `date` is the purchase date moved forward `number - 1` months, clamped to the month's end (IBS `fixInstallments`; the dry-run adapter's `addMonthsClamped`);
    - `number`/`total` are read from `Comments` the same way IBS reads its comment field. Check the regex and whether IBS also uses a plan field.
- **Installment guard:** if `PlanDesc` (or IBS's equivalent signal) marks a row as an installment plan but `number`/`total` can't be read, throw `INSTALLMENT_UNREADABLE` and fail the whole scrape. Without this, the row gets the bare ARN and the purchase date every month. The first payment duplicates a stored one, and every later payment is silently dropped as "already imported". Check how IBS types `קרדיט` (credit) plans before deciding whether they need payment numbers.
- **Amounts:**
    - `chargedAmount = -ActualPayment` (the monthly payment, never the deal total);
    - `originalAmount` from `OriginalAmountDouble`, then `OriginalAmount`;
    - `chargedCurrency` from `PaymentCurrency` mapped like IBS (376 → ILS, 840 → USD, 978 → EUR, else the original currency);
    - `originalCurrency` as IFS derives it.
- **Dates:**
    - `date`: the purchase date from `PurchaseDateTime`/`PurchaseDate`, moved for installments;
    - `processedDate`: `PaymentDate`;
    - both are `YYYY-MM-DD` in Israel.
- **Text fields:** `description` from `MerchantDescription`, `memo` from `Comments`, `category` from `CName`. Phase 0 confirms these equal IBS's values for the same rows. The category name drives category matching and auto-creation in `transaction-import.service.ts`, so a different spelling would create new categories.
- **Pending rows (`ListApprovals`):** do exactly what IBS does for Max.
    - If IBS doesn't return pending Max rows, drop them.
    - If it does, they must carry the same identifier that the settled row will later have. Otherwise the pending row and the settled row both get imported.
    - Untested in the dry run: verify in Phase 0 with a fresh card purchase.
- **Cards with no transactions in the window:** return them with `txns: []` and their balance, and let the API decide (section 3). Card 9711 must not become an account.
- **Balance per card:** `-(limit - openToBuy)`, as `BALANCE_KIND_BY_COMPANY.max` (`utilized_credit`) expects; `cardFrame = limit`; `balanceDate = null` (IBS took it from `CycleSummary`, which this API doesn't call).

Public API:

```ts
scrapeMax(opts: { username; password; deviceToken; startDate: "YYYY-MM-DD"; fetch?; logger?; signal?; now?; appVersion? }): Promise<ScrapeResult>
startMaxEnrollment(opts: { username; password; fetch?; logger?; signal? }): Promise<{ alreadyRegistered: true; deviceToken } | { alreadyRegistered: false; pendingState; sentAt }>
completeMaxEnrollment(opts: { pendingState; otp; fetch?; logger?; signal? }): Promise<{ deviceToken }>
```

`ScrapeResult.accounts[]` holds `{ accountNumber, balance, cardFrame, balanceDate, txns[] }`. Each txn has IBS's field names (`identifier`, `date`, `processedDate`, `originalAmount`, `originalCurrency`, `chargedAmount`, `chargedCurrency`, `description`, `memo`, `type`, `installments`, `status`, `category`), with string dates.

## 3. bank-sync integration

**Runners**

- Split `ScraperService.scrapeConnection` into two runners with the same result type (`ScrapeConnectionResult`):
    - `IbsRunner`: today's code, unchanged, including the browser and Cal proxy handling;
    - `MaxMobileRunner`: calls `scrapeMax` and maps its result.
- The mobile runner must not launch or connect a browser, and must not take a `BANK_SYNC_CONCURRENCY` browser slot; give it its own small cap. Today the browser is acquired before anything else, so move that inside `IbsRunner`.

**Mapping `ScrapedTransaction` → `ImportCandidate`**

- Build it like the IBS loop in `scraper.service.ts`, with these differences:
    - `transactionDate` and `postedDate` are UTC midnight of the `YYYY-MM-DD` string;
    - `legacyTransactionDate` and `legacyPostedDate` are the day before, which is what `legacyStoredDate` gives for IBS's Jerusalem-midnight instants.
- Share one helper and test it against `toSourceCalendarDate`/`legacyStoredDate` on IBS-style input, so both paths provably produce the same dates.
- Port the dry-run adapter's spec cases (`max-mobile-adapter.spec.ts`) to the package and API tests.

**Source order for `max`** (a `ScraperSourcePlan`, unit-tested as a pure function):

| Situation                                                                                              | Do                                                                                                                  |
| ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| `MAX_MOBILE_API=off` (kill switch env var, default on)                                                 | IBS only                                                                                                            |
| `syncMethod` is `website`                                                                              | IBS only                                                                                                            |
| `syncMethod` is `app` but no device token                                                              | IBS only; the row asks to verify                                                                                    |
| Mobile succeeds                                                                                        | Import it. Done                                                                                                     |
| Mobile fails in `phase: "login"` with `INVALID_CREDENTIALS`, `ACCOUNT_BLOCKED` or `CHANGE_PASSWORD`    | Fail with the mapped credential code. **No IBS**: a second failed login risks a lockout                             |
| Mobile fails with `DEVICE_NOT_REGISTERED`                                                              | Clear `deviceVerifiedAt`, fail with `MAX_VERIFICATION_REQUIRED`. **No IBS**: we can't be sure the password was fine |
| Max's answer shows the phone app took the registration back (once its RC is known, see Open questions) | Clear `deviceVerifiedAt` and run IBS in the same sync: that answer means the password was accepted                  |
| Mobile fails before Max answered C305 (`NETWORK`, `TIMEOUT`, HTTP 5xx on C391)                         | IBS                                                                                                                 |
| Mobile fails in `phase: "fetch"` (login succeeded, so the password is good)                            | IBS                                                                                                                 |
| IBS also fails                                                                                         | Fail with IBS's code, and log the mobile error next to it                                                           |

**Switching source**

- The first successful run from a source other than the connection's last successful one skips rows dated on or before that last success, and logs how many. This stops installment or pending rows whose ID or date differs between sources from importing twice when a person switches method. The cost: a late-posted charge in that window can be missed, once.

**Recording and error codes**

- Add a `ScraperJob.source` column (`"ibs" | "maxMobile"`) and a nullable `fallbackFrom` text column, holding the mobile error code when IBS ran as fallback. Show both in sync history only if cheap; the logs matter more.
- New codes in `SYNC_ERROR_CODES` (`packages/shared-data/src/sync-errors.ts`):
    - `BOT_CHALLENGE`: IBS hit Max's Radware challenge. Detect it from the failed page (its URL is on `validate.perfdrive.com`, or the challenge markup) in `runAttempt`, where the page is still open; it drives the "switch method" suggestion;
    - `MAX_VERIFICATION_REQUIRED`, `PROVIDER_RESPONSE_CHANGED` (from `UNEXPECTED_RESPONSE`, `INSTALLMENT_UNREADABLE`, `MONTH_FAILED`, `APP_VERSION_REJECTED`);
    - map `NETWORK` and `TIMEOUT` to `TIMEOUT`;
    - add web copy for each; `syncErrors.ts` must stay total.
- Auto-sync deletes its credential copy on credential errors. Don't add `MAX_VERIFICATION_REQUIRED` to that set: the password still works.

**Cards and balances**

- **Balance-only cards** (`txns: []`) record a balance only if a live account with that number already exists. Add an option to `AccountBalanceService.recordBalances` (or filter before calling it), so this source never creates an account from a balance. This covers card 9711.
- Account type and balance kind are unchanged: still `max`.

**Credentials and the device token**

- The token is stored as `maxDeviceToken` inside the encrypted credentials JSON.
- **Trap:** `updateConnection` replaces the whole blob with `dto.credentials`, which would silently drop the token.
    - Decrypt the old blob with the same PIN and carry `maxDeviceToken` over.
    - Drop it only when `username` changes.
    - Test both cases.
- Add `ScraperConnection.deviceVerifiedAt` (nullable timestamp, plaintext, not secret):
    - set on successful enrollment;
    - cleared when the token is dropped or Max rejects the device;
    - exposed on the connection response as `needsVerification` (`syncMethod === "app" && !deviceVerifiedAt && MAX_MOBILE_API on`), which drives the banner.
- `syncMethod` is plaintext on `ScraperConnection` (default `website`). Switching to `app` happens only through `verify/complete`; switching back to `website` keeps the token, so switching again needs no new SMS while Max still accepts it.
- Never return the token to the client or put it in logs, errors, debug artifacts or `ScraperJob.error`.

## 4. Verification endpoints

- `POST bank-sync/connections/:id/verify/start`, body `{ pin }` (the passkey flow unwraps the PIN client-side, as `useSyncUnlock` does today):
    - verify the PIN through the existing `pin-attempt-limiter`;
    - decrypt the credentials and call `startMaxEnrollment`;
    - keep `pendingState` in memory, keyed by `userId:connectionId`, for 10 minutes. bank-sync already assumes one API instance (`SyncRecoveryService`), so this is fine;
    - return `{ status: "codeSent", resendAvailableAt, expiresAt }`, or `{ status: "verified" }` when already registered (save the token as in complete).
    - Throttle per connection: at most 1 start per 60s and 5 per hour, since each start sends an SMS.
- `POST bank-sync/connections/:id/verify/complete`, body `{ pin, otp }`:
    - verify the PIN, load `pendingState`, call `completeMaxEnrollment`;
    - re-encrypt the credentials with `maxDeviceToken` added, and set `deviceVerifiedAt`;
    - delete the connection's `AutoSyncCredential` rows (the bank-sync invariant: credentials changed);
    - return `{ status: "verified", autoSyncNeedsRegrant }`, where the flag is true if a grant existed, so the UI can say auto-sync must be turned on again for Max. Without this, scheduled syncs of Max quietly stop.
    - Wrong code → 400 with a stable error key; the session stays if Max allows a retry.
- The client sends the PIN on both calls and keeps it in memory between them, as the unlock composable does today. The server keeps no plaintext credentials between the calls.

## 5. Web

Implement flows A and B from the [design canvas](https://claude.ai/artifact/PLuZ6LfZmVTGrALJFSDN9b); option C is out of scope.

- **A (new Max connection):** the add dialog gets a sync method step between login and code. **Max website** is selected by default and saves the connection. **Max app connection** shows the sign-out warning, and **Text me a code** (after unlock) leads to the code step. The connection is created in step 1, so leaving at step 3 keeps it on the website method.
- **B (existing connection):**
    - **Edit connection** gets the same sync method choice; choosing the app connection runs the same unlock, text and code steps;
    - the row's strip suggests **Switch method** when the last sync failed with `BOT_CHALLENGE`, and says **Max app connection ended** (with **Verify again** and **Use website**) when `syncMethod` is `app` and `needsVerification` is true;
    - the code step: 6 boxes with `autocomplete="one-time-code"` and `inputmode="numeric"`, plus resend with a countdown from `resendAvailableAt`;
    - on mobile these are bottom sheets, on desktop dialogs.
- After success, if `autoSyncNeedsRegrant`, show how to turn auto-sync back on.
- Follow `apps/web/DESIGN.md`. All copy is draft. Add Vitest coverage for the code input and the step state machine.

## 6. Phases and PRs

PR titles are Conventional Commits with no stack position; link the PRs in each body. Each PR passes `pnpm check-types`, `pnpm lint` (web at 0 warnings), `pnpm test` and `pnpm format:check`.

0. **Second dry run (before any port code). Extend `compare.ts`; no PR needed.**
    - For matched rows, report counts of differing description, category, memo, charged currency and posted date (counts only, so the output is shareable).
    - Compare each card's balance with the latest stored snapshot.
    - Count pending rows and installment rows.
    - Run it twice in `scrape_max.py`, with `Lang: "he"` and `"en"`, to see which one gives IBS's text.
    - Run it within a day of a new card purchase, so a pending row exists.
    - Run `probe_override.py` (registering with `overrideRegistration: false`) while the phone app is signed in. If Max lets both stay signed in, the sign-out warning and the "app connection ended" state may go away: update this plan.
    - Record the answers here. Also try a deliberately wrong OTP once, to learn Max's retry and expiry behaviour.
1. **`feat(scrapers): add browserless Max client`**: the package, the client, mapping, guards and tests, the Dockerfile and `AGENTS.md` lines, `NOTICE`. No consumer yet.
2. **`feat(bank-sync): sync Max through its mobile API with IBS as fallback`**:
    - runners, source plan, mapping helper;
    - `source`/`fallbackFrom`/`syncMethod`/`deviceVerifiedAt` migration;
    - new error codes and web copy;
    - token-preserving `updateConnection`, balance-only rule, kill switch;
    - `apps/api/changelog.json` entry;
    - edits to `bank-sync/AGENTS.md`: the source order, "a sync never enrolls", and the credential-merge trap. Keep within the word budget.
3. **`feat(bank-connections): verify Max with a one-time code`**: the endpoints, throttling, flows A and B.
4. **Clean up:** delete `apps/api/src/scripts/max-mobile-dryrun/`, its `max:dryrun-compare` script and this file.

## 7. Tests

Package (Vitest, fake `fetch` returning fixtures):

- **Login:** success; each credential RC and message; unknown RC → `DEVICE_NOT_REGISTERED`; and no C660/C661 call ever made from `scrapeMax`.
- **Enrollment:**
    - already registered → no C661;
    - `ScreenId` 3 → pending state;
    - C666 success → token round-trips through `scrapeMax`;
    - wrong OTP.
- **Months:**
    - the range spans a year boundary;
    - next month `-1` → empty;
    - past month `-1` → `MONTH_FAILED`;
    - missing `DO.Trans` → `MONTH_FAILED`.
- **Mapping:** every compatibility rule above, including clamping (Jan 31 + 1 month → Feb 28/29), the `TId`-only row → `identifier: null`, the installment guard, pending handling, dedupe of a row that appears in two months, and currency mapping.
- **Guards:** each command with a missing field → `UNEXPECTED_RESPONSE`.
- **Hygiene:** a log-capturing test that asserts no password, OTP or token appears in any log line or error message.

API (Jest, `PrismaService` mocked as usual):

- **Source plan:** every row of the table.
- **Mapping helper:** produces the same dates as the IBS path.
- **`updateConnection`:** keeps the token, and drops it on a username change.
- **Balances:** a balance-only card creates no account.
- **Verify endpoints:** PIN required, throttle, auto-sync copy deleted, pending-state expiry.

## 8. Risks

| Risk                                                          | Effect                                                                | Mitigation                                                                                                                                                                             |
| ------------------------------------------------------------- | --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Installment number can't be read (text format, `Lang`)        | One duplicate, then later payments missing: spending silently too low | `INSTALLMENT_UNREADABLE` fails the scrape. No real installment data to test with                                                                                                       |
| Installment ID/date rules differ from IBS's stored rows       | Each payment in the overlap imported twice, once                      | Mirror IBS `max.ts` rule by rule, with tests; the source-switch guard skips the overlap. Duplicates are visible and deletable; existing rows are never changed (import is insert-only) |
| Pending row gets a different ID from its settled row          | Charge counted twice                                                  | Mirror IBS on `ListApprovals`; Phase 0 with a fresh purchase                                                                                                                           |
| Category or description text differs (`Lang`)                 | New categories auto-created, rules stop matching                      | Phase 0 field-diff counts; pick the matching `Lang`                                                                                                                                    |
| A second failed login (mobile then IBS)                       | Account lockout                                                       | No IBS fallback after any C305 failure; credential codes are never retried (existing rule)                                                                                             |
| A sync sending SMS codes                                      | Spam, a phone app signed out without warning                          | Enrollment only from the verify endpoints, never from `scrapeMax`; tested                                                                                                              |
| Registration signs the person's Max phone app out (confirmed) | Badger and the phone app can't both be signed in                      | App connection is opt-in, the sign-out is stated before any SMS, and the row says when the phone app took over; `probe_override.py` checks for a way around it                         |
| Unused card becomes an account                                | Empty "9711" account                                                  | Balance-only cards never create accounts                                                                                                                                               |
| Max returns errors for a real month                           | Missing rows                                                          | `MONTH_FAILED` fails the run; each sync re-scrapes the full lookback window, so a later good run fills the gap                                                                         |
| Max rejects the old app version, or changes the API           | Max sync fails                                                        | `APP_VERSION_REJECTED`/`PROVIDER_RESPONSE_CHANGED`, configurable version, IBS fallback, `MAX_MOBILE_API=off` kill switch                                                               |
| Device token leaks                                            | Account access without the SMS check (with the password)              | Only inside the PIN-encrypted blob and the auto-sync copy; never logged or returned; covered by the hygiene test                                                                       |
| Token silently dropped on a credential edit                   | Back to IBS without notice                                            | Merge in `updateConnection`, tested; `deviceVerifiedAt` drives the banner                                                                                                              |
| Auto-sync copy deleted on verification                        | Scheduled Max syncs stop                                              | `autoSyncNeedsRegrant` in the response and UI                                                                                                                                          |
| Licence                                                       | Apache-2.0 terms                                                      | `NOTICE` and change statement (see Licensing)                                                                                                                                          |

## Open questions (answer in Phase 0, then update this file)

- Which `Lang` value reproduces IBS's description, category and installment comment?
- Does IBS return pending Max rows, and with which identifier?
- How does IBS type `קרדיט` plans, and do they carry payment numbers?
- Can a wrong OTP be retried in the same session, and when does the session expire?
- What RC does C305 return for a device Max no longer recognises? (Logged by the `DEVICE_NOT_REGISTERED` path once it happens.)
- Can Badger register without taking over the phone app (`probe_override.py`)?
- What does C305 return when the phone app has taken the registration back?
