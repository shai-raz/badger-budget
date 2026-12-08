# /// script
# requires-python = ">=3.11"
# dependencies = ["israeli-finance-scrapers==0.9.6"]
# ///
"""Dry-run scrape of Max through israeli-finance-scrapers (IFS), Max's mobile-app API.

Writes what Max returns to a local JSON file for `compare.ts`. It never touches Badger.

    uv run apps/api/src/scripts/max-mobile-dryrun/scrape_max.py --start-date 2026-08-01

Logging in registers this script as a new phone with Max: the first run asks for the SMS
code Max sends, and saves the device token so later runs don't. Max may treat that as
replacing the device your Max app is registered on.
"""

from __future__ import annotations

import argparse
import asyncio
import getpass
import json
import os
import sys
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Any

from israeli_finance_scrapers import MaxScraper, ScraperOptions

IFS_VERSION = "0.9.6"
# Section lists of Max's C382 (monthly transactions) response, as IFS reads them.
C382_SECTIONS = (
    "ListCycleDate",
    "ListImmediate",
    "ListForeign",
    "ListMoneyPockets",
    "ListRefunds",
    "ListApprovals",
)
# Error types where running again could lock the Max account or burn SMS codes.
STOP_ERRORS = {"INVALID_CREDENTIALS", "ACCOUNT_BLOCKED", "INVALID_OTP", "CHANGE_PASSWORD"}


class RecordingMaxScraper(MaxScraper):
    """MaxScraper that records each call's status codes (never bodies or credentials).

    IFS ignores Max's status fields, so a month that failed comes back empty with
    success=True. These records let the run flag such months instead.
    """

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, **kwargs)
        self.calls: list[dict[str, Any]] = []

    async def _post_cmd(self, cmd_id: int | str, vars_dict: dict[str, Any] | None = None):
        record: dict[str, Any] = {"cmd": f"C{cmd_id}"}
        if str(cmd_id) == "382" and vars_dict:
            record["month"] = vars_dict.get("month")
        try:
            resp = await super()._post_cmd(cmd_id, vars_dict)
        except Exception as exc:
            record["error"] = type(exc).__name__
            self.calls.append(record)
            raise
        record.update(_status_of(resp))
        if str(cmd_id) == "382":
            trans = (resp.get("DO") or {}).get("Trans")
            record["hasTrans"] = isinstance(trans, dict)
            if isinstance(trans, dict):
                record["sections"] = {s: len(trans.get(s) or []) for s in C382_SECTIONS if trans.get(s)}
        self.calls.append(record)
        return resp


def _status_of(resp: Any) -> dict[str, Any]:
    if not isinstance(resp, dict):
        return {"nonObjectBody": True}
    cr = resp.get("CR") or {}
    do = resp.get("DO") or {}
    gen = (do.get("Gen") or {}) if isinstance(do, dict) else {}
    return {
        "rs": cr.get("RS"),
        "status": gen.get("Status"),
        "rc": gen.get("RC"),
        "hasDO": isinstance(resp.get("DO"), dict),
    }


def call_warnings(calls: list[dict[str, Any]]) -> list[str]:
    """Months whose C382 call doesn't look like a clean success."""
    warnings = []
    for call in calls:
        if call["cmd"] != "C382":
            continue
        problems = []
        if call.get("error"):
            problems.append(f"raised {call['error']}")
        if call.get("rs") not in (0, None):
            problems.append(f"CR.RS={call.get('rs')}")
        if call.get("status") not in (0, None):
            problems.append(f"Gen.Status={call.get('status')}")
        if not call.get("error") and not call.get("hasTrans"):
            problems.append("no DO.Trans in the response")
        if problems:
            warnings.append(f"month {call.get('month')}: " + ", ".join(problems))
    return warnings


def parse_args() -> argparse.Namespace:
    default_out = Path.home() / "badger-max-dryrun"
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawTextHelpFormatter)
    parser.add_argument(
        "--start-date",
        default=(date.today() - timedelta(days=120)).isoformat(),
        help="First day to scrape, YYYY-MM-DD (default: 120 days ago). Pick a period IBS already synced.",
    )
    parser.add_argument("--out-dir", type=Path, default=default_out, help=f"Default: {default_out}")
    parser.add_argument(
        "--token-file",
        type=Path,
        help="Where the Max device token is kept (default: <out-dir>/max-device-token.json).",
    )
    parser.add_argument("--no-save-token", action="store_true", help="Don't save the device token.")
    parser.add_argument("--yes", action="store_true", help="Skip the confirmation prompt.")
    args = parser.parse_args()
    try:
        date.fromisoformat(args.start_date)
    except ValueError:
        parser.error(f"--start-date must be a real YYYY-MM-DD date, got {args.start_date!r}")
    args.token_file = args.token_file or args.out_dir / "max-device-token.json"
    return args


