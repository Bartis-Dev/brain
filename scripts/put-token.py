"""The owner enters the token of the restricted Bitwarden machine account; it goes straight into the brain-secrets Worker.

  python put-token.py                 needs CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID, or a wrangler login

The token stays invisible, is written to no file, and is refused if it can see anything but the one project `shared`.
"""
import getpass
import glob
import json
import os
import shutil
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PROJECT = os.environ.get("BRAIN_SHARED_PROJECT", "shared")
SERVER = os.environ.get("BWS_SERVER_URL", "https://vault.bitwarden.eu")


def find_bws():
    exe = shutil.which("bws")
    hits = [exe] if exe else glob.glob(os.path.expandvars(r"%LOCALAPPDATA%\Microsoft\WinGet\Packages\Bitwarden.BWS_*\bws.exe"))
    return hits[0] if hits else sys.exit("The Bitwarden CLI bws is not installed.")


def main():
    t = getpass.getpass("Token of the machine account 'brain' (stays invisible), then Enter: ").strip()
    if not t.startswith("0.") or ":" not in t:
        sys.exit("STOP: that does not look like a Bitwarden access token. Nothing was uploaded.")
    r = subprocess.run([find_bws(), "--server-url", SERVER, "--output", "json", "project", "list"], capture_output=True, encoding="utf-8",
                       env={**os.environ, "BWS_ACCESS_TOKEN": t})
    if r.returncode:
        sys.exit("STOP, nothing was uploaded. bws says: " + r.stderr.replace(t, "<token>").strip()[-300:])
    names = [p["name"] for p in json.loads(r.stdout)]
    if names != [PROJECT]:
        sys.exit(f"STOP, nothing was uploaded: this account sees {names}, allowed is only ['{PROJECT}'].")
    w = subprocess.run(["node", os.path.join(ROOT, "worker", "node_modules", "wrangler", "bin", "wrangler.js"), "secret", "put", "BWS_TOKEN",
                        "--config", os.path.join(ROOT, "secrets", "wrangler.jsonc")], input=t, capture_output=True, encoding="utf-8")
    if w.returncode:
        sys.exit("STOP, wrangler failed: " + (w.stdout + w.stderr).replace(t, "<token>")[-300:])
    print(f"OK: the account sees only '{PROJECT}', and the token now lies in the Worker brain-secrets.")


if __name__ == "__main__":
    main()
