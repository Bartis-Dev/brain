"""The owner sets who owns the brain and who may reach its sign-in page (Cloudflare Access).

  BRAIN_OWNER_EMAILS="first@example.com second@example.com" python owner-mails.py [--invite other@example.com ...]

Needs CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID. Run it yourself; it is the one step Claude does not do.
Addresses after --invite only become able to sign in at Access; brain still decides whether they are invited.
"""
import json
import os
import re
import subprocess
import sys
import urllib.error
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
APP = os.environ.get("BRAIN_ACCESS_APP", "brain login")
split = lambda s: [m.lower() for m in re.split(r"[\s,;]+", s.strip()) if m]


def api(method, path, body=None):
    req = urllib.request.Request(f"https://api.cloudflare.com/client/v4/accounts/{os.environ['CLOUDFLARE_ACCOUNT_ID']}/{path}",
                                 json.dumps(body).encode() if body else None,
                                 {"Authorization": "Bearer " + os.environ["CLOUDFLARE_API_TOKEN"], "Content-Type": "application/json"}, method=method)
    try:
        return json.load(urllib.request.urlopen(req, timeout=30))["result"]
    except urllib.error.HTTPError as e:
        sys.exit(f"Cloudflare answered {e.code} to {method} {path}: {e.read().decode()[:300]}")


def main():
    mails = split(os.environ.get("BRAIN_OWNER_EMAILS", ""))
    invited = split(" ".join(sys.argv[sys.argv.index("--invite") + 1:])) if "--invite" in sys.argv else []
    if not mails or not all(re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", m) for m in mails + invited):
        sys.exit(__doc__)
    app = [a for a in api("GET", "access/apps") if a["name"] == APP]
    if len(app) != 1:
        sys.exit(f"There is no single Access application named '{APP}'.")
    path = f"access/apps/{app[0]['id']}/policies"
    old = [p for p in api("GET", path) if p["name"] == "brain people"]
    # People added earlier stay; this script only adds.
    keep = [i["email"]["email"] for i in old[0]["include"] if "email" in i] if old else []
    want = list(dict.fromkeys(keep + mails + invited))
    policy = {"name": "brain people", "decision": "allow", "precedence": 1, "include": [{"email": {"email": m}} for m in want]}
    api("PUT", f"{path}/{old[0]['id']}", policy) if old else api("POST", path, policy)
    w = subprocess.run(["node", os.path.join(ROOT, "worker", "node_modules", "wrangler", "bin", "wrangler.js"), "secret", "put", "OWNER_EMAILS",
                        "--config", os.path.join(ROOT, "worker", "wrangler.jsonc")], input=" ".join(mails), capture_output=True, encoding="utf-8")
    if w.returncode:
        sys.exit("wrangler failed: " + (w.stdout + w.stderr)[-300:])
    print(f"OK: {len(mails)} owner addresses set, {len(want)} addresses may sign in.")


if __name__ == "__main__":
    main()
