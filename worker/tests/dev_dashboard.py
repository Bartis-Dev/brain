"""A local brain with sample data for working on the dashboard (screenshots, Playwright, by hand).

  cd worker && python -I tests/dev_dashboard.py

Starts the same throwaway stack as the tests (both Workers, D1, KV, R2, fake sign-in provider and fake Bitwarden), seeds sample
data, signs in as the owner and prints the base URL and the cookie. Keeps running until Ctrl+C, then removes everything.
Without a web build (npm run build in web/) the Worker serves a placeholder page; with one, it serves the real app.

Output lines (the last two are what a script needs):
  URL     http://127.0.0.1:<port>
  COOKIE  __Host-brain=<token>        valid for 12 hours, the owner's session

curl:        curl -H "Cookie: <COOKIE>" <URL>/dashboard/api/overview
Playwright:  A __Host- cookie must be Secure and have Path=/. Chromium accepts Secure cookies on http://127.0.0.1, so set it on
             the context before the first request (do not log in through the page). Give domain and path; the `url` form of
             add_cookies is rejected for this cookie ("Invalid cookie fields"):
               name, value = COOKIE.split("=", 1)
               context.add_cookies([{"name": name, "value": value, "domain": "127.0.0.1", "path": "/", "secure": True, "httpOnly": True}])
               page.goto(URL + "/dashboard")
With --member the output also has MEMBER_COOKIE, a session of a member who may write to one project and read another.
"""
import os, sys, time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import test_brain as t  # noqa: E402

PROJECTS = [
    # slug, name, status, purpose, stack, remotes, doing, next step
    ("atlas", "Atlas", "active", "Customer portal for managed service providers: tickets, assets and invoices in one place.", "Go, Next.js, Postgres",
     ["git.example.com/acme/atlas"], "Invoice export as PDF and CSV", "Review the PDF layout with the first pilot customer"),
    ("harbor", "Harbor", "active", "Self-hosted file transfer for teams, with expiring links and an audit trail.", "Go, SQLite, htmx",
     ["git.example.com/acme/harbor"], "Expiring links and per-link download limits", "Write the migration for the link table"),
    ("ledger", "Ledger", "active", "Small bookkeeping tool that turns bank exports into tax-ready sheets.", "Python, SQLite",
     ["git.example.com/acme/ledger"], "CSV importer for three banks", "Add the fourth bank format"),
    ("lumen", "Lumen", "active", "Status page for internal services, fed by health checks.", "Go, React",
     ["git.example.com/acme/lumen"], "Incident timeline view", "Decide how long resolved incidents stay visible"),
    ("mosaic", "Mosaic", "paused", "Photo wall for the office screen, rotates albums from a shared folder.", "Rust, WebView",
     [], "Waiting for the new display hardware", "Pick up when the screens arrive"),
    ("orbit", "Orbit", "paused", "Scheduler that moves backups between sites at night.", "Go",
     ["git.example.com/acme/orbit"], "", ""),
    ("pylon", "Pylon", "done", "Command line tool that checks TLS certificates of a host list.", "Go",
     ["git.example.com/acme/pylon"], "Shipped, only bug fixes now", "Nothing planned"),
    ("quill", "Quill", "active", "Markdown notes with sync between devices.", "TypeScript, Cloudflare Workers",
     ["git.example.com/acme/quill"], "Conflict handling when two devices edit one note", "Write down the merge rules before coding them"),
]

TODOS = [
    ("atlas", "Fix the rounding of tax in the invoice total", "open"), ("atlas", "Add the customer logo to the PDF header", "open"),
    ("atlas", "Write the pilot onboarding checklist", "done"), ("atlas", "Rate limit the login endpoint", "done"), ("atlas", "Check the CSV export with umlauts", "open"),
    ("harbor", "Migration for the link table", "open"), ("harbor", "Show the remaining downloads on the link page", "open"), ("harbor", "Decide on the maximum file size", "done"),
    ("harbor", "Try the old upload form with Safari", "dropped"),
    ("ledger", "Fourth bank format", "open"), ("ledger", "Explain the category rules in the readme", "open"), ("ledger", "Import test with 10k rows", "done"),
    ("lumen", "Resolved incidents: how long to keep them", "open"), ("lumen", "Dark mode for the public page", "open"), ("lumen", "Alert mail template", "done"),
    ("quill", "Merge rules for concurrent edits", "open"), ("quill", "Offline queue for the mobile client", "open"), ("quill", "Name the sync endpoint", "done"),
    (None, "Renew the domain registration in March", "open"), (None, "Clean up old API keys", "open"),
]