def write_private(path: Path, text: str) -> None:
    """Write a file only the current user can read (on Windows, permissions are left as is)."""
    path.parent.mkdir(parents=True, exist_ok=True)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        fh.write(text)


def new_output_path(out_dir: Path, prefix: str) -> Path:
    """A timestamped path that no earlier run wrote, so a failed run never replaces a good scrape."""
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    path = out_dir / f"{prefix}-{stamp}.json"
    counter = 1
    while path.exists():
        counter += 1
        path = out_dir / f"{prefix}-{stamp}-{counter}.json"
    return path


async def ask(prompt: str) -> str:
    return (await asyncio.to_thread(input, prompt)).strip()


async def main() -> int:
    args = parse_args()

    token = args.token_file.read_text(encoding="utf-8").strip() if args.token_file.exists() else None
    print("Max dry-run scrape through israeli-finance-scrapers", IFS_VERSION)
    print(f"  start date: {args.start_date}")
    print(f"  output dir: {args.out_dir}")
    if token:
        print(f"  device token: found in {args.token_file}, so Max shouldn't ask for an SMS code")
    else:
        print("  device token: none yet, so Max will text you a code and this registers a new device;")
        print("  your Max phone app may need to be set up again afterwards")
    if not args.yes and (await ask("Continue? [y/N] ")).lower() not in ("y", "yes"):
        return 1

    username = os.environ.get("MAX_USERNAME") or await ask("Max username: ")
    password = os.environ.get("MAX_PASSWORD") or await asyncio.to_thread(getpass.getpass, "Max password: ")
    credentials: dict[str, Any] = {"username": username, "password": password}
    if token:
        credentials["otpLongTermToken"] = token

    async def resolve_otp() -> str:
        return await ask("SMS code from Max (empty to cancel): ")

    scraper = RecordingMaxScraper(
        credentials,
        ScraperOptions(start_date=args.start_date, otp_code_resolver=resolve_otp, timeout=60.0),
    )
    result = await scraper.scrape()
    warnings = call_warnings(scraper.calls)

    if result.long_term_token and not args.no_save_token:
        write_private(args.token_file, result.long_term_token)

    dump = result.to_dict()
    dump.pop("long_term_token", None)  # kept only in the token file
    out_file = new_output_path(args.out_dir, "max-scrape" if result.success else "max-scrape-failed")
    write_private(
        out_file,
        json.dumps(
            {
                "meta": {"library": f"israeli-finance-scrapers=={IFS_VERSION}", "startDate": args.start_date},
                "result": dump,
                "calls": scraper.calls,
                "warnings": warnings,
            },
            ensure_ascii=False,
            indent=2,
        ),
    )

    if not result.success:
        print(f"\nScrape failed: {result.error_type}: {result.error_message}")
        if result.error_type in STOP_ERRORS:
            print("Don't run this again until you've checked you can log in to Max's website or app:")
            print("repeated failed logins can lock the account.")
        print(f"Call log (status codes only): {out_file}")
        return 2

    print(f"\nScraped {len(result.accounts)} card(s):")
    for account in result.accounts:
        dates = sorted(t.date for t in account.txns)
        pending = sum(1 for t in account.txns if t.status == "pending")
        span = f"{dates[0]} to {dates[-1]}" if dates else "no transactions"
        print(
            f"  card {account.account_number}: {len(account.txns)} transactions"
            f" ({pending} pending), {span}; balance {account.balance}, limit {account.credit_limit}"
        )
    if warnings:
        print("\nWARNING: these months may be missing transactions (Max didn't report success):")
        for line in warnings:
            print(f"  {line}")
    print(f"\nSaved to {out_file}")
    print("It holds your Max transactions: keep it private, and delete it when you're done.")
    print("Next: compare it with Badger (see README.md in this folder).")
    return 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
