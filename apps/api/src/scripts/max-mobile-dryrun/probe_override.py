# /// script
# requires-python = ">=3.11"
# dependencies = ["israeli-finance-scrapers==0.9.6"]
# ///
"""Asks Max to register a new device WITHOUT taking over the phone app's registration.

IFS registers with `overrideRegistration: true`, which signs the Max phone app out. This
sends the same request with `false` and prints what Max answers, to learn whether Badger
and the phone app can both stay signed in.

    uv run apps/api/src/scripts/max-mobile-dryrun/probe_override.py

Sign in to the Max phone app first. Prints status codes, Max's message and screen ids only:
no transactions, no credentials, no token.
"""

from __future__ import annotations

import argparse
import asyncio
import getpass
import hashlib
import json
import os
import sys
import uuid
from pathlib import Path
from typing import Any

from israeli_finance_scrapers import MaxScraper, ScraperOptions

# Same login request bodies as IFS 0.9.6 MaxScraper.login(), except overrideRegistration.
C391_VARS = {"lat": 0.0, "lon": 0.0, "mod": "Pixel 3", "osVer": "11", "vnum": "20.90.1.37"}
CREDENTIAL_RCS = {4, 11, 14, 15}
CREDENTIAL_WORDS = ("שגויים", "אינם נכונים", "נחסם", "נעול", "ננעל")


def summary(resp: Any) -> dict[str, Any]:
    """Status fields and Max's message, never the rest of the body."""
    if not isinstance(resp, dict):
        return {"nonObjectBody": True}
    do = resp.get("DO") if isinstance(resp.get("DO"), dict) else {}
    gen = do.get("Gen") if isinstance(do.get("Gen"), dict) else {}
    sub = do.get("DO305") if isinstance(do.get("DO305"), dict) else None  # C666 nests a login reply
    if sub is not None:
        sub_gen = sub.get("Gen") if isinstance(sub.get("Gen"), dict) else {}
        gen = {**sub_gen, **gen}
    return {
        "CR.RS": (resp.get("CR") or {}).get("RS"),
        "Gen.Status": gen.get("Status"),
        "Gen.RC": gen.get("RC"),
        "Gen.UAuth": gen.get("UAuth"),
        "ScreenId": do.get("ScreenId"),
        "Msg": gen.get("Msg") or do.get("ErrorMessage"),
        "DO keys": sorted(do.keys()),
    }


def show(cmd: str, resp: Any) -> dict[str, Any]:
    info = summary(resp)
    print(f"  {cmd}: " + json.dumps(info, ensure_ascii=False))
    return info


def credential_problem(info: dict[str, Any]) -> bool:
    msg = str(info.get("Msg") or "")
    return info.get("Gen.RC") in CREDENTIAL_RCS or any(w in msg for w in CREDENTIAL_WORDS)


def write_private(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        fh.write(text)


async def ask(prompt: str) -> str:
    return (await asyncio.to_thread(input, prompt)).strip()


async def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawTextHelpFormatter)
    parser.add_argument("--out-dir", type=Path, default=Path.home() / "badger-max-dryrun")
    args = parser.parse_args()
    token_file = args.out_dir / "max-device-token-no-override.json"

    print("This logs in to Max once, as a brand-new device, and asks Max to register it")
    print("without replacing your phone. Max may text you a code. Sign in to the Max phone app first.")
    if (await ask("Continue? [y/N] ")).lower() not in ("y", "yes"):
        return 1

    username = os.environ.get("MAX_USERNAME") or await ask("Max username: ")
    password = os.environ.get("MAX_PASSWORD") or await asyncio.to_thread(getpass.getpass, "Max password: ")

    # No otpLongTermToken: a fresh device identity, so the saved dry-run token is never used.
    scraper = MaxScraper({"username": username, "password": password}, ScraperOptions(timeout=60.0))
    await scraper.initialize()
    try:
        print("\nMax's answers:")
        show("C391", await scraper._post_cmd(391, C391_VARS))
        r305 = show(
            "C305",
            await scraper._post_cmd(
                305,
                {
                    "uName": username.strip(),
                    "pass": password,
                    "uId": 0,
                    "eP": False,
                    "uRecreate": False,
                    "gistInfo": False,
                    "swUser": False,
                    "action": 0,
                },
            ),
        )
        if r305["Gen.UAuth"] is True and r305["Gen.Status"] == 0:
            print("\nResult: Max signed in a brand-new device with no registration at all.")
            return 0
        if credential_problem(r305):
            print("\nStopped: Max rejected the login. Check you can log in to Max before trying again.")
            return 2

        show("C660", await scraper._post_cmd(660, {}))
        r661 = show(
            "C661",
            await scraper._post_cmd(
                661,
                {
                    "hash": "u52s/9PLKC2",
                    "overrideRegistration": False,
                    "password": password,
                    "sourceScreen": 2,
                    "username": username.strip(),
                },
            ),
        )
        if credential_problem(r661):
            print("\nStopped: Max rejected the login. Check you can log in to Max before trying again.")
            return 2
        if r661["ScreenId"] != 3:
            print("\nResult: Max didn't send a code (ScreenId isn't 3). Paste the lines above to Claude.")
            print("Check whether the Max phone app is still signed in, too.")
            return 0

        code = await ask("\nMax sent a code. Enter it to finish registering (empty to stop here): ")
        if not code:
            print("Stopped before registering. Check the Max phone app is still signed in, then paste the lines above.")
            return 0
        # As IFS does before C666: a new key fingerprint for the device.
        scraper._key_fp = str(uuid.uuid4())
        scraper._fpr = hashlib.sha256((scraper._key_fp + scraper._did).encode("utf-8")).hexdigest()
        r666 = await scraper._post_cmd(666, {"bioAllowed": False, "otp": code, "sourceScreen": 2})
        show("C666", r666)
        do305 = ((r666.get("DO") or {}).get("DO305") or {}) if isinstance(r666, dict) else {}
        if (do305.get("Gen") or {}).get("UAuth") is not True:
            print("\nResult: Max didn't accept the registration. Paste the lines above to Claude.")
            return 0

        write_private(
            token_file,
            json.dumps({"dId": scraper._did, "keyFp": scraper._key_fp, "fpr": scraper._fpr}),
        )
        print("\nResult: Max registered this device without the override.")
        print(f"Device token saved to {token_file} (private: treat it like your password).")
        print("Now: 1) check the Max phone app is still signed in;")
        print("2) tomorrow, after using the phone app, check this token still works:")
        print(f"   uv run apps/api/src/scripts/max-mobile-dryrun/scrape_max.py --token-file {token_file}")
        return 0
    finally:
        await scraper.terminate()


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