ROADMAPS = {
    "atlas": [("Phase 1: Foundation", "Tickets and assets in one data model", "done"), ("Phase 1: Foundation", "Single sign-on for staff", "done"),
              ("Phase 2: Pilot", "Invoice export", "doing"), ("Phase 2: Pilot", "Customer login with passkeys", "doing"), ("Phase 2: Pilot", "Pilot with three customers", "open"),
              ("Phase 3: Launch", "Public pricing page", "open"), ("Phase 3: Launch", "Self-service sign-up", "open")],
    "harbor": [("Phase 1: Core", "Upload, download, expiry", "done"), ("Phase 2: Control", "Download limits and audit trail", "doing"), ("Phase 2: Control", "Team spaces", "open"),
               ("Phase 3: Scale", "Object storage backend", "open"), ("Phase 3: Scale", "Virus scan hook", "dropped")],
}

NOTES = [
    ("atlas", "architecture", "Architecture overview", "ui, api, worker", "One API, two front ends.\n\n- Staff UI and customer portal share the API.\n- Background jobs run in a separate worker.\n- Every table has history triggers."),
    ("atlas", "pdf-layout", "PDF layout decisions", "invoices", "A4, 20 mm margins, logo top left, totals right aligned.\nFonts are embedded, no web fonts at render time."),
    ("atlas", "gotcha-rounding", "Gotcha: rounding", "bug", "Round per line, then sum. Summing first and rounding once gives cent differences that customers notice."),
    ("harbor", "link-model", "Link model", "design", "A link has a file, an expiry, a download limit and a creator. Expired links answer 404, not 410, so nobody can tell they existed."),
    ("harbor", "deploy", "Deploy", "ops", "Docker image from CI, tag is the git sha. Rolling update, one replica at a time."),
    ("ledger", "bank-formats", "Bank formats", "import", "Format A uses semicolons and comma decimals. Format B is UTF-16. Format C puts the IBAN in the header."),
    ("lumen", "check-types", "Health check types", "design", "http, tcp and heartbeat. A heartbeat check fails when the ping is late, not when it is wrong."),
    ("quill", "merge-rules", "Merge rules (draft)", "sync", "Last writer wins per paragraph. Deleted paragraphs stay as tombstones for 30 days."),
    (None, "domains", "Domains and renewals", "admin", "All domains are registered at one provider. Renewals in March and September."),
    (None, "working-agreements", "Working agreements", "team", "Small commits on main. Tests before merging. Write down decisions in the project notes."),
]

FILES = [("atlas", "invoice-sample.pdf", "application/pdf", "Sample invoice from the layout review"), ("harbor", "load-test-results.csv", "text/csv", "Results of the first load test"),
         (None, "logo-draft.svg", "image/svg+xml", "Logo draft, not final")]


def seed():
    for slug, name, status, purpose, stack, remotes, doing, nxt in PROJECTS:
        t.ok("project_save", slug=slug, name=name, purpose=purpose, stack=stack, remotes=remotes)
        if status != "active":
            t.ok("project_save", slug=slug, status=status, expected_version=1)
        if doing:
            t.ok("work_state_set", project=slug, doing="Starting point", next_step="Look at the open todos")
            v = t.ok("work_state_set", project=slug, doing=doing, next_step=nxt, expected_version=1)["version"]
            assert v == 2
    for project, text, status in TODOS:
        todo = t.ok("todo_add", **({"project": project} if project else {}), text=text)
        if status != "open":
            t.ok("todo_set", **({"project": project} if project else {}), id=todo["id"], status=status)
    for slug, items in ROADMAPS.items():
        for phase, outcome, status in items:
            r = t.ok("roadmap_save", project=slug, phase=phase, outcome=outcome)
            if status != "open":
                t.ok("roadmap_save", project=slug, id=r["id"], status=status, expected_version=r["version"])
    for project, key, title, tags, body in NOTES:
        t.ok("note_save", **({"project": project} if project else {}), key=key, title=title, tags=tags, body=body)
    for project, name, kind, note in FILES:
        f = t.ok("file_upload_link", **({"project": project} if project else {}), name=name, type=kind, note=note)
        assert t.full("PUT", f["upload"], None, b"sample content of " + name.encode())[0] == 201


def cookie_of(browser):
    return "__Host-brain=" + browser.jar["__Host-brain"]


def main():
    procs = t.setup_local()
    try:
        seed()
        out = {"URL": t.BASE, "COOKIE": cookie_of(t.web(t.OWNER))}
        if "--member" in sys.argv:
            t.member("mia", atlas="write", harbor="read")
            out["MEMBER_COOKIE"] = cookie_of(t.web("mia@example.com"))
        for k, v in out.items():
            print(f"{k:7} {v}", flush=True)
        print("running, Ctrl+C stops it", flush=True)
        while True:
            time.sleep(1)
    except KeyboardInterrupt:
        pass
    finally:
        t.teardown(procs)


if __name__ == "__main__":
    main()
