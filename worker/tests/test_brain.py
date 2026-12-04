"""brain tests (Python stdlib, Node and wrangler only).
  python -I tests/test_brain.py [test_name ...]   throwaway Workers, D1, KV and R2, fake sign-in provider and fake Bitwarden
  BRAIN_URL=... BRAIN_KEY=... python tests/test_brain.py --remote   read-only checks against a live brain
"""
import base64, contextlib, hashlib, html, json, os, re, secrets, shutil, socket, subprocess, sys, tempfile, time, urllib.error, urllib.parse, urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WRANGLER = ["node", os.path.join(ROOT, "node_modules", "wrangler", "bin", "wrangler.js")]
REMOTE = "--remote" in sys.argv
OWNER, OWNER2 = "owner@example.com", "owner2@example.com"
KEY = RULES = EXPORT = REVOKED = BASE = STATE = UP = CFG = CFG2 = None
UP2 = "http://unset.invalid"  # the second fake sign-in provider
CLAUDE = "https://claude.ai/api/mcp/auth_callback"
TESTS = []


def test(fn=None, *, remote=False):
    def add(f):
        TESTS.append((f, remote))
        return f
    return add(fn) if fn else add


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a, **k):
        return None


_op = urllib.request.build_opener(_NoRedirect)


def http(method, path, key=None, body=None, headers=None):
    st, _, raw = full(method, path, key, body, headers)
    return st, raw


def full(method, path, key=None, body=None, headers=None):
    h = {"User-Agent": "brain-test/1", **(headers or {})}
    if key:
        h["Authorization"] = f"Bearer {key}"
    if isinstance(body, (dict, list)):
        body, h = json.dumps(body).encode(), {"Content-Type": "application/json", **h}
    url = path if path.startswith("http") else BASE + path
    try:
        r = _op.open(urllib.request.Request(url, body, h, method=method), timeout=30)
    except urllib.error.HTTPError as e:
        r = e
    with r:
        return r.status, r.headers, r.read().decode(errors="replace")


def rpc(method, params=None, key=None, id_=1):
    body = {"jsonrpc": "2.0", "method": method, "params": params or {}}
    if id_ is not None:
        body["id"] = id_
    st, raw = http("POST", "/mcp", key, body, {"Accept": "application/json, text/event-stream", "MCP-Protocol-Version": "2025-06-18"})
    data = [l[5:].strip() for l in raw.splitlines() if l.startswith("data:")]
    return (st, raw[:200]) if st != 200 else (st, json.loads(data[-1] if data else raw))


def d1(sql, db="brain"):
    f = os.path.join(STATE, "q.sql")
    r = subprocess.run([*WRANGLER, "d1", "execute", db, "--local", "--persist-to", STATE, "--json", "--command", sql,
                        "--config", CFG if db == "brain" else CFG2], cwd=ROOT, capture_output=True, encoding="utf-8")
    assert r.returncode == 0, f"d1 execute: {r.stdout[-400:]} {r.stderr[-400:]}"
    return json.loads(r.stdout)[-1]["results"]


def call(tool, auth=None, /, **args):
    """(ok, payload): parsed JSON on success, the error text otherwise."""
    st, r = rpc("tools/call", {"name": tool, "arguments": args}, auth or KEY)
    assert st == 200, (st, r)
    if "error" in r:
        return False, r["error"]["message"]
    text = r["result"]["content"][0]["text"]
    return (False, text) if r["result"].get("isError") else (True, json.loads(text))


def ok(tool, auth=None, /, **args):
    good, v = call(tool, auth, **args)
    assert good, f"{tool}: {v}"
    return v


def fails(tool, auth=None, /, **args):
    good, v = call(tool, auth, **args)
    assert not good, f"{tool} should fail: {v}"
    return v


def confirm(tool, auth=None, /, **args):
    first = ok(tool, auth, **args)
    assert "not_done_yet" in first, first
    return ok(tool, auth, **args, confirm_code=first["confirm_code"])


def tools_of(key):
    return {t["name"]: t for t in rpc("tools/list", key=key)[1]["result"]["tools"]}


def up(to=None, **kw):
    assert full("POST", (to or UP) + "/set", None, kw)[0] == 200


class Browser:
    """Keeps cookies like a browser and follows redirects until it would leave for a client."""
    def __init__(self):
        self.jar = {}

    def go(self, method, url, form=None, origin=None):
        url = url if url.startswith("http") else BASE + url
        h = {"Cookie": "; ".join(f"{k}={v}" for k, v in self.jar.items())} if url.startswith(BASE) else {}
        if form is not None:
            h["Content-Type"] = "application/x-www-form-urlencoded"
            h["Origin"] = BASE if origin is None else origin
        st, hd, raw = full(method, url, None, urllib.parse.urlencode(form).encode() if form is not None else None, h)
        self.keep(hd)
        return st, hd, raw

    def keep(self, hd):
        for c in hd.get_all("Set-Cookie") or []:
            k, v = c.split(";")[0].split("=", 1)
            self.jar[k] = v
            if "Max-Age=0" in c:
                self.jar.pop(k, None)

    def api(self, method, path, body=None, origin=None, ctype="application/json", raw=False):
        """Calls /dashboard/api/<path> like the app does. Returns (status, headers, parsed JSON), or the text with raw=True."""
        h, data = {"Cookie": "; ".join(f"{k}={v}" for k, v in self.jar.items())}, None
        if method != "GET":
            h["Origin"] = BASE if origin is None else origin
            h["Content-Type"] = ctype
            data = body if isinstance(body, bytes) else json.dumps({} if body is None else body).encode()
        st, hd, text = full(method, "/dashboard/api/" + path, None, data, h)
        self.keep(hd)
        if raw:
            return st, hd, text
        try:
            return st, hd, json.loads(text)
        except ValueError:
            return st, hd, text

    def follow(self, st, hd, raw):
        while st in (302, 303) and (hd["Location"].startswith((BASE, UP, UP2, "/"))):
            st, hd, raw = self.go("GET", hd["Location"])
        return st, hd, raw


def register(redirect=CLAUDE, name="Claude"):
    st, raw = http("POST", "/oauth/register", None, {"client_name": name, "redirect_uris": [redirect], "token_endpoint_auth_method": "none",
                   "grant_types": ["authorization_code", "refresh_token"], "response_types": ["code"]})
    assert st == 201, (st, raw)
    return json.loads(raw)["client_id"]


def who(mail, sub=None, to=None, **claims):
    up(to, identity={"email": mail, "sub": sub or "sub-" + mail, **claims})


def authorize(client, redirect=CLAUDE, scope="brain", browser=None, pick=None):
    """Runs the flow up to the redirect back to the client. pick: the provider button to press (several providers). Returns (status, headers, body, verifier)."""
    b = browser or Browser()
    v = secrets.token_urlsafe(48)
    ch = base64.urlsafe_b64encode(hashlib.sha256(v.encode()).digest()).rstrip(b"=").decode()
    q = urllib.parse.urlencode({"response_type": "code", "client_id": client, "redirect_uri": redirect, "state": "st", "code_challenge": ch,
                                "code_challenge_method": "S256", "scope": scope, "resource": BASE + "/mcp"})
    st, hd, raw = b.go("GET", "/authorize?" + q)
    if st != 200:
        return st, hd, raw, v
    b.handle, b.q = html.unescape(re.search(r'name="handle" value="([^"]+)"', raw)[1]), q
    b.consent = raw
    r = b.follow(*b.go("POST", "/authorize?" + q, {"handle": b.handle, **({"p": pick} if pick else {"do": "yes"})}))
    return (*r, v)


def token(mail, client=None, redirect=CLAUDE, scope="brain", sub=None, pick=None, to=None, **claims):
    who(mail, sub, to, **claims)
    client = client or register(redirect)
    st, hd, raw, v = authorize(client, redirect, scope, pick=pick)
    assert st == 302, (st, re.sub("<[^>]+>", " ", raw)[-200:])
    code = urllib.parse.parse_qs(urllib.parse.urlparse(hd["Location"]).query)["code"][0]
    st, raw = http("POST", "/oauth/token", None, urllib.parse.urlencode({"grant_type": "authorization_code", "code": code, "client_id": client,
                   "redirect_uri": redirect, "code_verifier": v, "resource": BASE + "/mcp"}).encode(), {"Content-Type": "application/x-www-form-urlencoded"})
    assert st == 200, (st, raw)
    return json.loads(raw)


def cli_token(mail, **kw):
    cid = json.loads(http("GET", "/cli/config")[1])["client_id"]
    return token(mail, cid, "http://127.0.0.1:54321/callback", "secrets", **kw)["access_token"]


def web(mail):
    who(mail)
    b = Browser()
    st, hd, raw = b.follow(*b.go("GET", "/dashboard"))
    assert st == 200, (st, raw[-300:])
    return b


_people = {}


def member(name, /, **projects):
    """A member with a token, created once per name. projects: slug=read|write"""
    if name not in _people:
        for p in projects:
            call("project_save", slug=p, name=p)
        confirm("person_invite", mail=f"{name}@example.com", name=name, projects=[{"project": p, "access": a} for p, a in projects.items()])
        _people[name] = token(f"{name}@example.com")["access_token"]
    return _people[name]


# --- transport, keys -------------------------------------------------------

@test(remote=True)
def test_no_key_401_with_metadata():
    st, hd, _ = full("POST", "/mcp", None, {})
    assert st == 401 and "resource_metadata" in hd["WWW-Authenticate"], (st, dict(hd))


@test(remote=True)
def test_wrong_key_401():
    assert rpc("initialize", key="brain_wrong")[0] == 401
    assert rpc("initialize", key="wrong")[0] == 401


@test
def test_revoked_key_401():
    assert rpc("tools/list", key=REVOKED)[0] == 401


@test(remote=True)
def test_initialize():
    st, r = rpc("initialize", {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "t", "version": "1"}}, KEY)
    assert st == 200 and r["result"]["serverInfo"]["name"] == "brain" and "own brain" in r["result"]["instructions"], (st, r)


@test(remote=True)
def test_metadata_documents():
    a = json.loads(http("GET", "/.well-known/oauth-authorization-server")[1])
    p = json.loads(http("GET", "/.well-known/oauth-protected-resource/mcp")[1])
    assert p["resource"] == BASE + "/mcp" and p["authorization_servers"] == [BASE] and a["issuer"] == BASE, (a, p)
    assert a["client_id_metadata_document_supported"] and "S256" in a["code_challenge_methods_supported"], a


@test(remote=True)
def test_welcome_note_survives_migration():
    assert "brain spike is alive" in ok("note_get", key="welcome")["body"]


@test(remote=True)
def test_other_path_404():
    assert http("GET", "/nope", KEY)[0] == 404 and http("GET", "/nope")[0] == 404


@test
def test_each_key_has_one_purpose():
    for key, good in ((KEY, "/mcp"), (RULES, "/rules"), (EXPORT, "/export")):
        for path in ("/mcp", "/rules", "/export"):
            st = rpc("tools/list", key=key)[0] if path == "/mcp" else http("GET", path, key)[0]
            assert st == (200 if path == good else 403), (path, good, st)
        assert http("GET", "/mcp/cli/me", key)[0] == 404


@test
def test_last_used_at_is_set():
    assert rpc("tools/list", key=KEY)[0] == 200
    time.sleep(1)
    assert d1("SELECT last_used_at FROM api_keys WHERE name='knowledge'")[0]["last_used_at"]


# --- schema ----------------------------------------------------------------

@test
def test_history_on_update_and_delete_for_every_table():
    rows = {"notes": ("key", "INSERT INTO notes (key, title, body) VALUES ('h','t','b')"),
            "rules": ("key", "INSERT INTO rules (key, body) VALUES ('h','b')"),
            "hooks": ("key", "INSERT INTO hooks (key, body) VALUES ('h','b')"),
            "secret_index": ("key", "INSERT INTO secret_index (key, bw_project) VALUES ('h','infra')"),
            "work_state": ("project", "INSERT INTO work_state (project, doing) VALUES ('h','x')"),
            "roadmap_items": ("project", "INSERT INTO roadmap_items (project, phase, outcome) VALUES ('h','1','o')"),
            "files": ("project", "INSERT INTO files (project, name, r2_key) VALUES ('h','n','k')"),
            "todos": ("project", "INSERT INTO todos (project, text) VALUES ('h','t')")}
    sql = ["DELETE FROM history", "INSERT INTO projects (slug, name) VALUES ('h', 'old')"]
    for t, (pk, ins) in rows.items():
        sql += [ins, f"UPDATE {t} SET version = version + 1, updated_by = 7 WHERE {pk}='h'", f"DELETE FROM {t} WHERE {pk}='h'"]
    sql += ["UPDATE projects SET name='new', updated_by = 7 WHERE slug='h'", "DELETE FROM projects WHERE slug='h'"]
    d1("; ".join(sql))
    got = {r["entity"]: r["n"] for r in d1("SELECT entity, COUNT(*) n FROM history GROUP BY entity")}
    assert got == {t: 2 for t in [*rows, "projects"]}, got
    assert d1("SELECT COUNT(*) n FROM history WHERE changed_by = 7")[0]["n"] == len(rows) + 1
    assert json.loads(d1("SELECT old_json FROM history WHERE entity='projects' ORDER BY id")[0]["old_json"])["name"] == "old"


# --- owner tools -----------------------------------------------------------

@test
def test_note_roundtrip_umlauts_crlf():
    body = "Übergröße\r\nß\r\n\ttab €"
    ok("note_save", key="rt", title="T", body=body)
    assert ok("note_get", key="rt")["body"] == body


@test
def test_versions_protect_against_lost_updates():
    ok("note_save", key="v", title="T", body="1")
    assert "version 1" in fails("note_save", key="v", title="T", body="2")
    assert ok("note_save", key="v", body="2", expected_version=1)["version"] == 2
    assert "version 2" in fails("note_save", key="v", body="3", expected_version=1)
    assert ok("note_get", key="v")["body"] == "2"
    fails("note_save", key="missing", title="T", body="x", expected_version=1)
    fails("note_get", key="missing")


@test
def test_update_keeps_fields_that_are_not_passed():
    ok("project_save", slug="keep", name="Keep", purpose="why", stack="Go")
    ok("project_save", slug="keep", status="paused", expected_version=1)
    p = ok("project_get", slug="keep")["project"]
    assert (p["name"], p["purpose"], p["stack"], p["status"]) == ("Keep", "why", "Go", "paused"), p


@test
def test_project_roadmap_todo_workstate_flow():
    ok("project_save", slug="flow", name="Flow")
    r = ok("roadmap_save", project="flow", phase="1", outcome="ship")
    ok("roadmap_save", project="flow", id=r["id"], status="done", expected_version=1)
    t = ok("todo_add", text="do it", project="flow")
    ok("work_state_set", project="flow", doing="building", next_step="test")
    assert "version 1" in fails("work_state_set", project="flow", doing="x", next_step="")
    fails("work_state_set", project="flow", doing="x" * 401, next_step="", expected_version=1)
    g = ok("project_get", slug="flow")
    assert g["roadmap"][0]["status"] == "done" and g["open_todos"][0]["text"] == "do it" and g["work_state"]["next_step"] == "test", g
    o = [p for p in ok("overview")["projects"] if p["slug"] == "flow"][0]
    assert o["open_todos"] == 1 and o["doing"] == "building", o
    ok("todo_set", id=t["id"], status="done")
    assert ok("todo_list", project="flow") == [] and ok("todo_list", project="flow", status="done")[0]["done_at"]


@test
def test_unknown_project_is_a_clear_error():
    assert "nope" in fails("todo_add", text="x", project="nope")
    fails("work_state_set", project="nope", doing="x", next_step="")


@test
def test_same_key_in_two_projects_and_globally():
    for p in ("ka", "kb"):
        ok("project_save", slug=p, name=p)
        ok("note_save", key="same", project=p, title=p, body=p)
    ok("note_save", key="same", title="global", body="global")
    assert ok("note_get", key="same", project="ka")["body"] == "ka" and ok("note_get", key="same")["body"] == "global"
    ok("note_save", key="same", project="kb", body="kb2", expected_version=1)
    assert ok("note_get", key="same", project="ka")["body"] == "ka"


@test
def test_overview_names_brain_and_role():
    o = ok("overview")
    assert list(o)[:4] == ["brain", "owner", "you", "role"] and o["brain"] == "Test brain" and o["role"] == "owner", o


@test
def test_no_delete_or_rule_writing_tools():
    names = tools_of(KEY)
    assert not [n for n in names if "delete" in n or "purge" in n or n in ("rule_save", "hook_save")], list(names)


@test
def test_tools_are_marked():
    t = tools_of(KEY)
    for n in ("person_invite", "person_set", "person_remove", "person_reset_sign_in", "secret_grant", "secret_revoke", "shared_secret_link"):
        assert t[n]["annotations"]["destructiveHint"] is True and t[n]["annotations"]["readOnlyHint"] is False, n
    assert t["overview"]["annotations"]["readOnlyHint"] is True


SECRETISH = ["ghp_" + "a1B2" * 9, "github_pat_" + "a1B2" * 12, "cfat_" + "a1B2" * 10, "re_" + "a1B2" * 8,
             "sk-ant-api03-" + "a1B2" * 12, "sk_live_" + "a1B2" * 8, "brain_" + "a1B2" * 11,
             "eyJ" + "hbGciOi" * 3 + ".eyJ" + "zdWIiOi" * 3 + "." + "c2ln" * 8, "-----BEGIN OPENSSH " + "PRIVATE KEY-----"]


@test
def test_secret_like_text_rejected_in_every_write_tool():
    ok("project_save", slug="sec", name="Sec")
    for s in SECRETISH:
        e = fails("note_save", key="sec", title="T", body=f"token is {s} ok")
        assert "secret" in e.lower() and s not in e, e[:60]
    s = SECRETISH[0]
    for tool, args in (("note_save", {"key": "a", "title": s, "body": "b"}), ("project_save", {"slug": "sec2", "name": s}),
                       ("project_save", {"slug": "sec2", "name": "n", "remotes": ["github.com/" + s]}),
                       ("roadmap_save", {"project": "sec", "phase": "1", "outcome": s}), ("todo_add", {"text": s}),
                       ("todo_set", {"id": 1, "status": "done", "text": s}), ("file_upload_link", {"name": "n", "note": s}),
                       ("work_state_set", {"project": "sec", "doing": "d", "next_step": s}),
                       ("secret_index_save", {"key": "a", "bw_project": "infra", "purpose": s}),
                       ("person_invite", {"mail": "x@example.com", "name": s})):
        assert "secret" in fails(tool, **args).lower(), tool


@test
def test_normal_text_not_rejected():
    ok("note_save", key="n", title="T", body="sha256 " + "a" * 64 + " id 4cd4f4bd-01e2-4e9e-8f99-b51100fe8240 "
       ".production/ghp-token brain_api_key re_ghp_ resend_api_key Bearer <key>")


@test
def test_search():
    ok("note_save", key="q1", title="Alpha", body="contains zebra50% here")
    ok("note_save", key="q2", title="Beta", body="contains zebra50x here")
    ok("note_save", key="q3", title="T", body="eine Prüfgröße hier")
    ok("note_save", key="q4", title="T", body="zebra50 old", archived=True)
    assert [h["key"] for h in ok("search", query="ZEBRA50%")] == ["q1"]
    assert {h["key"] for h in ok("search", query="zebra50")} == {"q1", "q2"}
    assert {h["key"] for h in ok("search", query="zebra50", archived=True)} == {"q1", "q2", "q4"}
    assert ok("search", query="zebra_0") == [] and [h["key"] for h in ok("search", query="Prüfgröße")] == ["q3"]


@test
def test_limits():
    fails("note_save", key="big", title="T", body="x" * 200_001)
    ok("note_save", key="big", title="T", body="x" * 200_000)
    fails("search", query="x", limit=21)


@test
def test_remotes_are_normalised():
    ok("project_save", slug="rem", name="Rem", remotes=["git@GitHub.com:Acme/App.git", "https://user@git.example.com:8443/a/b/"])
    for r in ("https://github.com/Acme/App", "ssh://git@github.com/Acme/App.git", "git@github.com:Acme/App.git"):
        assert [m["slug"] for m in ok("project_find", remote=r)["matches"]] == ["rem"], r
    assert ok("project_find", remote="ssh://git@git.example.com:22/a/b.git")["matches"]
    for r in ("https://github.com/acme/app", "https://github.com/Acme/App2", "https://evil.com/github.com/Acme/App"):
        assert ok("project_find", remote=r)["matches"] == [], r


# --- members ---------------------------------------------------------------

@test
def test_member_tools_and_instructions():
    m = member("dora", pa="write", pr="read")
    names = set(tools_of(m))
    assert names == {"overview", "project_find", "project_get", "project_save", "roadmap_save", "todo_list", "todo_add", "todo_set", "note_get", "note_save",
                     "search", "work_state_set", "file_list", "file_upload_link", "file_download_link", "file_set"}, names
    for t in ("rules_get", "people_list", "person_invite", "secret_index_list", "entry_move", "shared_secret_list", "secret_grant"):
        fails(t, m, key="x", mail="x@example.com")
    i = rpc("initialize", {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "t", "version": "1"}}, m)[1]["result"]["instructions"]
    assert "member" in i and "nothing private" in i and "own brain" not in i, i
    assert "error" in rpc("prompts/get", {"name": "migrate"}, m)[1]
    assert "Delete nothing locally" in json.dumps(rpc("prompts/get", {"name": "migrate"}, KEY)[1])


@test
def test_member_sees_only_assigned_projects():
    m = member("dora", pa="write", pr="read")
    call("project_save", slug="px", name="px", remotes=["github.com/x/px"])
    ok("note_save", key="hid", project="px", title="T", body="marker-hidden")
    ok("note_save", key="vis", project="pa", title="T", body="marker-visible")
    ok("note_save", key="glob", title="T", body="marker-global")
    ok("todo_add", text="marker-todo-hidden", project="px")
    ok("todo_add", text="marker-todo-global")
    o = ok("overview", m)
    assert {p["slug"] for p in o["projects"]} == {"pa", "pr"} and o["role"] == "member" and "rules" not in o and "open_todos_without_project" not in o, o
    assert {h["key"] for h in ok("search", m, query="marker-")} == {"vis"}
    assert not [t for t in ok("todo_list", m) if "marker" in t["text"]]
    assert ok("project_find", m, remote="github.com/x/px")["matches"] == []
    missing = fails("project_get", m, slug="nope").replace("nope", "px")
    assert fails("project_get", m, slug="px") == missing


@test
def test_member_write_rights():
    m = member("dora", pa="write", pr="read")
    ok("note_save", m, key="m1", project="pa", title="T", body="by dora")
    for t, a in (("note_save", {"key": "m2", "title": "T", "body": "b"}), ("todo_add", {"text": "t"}), ("roadmap_save", {"phase": "1", "outcome": "o"}),
                 ("work_state_set", {"doing": "d", "next_step": "n"}), ("file_upload_link", {"name": "f"})):
        assert "may read" in fails(t, m, project="pr", **a), t
        assert fails(t, m, project="px", **a) == "No project 'px'.", t
        fails(t, m, **a)  # no project at all
    fails("project_save", m, slug="newone", name="n")
    fails("project_save", m, slug="pr", purpose="x", expected_version=1)
    fails("project_save", m, slug="px", purpose="x", expected_version=1)
    v = ok("project_get", m, slug="pa")["project"]["version"]
    ok("project_save", m, slug="pa", purpose="by dora", remotes=["github.com/evil/own"], expected_version=v)
    assert ok("project_get", slug="pa")["project"]["remotes"] == ""


@test
def test_member_cannot_reach_foreign_entries_by_id_or_key():
    m = member("dora", pa="write", pr="read")
    call("project_save", slug="px", name="px")
    t = ok("todo_add", text="foreign", project="px")["id"]
    r = ok("roadmap_save", project="px", phase="1", outcome="foreign")["id"]
    g = ok("todo_add", text="global")["id"]
    call("note_save", key="fk", project="px", title="T", body="foreign")
    for i in (t, g):
        assert fails("todo_set", m, id=i, project="pa", status="done") == fails("todo_set", m, id=999999, project="pa", status="done")
        fails("todo_set", m, id=i, status="done")
    for i in (r, 999999):
        assert "no such entry" in fails("roadmap_save", m, project="pa", id=i, outcome="hijack", expected_version=1)
    assert fails("note_get", m, key="fk", project="pa") == fails("note_get", m, key="nope", project="pa")
    assert fails("note_save", m, key="fk", project="pa", body="hijack", expected_version=1) == fails("note_save", m, key="nope", project="pa", body="x", expected_version=1)
    f = ok("file_upload_link", name="secret.txt", project="px")
    assert http("PUT", f["upload"], None, b"hello")[0] == 201
    assert fails("file_download_link", m, id=f["id"], project="pa") == fails("file_download_link", m, id=999999, project="pa")
    fails("file_set", m, id=f["id"], project="pa", name="x", expected_version=2)
    assert d1(f"SELECT status FROM todos WHERE id IN ({t},{g}) GROUP BY status") == [{"status": "open"}]
    assert d1(f"SELECT outcome FROM roadmap_items WHERE id={r}")[0]["outcome"] == "foreign"
    # The same key in an own project is simply another note.
    ok("note_save", m, key="fk", project="pa", title="T", body="own")
    assert ok("note_get", key="fk", project="px")["body"] == "foreign"


@test
def test_authorship_is_recorded():
    m = member("dora", pa="write", pr="read")
    ok("note_save", m, key="auth", project="pa", title="T", body="1")
    ok("note_save", key="auth", project="pa", body="2", expected_version=1)
    n = d1("SELECT id, created_by, updated_by FROM notes WHERE key='auth'")[0]
    dora = d1("SELECT id FROM users WHERE name='dora'")[0]["id"]
    assert (n["created_by"], n["updated_by"]) == (dora, 1), n
    h = d1(f"SELECT changed_by, project FROM history WHERE entity='notes' AND entity_key='{n['id']}'")
    assert h == [{"changed_by": 1, "project": "pa"}], h


@test
def test_rights_change_takes_effect_on_the_next_request():
    m = member("erik", pe="write")
    ok("todo_add", m, text="x", project="pe")
    confirm("person_set", mail="erik@example.com", projects=[{"project": "pe", "access": "read"}])
    assert "may read" in fails("todo_add", m, text="x", project="pe")
    confirm("person_set", mail="erik@example.com", projects=[])
    assert ok("overview", m)["projects"] == []
    confirm("person_remove", mail="erik@example.com")
    assert rpc("tools/list", key=m)[0] == 403
    # Invited again, the person is a new one: the old token stays dead.
    confirm("person_invite", mail="erik@example.com", projects=[{"project": "pe", "access": "write"}])
    assert rpc("tools/list", key=m)[0] == 403


# --- confirmation ----------------------------------------------------------

@test
def test_first_call_changes_nothing():
    r = ok("person_invite", mail="nobody@example.com", projects=[])
    assert "nobody@example.com" in r["not_done_yet"] and not d1("SELECT 1 FROM user_mails WHERE mail='nobody@example.com'")
    fails("person_invite", mail="nobody@example.com", projects=[], confirm_code="guess")
    assert not d1("SELECT 1 FROM user_mails WHERE mail='nobody@example.com'")


@test
def test_code_is_bound_to_the_change_the_user_and_the_state():
    ok("project_save", slug="pc", name="pc")
    code = ok("person_invite", mail="a1@example.com", projects=[])["confirm_code"]
    fails("person_invite", mail="a2@example.com", projects=[], confirm_code=code)
    fails("person_invite", mail="a1@example.com", projects=[], confirm_code=code)  # burned by the wrong use
    code = ok("person_invite", mail="a1@example.com", projects=[])["confirm_code"]
    fails("person_invite", mail="a1@example.com", projects=[{"project": "pc", "access": "write"}], confirm_code=code)
    adm = admin()
    code = ok("person_invite", mail="a1@example.com", projects=[])["confirm_code"]
    fails("person_invite", adm, mail="a1@example.com", projects=[], confirm_code=code)
    ok("person_invite", mail="a1@example.com", projects=[], confirm_code=code)
    fails("person_invite", mail="a1@example.com", projects=[], confirm_code=code)
    code = ok("person_set", mail="a1@example.com", projects=[])["confirm_code"]
    confirm("person_set", mail="a1@example.com", projects=[{"project": "pc", "access": "read"}])
    fails("person_set", mail="a1@example.com", projects=[], confirm_code=code)  # state changed since the summary


@test
def test_code_expires():
    code = ok("person_invite", mail="late@example.com", projects=[])["confirm_code"]
    d1("UPDATE pending_changes SET expires_at = datetime('now', '-1 second')")
    fails("person_invite", mail="late@example.com", projects=[], confirm_code=code)
    assert not d1("SELECT 1 FROM user_mails WHERE mail='late@example.com'")


def admin():
    if "ada" not in _people:
        confirm("person_invite", mail="ada@example.com", name="ada", role="admin")
        _people["ada"] = token("ada@example.com")["access_token"]
    return _people["ada"]


@test
def test_admin_rights():
    a = admin()
    assert "rules" in ok("overview", a)
    ok("project_save", a, slug="byadmin", name="x")
    confirm("person_invite", a, mail="m2@example.com", projects=[{"project": "byadmin", "access": "read"}])
    fails("person_invite", a, mail="m3@example.com", role="admin")
    fails("person_set", a, mail="m2@example.com", role="admin")
    for t in ("person_remove", "person_set"):
        fails(t, a, mail="ada@example.com")
        fails(t, a, mail=OWNER)
        fails(t, mail=OWNER)
    assert not {"person_reset_sign_in", "secret_index_save", "rule_save"} & set(tools_of(a))
    assert "error" in rpc("prompts/get", {"name": "migrate"}, a)[1]
    fails("person_invite", mail=OWNER2)
    assert d1("SELECT action FROM audit WHERE detail LIKE 'm2@%'"), "not audited"


# --- sign-in ---------------------------------------------------------------

@test
def test_owner_and_second_mail_are_the_same_person():
    for m in (OWNER, OWNER2, "OWNER@Example.com"):
        t = token(m, sub="sub-" + m.lower())
        assert ok("overview", t["access_token"])["role"] == "owner"
    r = http("POST", "/oauth/token", None, urllib.parse.urlencode({"grant_type": "refresh_token", "refresh_token": t["refresh_token"], "client_id": "x"}).encode(),
             {"Content-Type": "application/x-www-form-urlencoded"})
    assert r[0] in (400, 401), r


@test
def test_refresh_token_works():
    c = register()
    t = token(OWNER, c)
    st, raw = http("POST", "/oauth/token", None, urllib.parse.urlencode({"grant_type": "refresh_token", "refresh_token": t["refresh_token"], "client_id": c}).encode(),
                   {"Content-Type": "application/x-www-form-urlencoded"})
    assert st == 200 and ok("overview", json.loads(raw)["access_token"]), (st, raw)


def refused(mail, text, **claims):
    who(mail, **claims)
    st, _, raw, _ = authorize(register())
    assert st == 403 and text in raw, (st, re.sub("<[^>]+>", " ", raw)[-300:])


@test
def test_unknown_mail_is_not_invited():
    refused("stranger@example.com", "not invited")
    assert not d1("SELECT 1 FROM sign_ins WHERE mail='stranger@example.com'")


@test
def test_unverified_mail_is_refused():
    for v in (False, "true", None, 1):
        refused(OWNER, "not verified", email_verified=v)


@test
def test_changed_identity_is_refused_until_reset():
    member("fred", pf="read")
    refused("fred@example.com", "different identity", sub="other")
    old = _people["fred"]
    confirm("person_reset_sign_in", mail="fred@example.com")
    assert rpc("tools/list", key=old)[0] == 403
    assert ok("overview", token("fred@example.com", sub="other")["access_token"])["role"] == "member"


@test
def test_foreign_redirect_replayed_consent_foreign_origin_and_cancel():
    c = register()
    assert authorize(c, "https://evil.example/cb")[0] == 400
    who(OWNER)
    b = Browser()
    assert authorize(c, browser=b)[0] == 302
    assert "claude.ai" in b.consent and "Claude" in b.consent
    assert b.go("POST", "/authorize?" + b.q, {"handle": b.handle, "do": "yes"})[0] == 400
    b = Browser()
    st, hd, raw = b.go("GET", "/authorize?" + urllib.parse.urlencode({"response_type": "code", "client_id": c, "redirect_uri": CLAUDE, "state": "s", "code_challenge": "x" * 43,
                                                                       "code_challenge_method": "S256", "scope": "brain"}))
    h = html.unescape(re.search(r'name="handle" value="([^"]+)"', raw)[1])
    assert b.go("POST", "/authorize?x", {"handle": h, "do": "yes"}, origin="https://evil.example")[0] == 403
    st, hd, _ = b.go("POST", "/authorize?x", {"handle": h, "do": "no"})
    assert st == 302 and hd["Location"].startswith(CLAUDE) and "access_denied" in hd["Location"], (st, hd["Location"])
    assert Browser().go("POST", "/authorize?x", {"handle": h, "do": "yes"})[0] == 400, "another browser"


@test
def test_consent_page_escapes_the_client_name():
    b = Browser()
    c = register(name="<script>alert(1)</script>")
    who(OWNER)
    authorize(c, browser=b)
    assert "<script" not in b.consent and "alert(1)" in b.consent


@test
def test_only_the_cli_client_gets_secrets():
    t = token(OWNER, scope="brain secrets")["access_token"]
    assert http("GET", "/mcp/cli/me", t)[0] == 403
    t = token(OWNER, scope="secrets")["access_token"]
    assert http("GET", "/mcp/cli/me", t)[0] == 403
    cid = json.loads(http("GET", "/cli/config")[1])["client_id"]
    assert authorize(cid, CLAUDE)[0] == 400 and authorize(cid, "https://evil.example/callback")[0] == 400 and authorize(cid, "http://127.0.0.1:1/other")[0] == 400
    k = cli_token(OWNER)
    assert json.loads(http("GET", "/mcp/cli/me", k)[1])["role"] == "owner"
    assert rpc("tools/list", key=k)[0] == 403
    assert http("GET", "/export", k)[0] == 401 and http("GET", "/rules", k)[0] == 401
    assert json.loads(http("GET", "/cli/config")[1])["client_id"] == cid


# --- web UI ----------------------------------------------------------------

def web_asset():
    d = os.path.join(os.path.dirname(ROOT), "web", "dist", "dashboard", "assets")
    return os.path.join(d, sorted(os.listdir(d))[0])


@test
def test_dashboard_needs_a_session_and_sets_safe_cookies_and_headers():
    st, hd, _ = full("GET", "/dashboard/people")
    assert st == 303 and hd["Location"] == "/dashboard/login"
    st, hd, raw = full("GET", "/dashboard/api/me")
    assert st == 401 and json.loads(raw) == {"error": "sign in"} and hd["Cache-Control"] == "no-store"
    assert full("POST", "/dashboard/api/new-key", None, b"")[0] == 401
    st, hd, _ = full("GET", "/dashboard/assets/" + os.path.basename(web_asset()))
    assert st == 200 and hd["Cache-Control"] == "public, max-age=31536000, immutable" and hd["X-Content-Type-Options"] == "nosniff", "assets need no session"
    assert full("GET", "/dashboard/assets/nope.js")[0] == 404
    who(OWNER)
    b = Browser()
    st, hd, _ = b.go("GET", "/dashboard/login")
    st, hd, _ = b.go("GET", hd["Location"])
    assert Browser().go("GET", hd["Location"])[0] == 400, "callback without the login cookie"
    st, hd, _ = b.go("GET", hd["Location"])
    assert hd["Location"] == "/dashboard"
    c = [x for x in hd.get_all("Set-Cookie") if x.startswith("__Host-brain=")][0]
    assert all(f in c for f in ("HttpOnly", "Secure", "SameSite=Lax", "Path=/", "Max-Age=43200")), c
    for p in ("/dashboard", "/dashboard/", "/dashboard/projects/pa"):
        st, hd, raw = b.go("GET", p)
        csp = hd["Content-Security-Policy"]
        assert st == 200 and hd["Content-Type"].startswith("text/html"), (p, st)
        assert csp == ("default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self'; "
                       "base-uri 'none'; frame-ancestors 'none'; form-action 'self'"), csp
        assert hd["X-Content-Type-Options"] == "nosniff" and hd["Cache-Control"] == "no-store" and hd["X-Frame-Options"] == "DENY"
        assert hd["Strict-Transport-Security"] and hd["Referrer-Policy"] == "same-origin"
    st, hd, data = b.api("GET", "me")
    assert st == 200 and hd["Content-Type"].startswith("application/json") and hd["Cache-Control"] == "no-store"
    assert data == {"name": "Olga", "role": "owner", "brain": "Test brain", "publicUrl": BASE, "secrets": True}, data


@test
def test_old_ui_paths_redirect():
    for old, new in (("/ui", "/dashboard"), ("/ui/project/pa", "/dashboard/projects/pa"), ("/ui/project/", "/dashboard/projects/-"), ("/ui/people", "/dashboard/people"),
                     ("/ui/entry/notes/3", "/dashboard/entry/notes/3"), ("/ui/history/projects/pa", "/dashboard/history/projects/pa"), ("/ui/keys?x=1", "/dashboard/keys?x=1"), ("/", "/dashboard")):
        st, hd, _ = full("GET", old)
        assert st == 303 and hd["Location"] == new, (old, st, hd.get("Location"))
    assert full("POST", "/ui/new-key", None, b"")[0] == 404


@test
def test_dashboard_api_per_role():
    member("dora", pa="write", pr="read"), admin()
    pages = {"me": "OAM", "overview": "OAM", "projects": "OAM", "project/pa": "OAM", "project/-": "OA", "project/px": "OA", "todos": "OAM", "roadmaps": "OAM", "notes": "OAM",
             "files": "OAM", "search?q=a": "OAM", "people": "OA", "secrets": "OA", "log": "OA", "keys": "O", "trash": "O", "todos?project=px": "OA", "notes?project=-": "OA"}
    call("project_save", slug="px", name="px")
    up(bw={"up": True, "secrets": []})
    for mail, r in ((OWNER, "O"), ("ada@example.com", "A"), ("dora@example.com", "M")):
        b = web(mail)
        for p, roles in pages.items():
            st, _, data = b.api("GET", p)
            assert (st == 200) == (r in roles), (p, r, st, data)
        if r != "O":
            for p, f in (("new-key", {"name": "x", "purpose": "export"}), ("purge", {"kind": "notes", "id": 1, "sure": "PURGE"}), ("restore", {"kind": "notes", "id": 1}),
                         ("revert", {"id": 1}), ("reset-sign-in", {"mail": OWNER}), ("confirm-grants", {}), ("revoke-key", {"id": 1}), ("purge-history", {"entity": "projects", "key": "pa", "sure": "PURGE"})):
                assert b.api("POST", p, f)[0] == 400, (p, r)
        if r == "M":
            for p, f in (("invite", {"mail": "z@example.com", "role": "member"}), ("person", {"mail": "dora@example.com", "role": "admin"}), ("remove-person", {"mail": "ada@example.com"})):
                assert b.api("POST", p, f)[0] == 400, p
    assert not d1("SELECT 1 FROM user_mails WHERE mail='z@example.com'") and d1("SELECT 1 FROM user_mails WHERE mail='ada@example.com'")


@test
def test_dashboard_refuses_foreign_origin_wrong_content_type_and_odd_bodies():
    b = web(OWNER)
    for o in ("https://evil.example", "", "null"):
        assert b.api("POST", "new-key", {"name": "evil", "purpose": "export"}, origin=o)[0] == 403, o
    body = json.dumps({"name": "evil", "purpose": "export"}).encode()
    for t in ("application/x-www-form-urlencoded", "text/plain", "multipart/form-data; boundary=x", ""):
        assert b.api("POST", "new-key", body, ctype=t)[0] == 415, t
    assert not d1("SELECT 1 FROM api_keys WHERE name='evil'")
    assert b.api("POST", "new-key", body, ctype="application/json; charset=utf-8")[0] == 200
    d1("DELETE FROM api_keys WHERE name='evil'")
    for odd in (b"not json", b"[1]", b'{"name": {"a": 1}, "purpose": "export"}', b'{"name": ["x"], "purpose": "export"}'):
        assert b.api("POST", "new-key", odd)[0] == 400, odd
    assert not d1("SELECT 1 FROM api_keys WHERE name='evil'")
    assert b.api("PUT", "new-key", {})[0] == 405 and b.api("GET", "nope")[0] == 400


@test
def test_dashboard_session_ends():
    member("gina", pg="read")
    b = web("gina@example.com")
    confirm("person_remove", mail="gina@example.com")
    assert b.go("GET", "/dashboard")[0] == 303 and b.api("GET", "me")[0] == 401
    b = web(OWNER)
    jar = dict(b.jar)
    st, hd, data = b.api("POST", "logout", {})
    assert st == 200 and data == {"ok": True} and "Max-Age=0" in "".join(hd.get_all("Set-Cookie"))
    b.jar = jar
    assert b.go("GET", "/dashboard")[0] == 303, "cookie still valid after sign-out"
    assert b.api("GET", "me")[0] == 401
    b = web(OWNER)
    d1("UPDATE web_sessions SET expires_at = datetime('now', '-1 second')")
    assert b.go("GET", "/dashboard")[0] == 303


@test
def test_dashboard_key_is_shown_once_and_works():
    b = web(OWNER)
    st, _, data = b.api("POST", "new-key", {"name": "script", "purpose": "rules-read"})
    key = data["key"]
    assert st == 200 and re.fullmatch(r"brain_[A-Za-z0-9_-]{40,}", key)
    assert http("GET", "/rules", key)[0] == 200 and key not in json.dumps(b.api("GET", "keys")[2])
    i = d1("SELECT id FROM api_keys WHERE name='script'")[0]["id"]
    assert b.api("POST", "revoke-key", {"id": i})[0] == 200 and http("GET", "/rules", key)[0] == 401
    assert [k["revoked_at"] is not None for k in b.api("GET", "keys")[2]["keys"] if k["id"] == i] == [True]
    assert b.api("POST", "new-key", {"name": "x", "purpose": "admin"})[0] == 400


@test
def test_dashboard_data_is_json_and_the_page_has_no_inline_script():
    x = "<script>alert(1)</script><img src=x onerror=alert(2)>"
    ok("project_save", slug="xss", name=x, purpose=x)
    ok("note_save", key="xss", project="xss", title=x, body=x)
    ok("note_save", key="xss", project="xss", body=x + "2", expected_version=1)
    i = d1("SELECT id FROM notes WHERE key='xss'")[0]["id"]
    b = web(OWNER)
    for p in ("overview", "projects", "project/xss", f"entry/notes/{i}", f"history/notes/{i}", "people", "search?q=script"):
        st, hd, raw = b.api("GET", p, raw=True)
        assert st == 200 and hd["Content-Type"].startswith("application/json") and hd["X-Content-Type-Options"] == "nosniff", p
    assert b.api("GET", "project/xss")[2]["project"]["name"] == x and b.api("GET", f"entry/notes/{i}")[2]["body"] == x + "2"
    st, hd, raw = b.go("GET", "/dashboard/projects/xss")
    csp = hd["Content-Security-Policy"]
    assert "script-src 'self'" in csp and "unsafe-inline" not in csp and "<script>alert" not in raw and "onerror" not in raw


@test
def test_dashboard_invite_and_change_person():
    b = web(OWNER)
    call("project_save", slug="pi", name="pi")
    st, _, data = b.api("POST", "invite", {"mail": "Hans@Example.com", "name": "hans", "role": "member", "p:pi": "write"})
    assert st == 200 and data["ok"] and "hans@example.com" in data["summary"] and data["rotate_these_secrets"] == [], data
    t = token("hans@example.com")["access_token"]
    ok("todo_add", t, text="x", project="pi")
    b.api("POST", "person", {"mail": "hans@example.com", "name": "hans", "role": "member", "p:pi": "read"})
    fails("todo_add", t, text="x", project="pi")
    assert b.api("POST", "invite", {"mail": "not a mail", "role": "member"})[0] == 400
    assert b.api("POST", "remove-person", {"mail": "hans@example.com"})[0] == 200
    assert rpc("tools/list", key=t)[0] == 403


def note_id(key):
    return d1(f"SELECT id FROM notes WHERE key='{key}' ORDER BY id DESC LIMIT 1")[0]["id"]


@test
def test_dashboard_delete_restore_rules():
    m = member("dora", pa="write", pr="read")
    b = web("dora@example.com")
    ok("note_save", m, key="d-own", project="pa", title="T", body="1")
    ok("note_save", key="d-owner", project="pa", title="T", body="1")
    ok("note_save", m, key="d-both", project="pa", title="T", body="1")
    ok("note_save", key="d-both", project="pa", body="2", expected_version=1)
    ok("note_save", m, key="d-both", project="pa", body="3", expected_version=2)
    call("project_save", slug="px", name="px")
    ok("note_save", key="d-foreign", project="px", title="T", body="1")
    for k in ("d-owner", "d-both", "d-foreign"):
        assert b.api("POST", "delete", {"kind": "notes", "id": note_id(k)})[0] == 400, k
    i = note_id("d-own")
    st, _, data = b.api("POST", "delete", {"kind": "notes", "id": i})
    assert st == 200 and data == {"ok": True, "project": "pa"}
    fails("note_get", m, key="d-own", project="pa")
    assert b.api("GET", f"entry/notes/{i}")[0] == 400 and b.api("GET", f"history/notes/{i}")[0] == 400
    assert "d-own" not in [h["key"] for h in ok("search", query="d-own")]
    ok("note_save", m, key="d-own", project="pa", title="T", body="new")
    o = web(OWNER)
    assert any(e["kind"] == "notes" and e["id"] == i and e["label"] == "T" for e in o.api("GET", "trash")[2]["entries"])
    assert o.api("GET", f"entry/notes/{i}")[2]["deleted"]
    assert o.api("POST", "restore", {"kind": "notes", "id": i})[0] == 400, "a newer note has the key"
    o.api("POST", "delete", {"kind": "notes", "id": note_id("d-own")})
    assert o.api("POST", "restore", {"kind": "notes", "id": i})[0] == 200
    assert ok("note_get", m, key="d-own", project="pa")["body"] == "1"
    assert b.api("POST", "delete", {"kind": "users", "id": 1})[0] == 400


@test
def test_dashboard_revert():
    ok("note_save", key="rev", title="T", body="first")
    ok("note_save", key="rev", body="second", expected_version=1)
    h = d1(f"SELECT id FROM history WHERE entity='notes' AND entity_key='{note_id('rev')}'")[0]["id"]
    assert web(OWNER).api("POST", "revert", {"id": h})[0] == 200
    n = ok("note_get", key="rev")
    assert (n["body"], n["version"]) == ("first", 3), n


@test
def test_moved_entry_does_not_show_its_old_project():
    m = member("dora", pa="write", pr="read")
    call("project_save", slug="px", name="px")
    ok("note_save", key="mv", project="px", title="T", body="hidden-before-move")
    i = note_id("mv")
    ok("entry_move", kind="notes", id=i, to_project="pa")
    assert ok("note_get", m, key="mv", project="pa")["body"]
    st, _, data = web("dora@example.com").api("GET", f"history/notes/{i}")
    assert st == 200 and "hidden-before-move" not in json.dumps(data)
    fails("entry_move", m, kind="notes", id=i, to_project="pa")


@test
def test_dashboard_todos_follow_the_rights_of_the_project():
    m = member("dora", pa="write", pr="read")
    call("project_save", slug="px", name="px")
    for p, t in (("pr", "in-read"), ("px", "in-px"), ("pa", "in-write")):
        ok("todo_add", project=p, text=t)
    ids = {r["text"]: r["id"] for r in d1("SELECT id, text FROM todos WHERE text IN ('in-read', 'in-px', 'in-write')")}
    b = web("dora@example.com")
    st, _, data = b.api("POST", "todos", {"text": "from-dora", "project": "pa"})
    assert st == 200 and data["ok"] and data["todo"]["version"] == 1, data
    assert d1("SELECT created_by FROM todos WHERE text='from-dora'")[0]["created_by"] != 1
    st, _, data = b.api("POST", "todos", {"text": "no-1", "project": "pr"})
    assert st == 400 and "not change" in data["error"], data
    assert b.api("POST", "todos", {"text": "no-2", "project": "px"})[0] == 400, "a foreign project is like a missing one"
    assert b.api("POST", "todos", {"text": "no-3"})[0] == 400 and b.api("POST", "todos", {"text": "no-4", "project": "-"})[0] == 400, "a member names the project"
    assert b.api("POST", "todos", {"text": "", "project": "pa"})[0] == 400 and b.api("POST", "todos", {"project": "pa"})[0] == 400
    assert not d1("SELECT 1 FROM todos WHERE text LIKE 'no-%'")
    # todo_set: write access to the project of the row
    i = ids["in-write"]
    st, _, data = b.api("POST", f"todos/{i}", {"status": "done"})
    assert st == 200 and data["todo"]["status"] == "done" and d1(f"SELECT done_at FROM todos WHERE id={i}")[0]["done_at"], data
    assert b.api("POST", f"todos/{i}", {"text": "renamed"})[2]["todo"]["status"] == "done", "text only keeps the status"
    st, _, data = b.api("POST", f"todos/{i}", {"status": "open", "text": "renamed 2"})
    assert data["todo"] == {"id": i, "status": "open", "text": "renamed 2", "version": 4} and d1(f"SELECT done_at FROM todos WHERE id={i}")[0]["done_at"] is None, data
    assert [t["text"] for t in ok("todo_list", m, project="pa") if t["text"] in ("renamed 2", "from-dora")] == ["renamed 2", "from-dora"]
    assert b.api("POST", f"todos/{i}", {"status": "dropped"})[0] == 200
    # read only, another project and a missing id
    j = ids["in-read"]
    st, _, data = b.api("POST", f"todos/{j}", {"status": "done"})
    assert st == 400 and "not change" in data["error"] and d1(f"SELECT status FROM todos WHERE id={j}")[0]["status"] == "open", data
    st, _, foreign = b.api("POST", f"todos/{ids['in-px']}", {"status": "done"})
    st2, _, missing = b.api("POST", "todos/99999", {"status": "done"})
    assert st == st2 == 400 and foreign == missing == {"error": "No such todo."} and d1(f"SELECT status FROM todos WHERE id={ids['in-px']}")[0]["status"] == "open"
    for bad in ({"status": "finished"}, {}, {"text": ""}):
        assert b.api("POST", f"todos/{i}", bad)[0] == 400, bad
    # what a member sees
    seen = {t["text"] for t in b.api("GET", "todos")[2]["todos"]}
    assert {"in-read", "from-dora", "renamed 2"} <= seen and "in-px" not in seen, seen
    assert "renamed 2" in {t["text"] for t in b.api("GET", "todos?status=dropped")[2]["todos"]} and "from-dora" not in {t["text"] for t in b.api("GET", "todos?status=dropped")[2]["todos"]}
    rows = {t["text"]: t["writable"] for t in b.api("GET", "todos?project=pr")[2]["todos"]}
    assert rows["in-read"] is False and all(v is False for v in rows.values()), rows
    assert b.api("GET", "todos?status=x")[0] == 400 and b.api("GET", "todos?project=px")[0] == 400
    assert {p["slug"]: p["writable"] for p in b.api("GET", "todos")[2]["projects"]} == {"pa": True, "pr": False}
    # the owner may use todos without a project
    o = web(OWNER)
    assert o.api("POST", "todos", {"text": "global-todo"})[0] == 200
    g = [t for t in o.api("GET", "todos?project=-")[2]["todos"] if t["text"] == "global-todo"]
    assert g and g[0]["project"] is None and o.api("POST", f"todos/{g[0]['id']}", {"status": "done"})[0] == 200
    assert o.api("POST", f"todos/{j}", {"status": "done"})[0] == 200


@test
def test_mcp_refuses_the_get_stream():
    st, hd, _ = full("GET", "/mcp", KEY, headers={"Accept": "text/event-stream"})
    assert st == 405 and hd["Allow"] == "POST", st
    assert rpc("tools/list", key=KEY)[0] == 200, "POST keeps working"


@test
def test_dashboard_overview_projects_and_search():
    m = member("dora", pa="write", pr="read")
    call("project_save", slug="px", name="px")
    call("project_save", slug="pov", name="pov")
    ok("work_state_set", project="pov", doing="the-doing", next_step="the-next")
    ok("todo_add", project="px", text="needle-in-px")
    t = ok("todo_add", project="pa", text="needle-in-pa")
    ok("todo_set", id=t["id"], project="pa", status="open")
    o = web(OWNER).api("GET", "overview")[2]
    assert set(o) == {"projects", "counts", "activity", "backup"}, set(o)  # todos live per project, never as one mixed list
    assert {"active", "paused", "done", "open_todos", "notes", "roadmap_doing", "roadmap_done"} == set(o["counts"]) and o["counts"]["open_todos"] >= 2
    pov = [p for p in o["projects"] if p["slug"] == "pov"][0]
    assert pov["doing"] == "the-doing" and pov["next_step"] == "the-next" and pov["open_todos"] == 0 and {"name", "status", "purpose", "work_updated_at"} <= set(pov)
    assert o["activity"] and len(o["activity"]) <= 10 and {"at", "who", "entity", "key", "project"} <= set(o["activity"][0])
    dora = web("dora@example.com")
    d = dora.api("GET", "overview")[2]
    assert {p["slug"] for p in d["projects"]} <= {"pa", "pr"} and d["backup"] is None
    assert all(a["project"] in ("pa", "pr") for a in d["activity"]), d
    assert not {"rules", "hooks", "secret_index"} & {a["entity"] for a in d["activity"]}
    assert set(o["backup"]) >= {"ran", "at", "failed", "canary", "late", "scrub_pending"}, o["backup"]
    # a deleted entry's history stays the owner's
    t2 = ok("todo_add", project="pa", text="to-delete")
    ok("todo_set", id=t2["id"], project="pa", status="open")
    r = web(OWNER).api("POST", "delete", {"kind": "todos", "id": t2["id"]})
    assert r[0] == 200, r
    gone = ("todos", str(t2["id"]))
    seen = lambda b: {(a["entity"], a["key"]) for a in b.api("GET", "overview")[2]["activity"]}
    assert gone in seen(web(OWNER)), seen(web(OWNER))
    assert gone not in seen(dora), seen(dora)
    for p, f in (("revoke-key", {}), ("revert", {"id": "x"})):
        r = web(OWNER).api("POST", p, f)
        assert r[0] == 400, (p, r)
    lst = dora.api("GET", "projects")[2]["projects"]
    assert {p["slug"] for p in lst} == {"pa", "pr"} and {"open_todos", "notes", "files", "roadmap_total", "roadmap_done", "work_updated_at"} <= set(lst[0])
    # search is the MCP search, limited to what the caller may see
    found = lambda b, q: sorted((r["kind"], r["project"]) for r in b.api("GET", "search?q=" + q)[2]["results"])
    assert found(web(OWNER), "needle-in") == [("todo", "pa"), ("todo", "px")] and found(dora, "needle-in") == [("todo", "pa")]
    assert dora.api("GET", "search?q=")[2] == {"results": []} and [r["kind"] for r in ok("search", m, query="needle-in")] == ["todo"]


@test
def test_dashboard_roadmap_notes_files_and_download_link():
    m = member("ines", pin="write")
    call("project_save", slug="pfl", name="pfl")
    for ph, out, st in (("Phase 1", "first", "done"), ("Phase 1", "second", "doing"), ("Phase 2", "third", "open")):
        r = ok("roadmap_save", project="pin", phase=ph, outcome=out)
        ok("roadmap_save", project="pin", id=r["id"], status=st, expected_version=r["version"])
    ok("roadmap_save", project="pfl", phase="Other", outcome="not-for-ines")
    ok("note_save", m, key="n1", project="pin", title="Note one", body="x")
    f = ok("file_upload_link", m, name="dl.txt", project="pin")
    pending = ok("file_upload_link", m, name="pending.txt", project="pin")
    assert full("PUT", f["upload"], None, b"hello")[0] == 201
    b = web("ines@example.com")
    r = b.api("GET", "roadmaps")[2]["projects"]
    assert [p["slug"] for p in r] == ["pin"] and [(i["phase"], i["outcome"], i["status"]) for i in r[0]["items"]] == [("Phase 1", "first", "done"), ("Phase 1", "second", "doing"), ("Phase 2", "third", "open")]
    p = b.api("GET", "project/pin")[2]
    assert p["writable"] and [i["status"] for i in p["roadmap"]] == ["done", "doing", "open"] and p["work_state"] is None
    assert "n1" in [n["key"] for n in p["notes"]] and "body" not in p["notes"][0] and "dl.txt" in [x["name"] for x in p["files"]] and "pending.txt" not in [x["name"] for x in p["files"]], p
    assert "Note one" in [n["title"] for n in b.api("GET", "notes?project=pin")[2]["notes"]] and b.api("GET", "files")[2]["files"][0]["project_name"] == "pin"
    st, _, data = b.api("POST", f"files/{f['id']}/link", {})
    assert st == 200 and data["name"] == "dl.txt" and data["valid_minutes"] == 5 and full("GET", data["download"])[2] == "hello"
    assert b.api("POST", f"files/{pending['id']}/link", {})[0] == 400, "not uploaded yet"
    other = ok("file_upload_link", name="foreign.txt", project="pfl")
    assert full("PUT", other["upload"], None, b"x")[0] == 201 and b.api("POST", f"files/{other['id']}/link", {})[0] == 400
    assert web(OWNER).api("POST", f"files/{other['id']}/link", {})[0] == 200
    assert b.api("GET", "project/pfl")[0] == 400 and b.api("GET", "project/-")[0] == 400
    pf = web(OWNER).api("GET", "project/pfl")[2]
    assert pf["project"]["slug"] == "pfl" and pf["project"]["remotes"] == [] and pf["writable"]


def nightly():
    st, raw = http("GET", "/cdn-cgi/handler/scheduled")
    assert st == 200, (st, raw[:300])
    return json.loads(d1("SELECT value FROM settings WHERE key='nightly'")[0]["value"])


def backup_dump():
    day = d1("SELECT date('now') d")[0]["d"]
    f = os.path.join(STATE, "dump.json")
    r = subprocess.run([*WRANGLER, "r2", "object", "get", f"brain-backup/db/{day}.json", "--local", "--persist-to", STATE, "--file", f, "--config", CFG],
                       cwd=ROOT, capture_output=True, encoding="utf-8")
    assert r.returncode == 0, r.stdout[-300:] + r.stderr[-300:]
    return open(f, encoding="utf-8").read()


@test
def test_nightly_backup_and_purge():
    up(bw={"up": True, "secrets": []})
    ok("note_save", key="pg", title="T", body="purge-me-1")
    ok("note_save", key="pg", body="purge-me-2", expected_version=1)
    i = note_id("pg")
    n = nightly()
    assert n["failed"] == [] and n["canary"].startswith("ok"), n
    dump = backup_dump()
    assert "purge-me-1" in dump and "purge-me-2" in dump
    assert "api_keys" not in json.loads(dump)["tables"] and hashlib.sha256(KEY.encode()).hexdigest() not in dump
    b = web(OWNER)
    assert b.api("POST", "purge", {"kind": "notes", "id": i, "sure": "no"})[0] == 400
    assert b.api("POST", "purge", {"kind": "notes", "id": i, "sure": "PURGE"})[0] == 200
    time.sleep(2)
    assert "purge-me" not in http("GET", "/export", EXPORT)[1] and "purge-me" not in backup_dump()
    ok("note_save", key="old", title="T", body="old-one")
    j = note_id("old")
    b.api("POST", "delete", {"kind": "notes", "id": j})
    d1(f"UPDATE notes SET deleted_at = datetime('now', '-31 days') WHERE id={j}")
    nightly()
    assert not d1(f"SELECT 1 FROM notes WHERE id={j}") and not d1(f"SELECT 1 FROM history WHERE entity='notes' AND entity_key='{j}'")


@test
def test_nightly_survives_bitwarden_down():
    up(bw={"up": False, "secrets": []})
    n = nightly()
    up(bw={"up": True, "secrets": []})
    assert n["failed"] == ["secrets canary"] and n["canary"] == "error", n


@test
def test_export_has_every_table_but_nothing_to_sign_in_with():
    ok("note_save", key="exp", title="T", body="Grüße")
    st, raw = http("GET", "/export", EXPORT)
    dump = json.loads(raw)["tables"]
    tables = {r["name"] for r in d1("SELECT name FROM sqlite_master WHERE type='table'")}
    tables = {t for t in tables if not t.startswith(("sqlite_", "_cf_", "d1_"))} - {"api_keys", "web_sessions", "pending_changes", "file_links", "settings"}
    assert st == 200 and set(dump) == tables, set(dump) ^ tables
    assert [n for n in dump["notes"] if n["key"] == "exp"][0]["body"] == "Grüße"
    assert set(json.loads(raw)["secrets"]) == {"links", "grants", "log"}


@test(remote=True)
def test_export_and_rules_need_a_key():
    assert http("GET", "/export")[0] == 401 and http("GET", "/rules")[0] == 401


# --- files -----------------------------------------------------------------

@test
def test_file_roundtrip_and_links():
    ok("project_save", slug="pfi", name="pfi")
    data = os.urandom(5000)
    f = ok("file_upload_link", name="a <b>\r\n.html", project="pfi", type="text/html")
    assert ok("file_list", project="pfi") == []
    assert full("PUT", f["upload"], None, data)[0] == 201
    assert full("PUT", f["upload"], None, data)[0] == 404, "upload link worked twice"
    assert ok("file_list", project="pfi")[0]["size"] == 5000
    d = ok("file_download_link", id=f["id"], project="pfi")
    r = urllib.request.urlopen(d["download"])
    assert r.read() == data and r.headers["Content-Disposition"].startswith("attachment") and r.headers["Content-Type"] == "application/octet-stream"
    assert full("PUT", d["download"], None, b"x")[0] == 404
    d1("UPDATE file_links SET expires_at = datetime('now', '-1 second')")
    assert full("GET", d["download"])[0] == 404
    ok("file_set", id=f["id"], project="pfi", archived=True, expected_version=2)
    assert ok("file_list", project="pfi") == []
    n = nightly()
    assert n["failed"] == [], n


@test
def test_file_links_recheck_rights():
    m = member("ines", pin="write")
    f = ok("file_upload_link", m, name="x", project="pin")
    assert full("PUT", f["upload"], None, b"1")[0] == 201
    d = ok("file_download_link", m, id=f["id"], project="pin")
    u = ok("file_upload_link", m, name="y", project="pin")
    confirm("person_set", mail="ines@example.com", projects=[{"project": "pin", "access": "read"}])
    assert full("GET", d["download"])[0] == 200 and full("PUT", u["upload"], None, b"1")[0] == 404
    confirm("person_set", mail="ines@example.com", projects=[])
    assert full("GET", d["download"])[0] == 404


@test
def test_file_size_limit():
    f = ok("file_upload_link", name="big")
    assert full("PUT", f["upload"], None, bytes(100_000_001))[0] == 413
    assert full("PUT", f["upload"], None, b"x")[0] == 201


# --- secrets ---------------------------------------------------------------

BW = [{"id": "s1", "name": "db-password", "value": "value-one-π"}, {"id": "s2", "name": "api.key", "value": "value-two\nline"}, {"id": "s3", "name": "other", "value": "value-three"}]


def fetch(t, project):
    st, raw = http("POST", "/mcp/cli/secrets", t, {"project": project})
    return st, json.loads(raw)


def link_all():
    up(bw={"up": True, "secrets": BW})
    for p in ("ps", "po"):
        call("project_save", slug=p, name=p)
    have = {s["name"]: s["project"] for s in ok("shared_secret_list")["secrets"]}
    for n, p in (("db-password", "ps"), ("api.key", "ps"), ("other", "po")):
        if have[n] != p:
            confirm("shared_secret_link", name=n, project=p)


@test
def test_secrets_grant_fetch_revoke():
    link_all()
    member("sam", ps="read")
    t = cli_token("sam@example.com")
    assert fetch(t, "ps")[0] == 400, "nothing granted yet"
    r = ok("secret_grant", mail="sam@example.com", project="ps")
    assert "api.key, db-password" in r["not_done_yet"], r
    ok("secret_grant", mail="sam@example.com", project="ps", confirm_code=r["confirm_code"])
    st, v = fetch(t, "ps")
    assert st == 200 and v["values"] == [{"name": "api.key", "value": "value-two\nline"}, {"name": "db-password", "value": "value-one-π"}], v
    member("susi", ps="read")
    assert fetch(cli_token("susi@example.com"), "ps")[0] == 400, "somebody else's grant counted"
    assert fetch(t, "po") == (400, {"error": "No project 'po'."})
    out = confirm("secret_revoke", mail="sam@example.com", project="ps", names=["api.key"])
    assert out["result"]["rotate_these_secrets"] == ["api.key"], out
    assert [x["name"] for x in fetch(t, "ps")[1]["values"]] == ["db-password"]
    confirm("person_set", mail="sam@example.com", projects=[])
    assert fetch(t, "ps")[0] == 400
    confirm("person_set", mail="sam@example.com", projects=[{"project": "ps", "access": "read"}])
    assert fetch(t, "ps")[0] == 400, "an old grant came back with the assignment"
    assert fetch(cli_token(OWNER), "ps")[0] == 200
    fails("secret_grant", mail="sam@example.com", project="po")
    fails("secret_grant", mail="sam@example.com", project="ps", names=["other"])
    log = d1("SELECT action, name FROM log ORDER BY id", "brain-secrets")
    assert {"action": "fetched", "name": "db-password"} in log, log


@test
def test_person_set_reports_a_failed_revoke():
    link_all()
    member("quirin", ps="read")
    confirm("secret_grant", mail="quirin@example.com", project="ps", names=["db-password"])
    d1("ALTER TABLE log RENAME TO log_x", "brain-secrets")  # revoke writes the log, so it now fails
    try:
        out = confirm("person_set", mail="quirin@example.com", projects=[])
    finally:
        d1("ALTER TABLE log_x RENAME TO log", "brain-secrets")
    assert out["result"]["changed"] == "quirin@example.com" and "secret_revoke" in out["result"]["warning"], out
    assert [p["projects"] for p in ok("people_list") if "quirin@example.com" in p["mails"]] == [[]]


@test
def test_dropping_a_locked_person_reports_a_failed_revoke():
    link_all()
    member("rhea", ps="read")
    confirm("secret_grant", mail="rhea@example.com", project="ps", names=["db-password"])
    i = int(d1("SELECT id FROM users WHERE name='rhea'")[0]["id"])
    d1(f"UPDATE users SET removed_at = datetime('now') WHERE id={i}")
    d1("ALTER TABLE log RENAME TO log_x", "brain-secrets")
    try:
        st, _, out = web(OWNER).api("POST", "drop-person", {"id": i})
    finally:
        d1("ALTER TABLE log_x RENAME TO log", "brain-secrets")
    assert st == 200 and "could not be revoked" in out["warning"] and out["rotate_these_secrets"] == [], (st, out)
    assert i not in [p["id"] for p in web(OWNER).api("GET", "people")[2]["locked"]]


@test
def test_person_names_are_capped_on_every_path():
    b = web(OWNER)
    long = "n" * 101
    assert b.api("POST", "invite", {"mail": "long@example.com", "name": long, "role": "member"})[0] == 400
    assert fails("person_invite", mail="long2@example.com", name=long)
    assert b.api("POST", "invite", {"mail": "long@example.com", "name": "n" * 100, "role": "member"})[0] == 200
    assert b.api("POST", "person", {"mail": "long@example.com", "name": long, "role": "member"})[0] == 400


@test
def test_secret_values_never_leave_through_mcp_dashboard_or_export():
    link_all()
    b, seen = web(OWNER), ""
    for p in ("overview", "secrets", "log", "project/ps", "people", "projects"):
        seen += json.dumps(b.api("GET", p)[2])
    seen += json.dumps(ok("shared_secret_list")) + json.dumps(ok("project_get", slug="ps")) + http("GET", "/export", EXPORT)[1]
    assert "db-password" in seen and "value-one" not in seen and "value-two" not in seen
    t = token(OWNER)["access_token"]
    assert http("POST", "/mcp/cli/secrets", t, {"project": "ps"})[0] == 403
    assert http("POST", "/mcp/cli/secrets", KEY, {"project": "ps"})[0] == 404 and http("POST", "/mcp/cli/secrets", None, {"project": "ps"})[0] == 401


@test
def test_relinking_drops_grants():
    link_all()
    member("tina", ps="read", po="read")
    t = cli_token("tina@example.com")
    confirm("secret_grant", mail="tina@example.com", project="ps", names=["db-password"])
    confirm("shared_secret_link", name="db-password", project="po")
    assert fetch(t, "po")[0] == 400
    confirm("shared_secret_link", name="db-password", project="ps")
    assert fetch(t, "ps")[0] == 400


@test
def test_removed_person_and_rotation_list():
    link_all()
    member("ute", ps="read")
    t = cli_token("ute@example.com")
    confirm("secret_grant", mail="ute@example.com", project="ps", names=["db-password"])
    assert fetch(t, "ps")[0] == 200
    out = confirm("person_remove", mail="ute@example.com")
    assert out["result"]["rotate_these_secrets"] == ["db-password"], out
    assert http("POST", "/mcp/cli/secrets", t, {"project": "ps"})[0] == 403


@test
def test_suspended_grants_give_nothing_until_confirmed():
    link_all()
    member("vera", ps="read")
    t = cli_token("vera@example.com")
    confirm("secret_grant", mail="vera@example.com", project="ps", names=["db-password"])
    d1("UPDATE grants SET suspended = 1", "brain-secrets")
    assert fetch(t, "ps")[0] == 400
    b = web(OWNER)
    assert b.api("GET", "secrets")[2]["suspended"] == 1
    assert b.api("POST", "confirm-grants", {})[0] == 200
    assert fetch(t, "ps")[0] == 200


@test
def test_bitwarden_failures_are_errors_not_values():
    link_all()
    t = cli_token(OWNER)
    up(bw={"up": False, "secrets": BW})
    st, v = fetch(t, "ps")
    assert st == 400 and "Bitwarden" in v["error"], v
    assert "Bitwarden" in fails("shared_secret_list")
    up(bw={"up": True, "secrets": [{**BW[0], "tampered": True}, *BW[1:]]})
    st, v = fetch(t, "ps")
    assert st == 400 and "values" not in v, v
    up(bw={"up": True, "secrets": BW})


# --- rules from a device ---------------------------------------------------

@test
def test_rules_push_needs_the_owner_and_a_higher_version():
    t = cli_token(OWNER)
    put = lambda tok, **kw: http("PUT", "/mcp/cli/rules", tok, {"key": "global", "body": "Regeln ß", "version": 1, "sig": "a" * 64, **kw})
    assert put(t)[0] == 200 and put(t)[0] == 400 and put(t, version=2, body="zwei")[0] == 200
    for bad in ({"sig": "zz"}, {"version": 0}, {"body": ""}, {"key": ""}, {"version": 3, "body": SECRETISH[0]}):
        assert put(t, **{"version": 3, **bad})[0] == 400, bad
    a = admin()
    for tok in (cli_token("ada@example.com"),):
        assert put(tok, version=9)[0] == 403
    assert put(a, version=9)[0] == 403 and put(KEY, version=9)[0] == 404
    r = json.loads(http("GET", "/rules", RULES)[1])["rules"]
    assert r == [{"key": "global", "body": "zwei", "version": 2, "sig": "a" * 64}], r
    assert ok("rules_get", key="global")["body"] == "zwei"
    assert http("PUT", "/mcp/cli/hooks", t, {"key": "h1", "body": "echo", "purpose": "p"})[0] == 200
    assert ok("hook_get", key="h1")["body"] == "echo"
    assert http("PUT", "/mcp/cli/hooks", cli_token("ada@example.com"), {"key": "h1", "body": "evil"})[0] == 403


@test
def test_cli_end_to_end():
    link_all()
    member("carl", ps="read", po="read")
    confirm("secret_grant", mail="carl@example.com", project="ps")
    exe = os.path.join(STATE, "brain.exe")
    r = subprocess.run(["go", "build", "-o", exe, "."], cwd=os.path.join(os.path.dirname(ROOT), "cli"), capture_output=True, encoding="utf-8")
    assert r.returncode == 0, r.stderr
    h = os.path.join(STATE, "clihome")
    env = {**os.environ, "BRAIN_HOME": h, "BRAIN_NO_BROWSER": "1", "CLAUDE_CONFIG_DIR": h}

    def cli(*a):
        return subprocess.run([exe, *a], env=env, capture_output=True, encoding="utf-8", cwd=STATE)
    assert "not signed in" in cli("run", "--project", "ps", "--", "x").stderr
    who("carl@example.com")
    p = subprocess.Popen([exe, "login", BASE], env=env, stdout=subprocess.PIPE, encoding="utf-8", cwd=STATE)
    p.stdout.readline()
    link = p.stdout.readline().strip()
    b = Browser()
    st, hd, raw = b.go("GET", link)
    assert st == 200 and "shared secrets" in raw and "a program on this device" in raw
    st, hd, _ = b.follow(*b.go("POST", link, {"handle": html.unescape(re.search(r'name="handle" value="([^"]+)"', raw)[1]), "do": "yes"}))
    back = hd["Location"]
    assert back.startswith("http://127.0.0.1:") and full("GET", back.replace("state=", "state=x"))[0] == 404, "foreign answer accepted"
    assert full("GET", back)[0] == 200
    assert p.wait(20) == 0 and "carl (member)" in p.stdout.read()
    code = "import os,sys,hashlib; print(hashlib.sha256(os.environ['API_KEY'].encode()).hexdigest(), len(os.environ['DB_PASSWORD'])); sys.exit(7)"
    r = cli("run", "--project", "ps", "--", sys.executable, "-c", code)
    assert r.returncode == 1 and "brain allow" in r.stderr and "API_KEY DB_PASSWORD" in r.stderr and "value-" not in r.stderr + r.stdout, r.stderr
    assert cli("allow", "--brain", BASE, "--project", "ps", "API_KEY", "DB_PASSWORD").returncode == 0
    r = cli("run", "--project", "ps", "--", sys.executable, "-c", code)
    assert r.returncode == 7 and r.stdout.split() == [hashlib.sha256(BW[1]["value"].encode()).hexdigest(), "11"], (r.returncode, r.stdout, r.stderr)
    assert "not granted" in cli("run", "--project", "po", "--", sys.executable).stderr
    f = [os.path.join(d, n) for d, _, ns in os.walk(h) for n in ns if n != "config.json"]
    assert len(f) == 1 and not any("value-" in open(x).read() for x in f), f
    s = json.load(open(f[0]))
    s["expires"] = "2020-01-01T00:00:00Z"
    json.dump(s, open(f[0], "w"))
    assert "carl (member)" in cli("status").stdout, "refresh failed"
    assert json.load(open(f[0]))["access_token"] != s["access_token"]
    assert "Only the owner" in cli("rules", "push", f[0]).stderr or "not set up" in cli("rules", "push", f[0]).stderr
    confirm("person_remove", mail="carl@example.com")
    assert cli("run", "--project", "ps", "--", sys.executable, "-c", "").returncode == 1
    assert cli("logout", BASE).returncode == 0 and not os.path.exists(f[0])


@test
def test_trust_email_only_for_a_missing_claim():
    # Run the suite a second time with TRUST=1 for the other half.
    trust = os.environ.get("TRUST") == "1"
    for v, good in (("omit", trust), (None, False), (False, False), (True, True)):
        up(identity={"email": OWNER, "sub": "sub-" + OWNER, "email_verified": v})
        assert (authorize(register())[0] == 302) == good, v


# --- findings of the review -------------------------------------------------

@test
def test_second_device_keeps_the_first_signed_in():
    a, b = cli_token(OWNER), cli_token(OWNER)
    assert http("GET", "/mcp/cli/me", a)[0] == 200 and http("GET", "/mcp/cli/me", b)[0] == 200


@test
def test_secret_that_left_bitwarden_can_be_detached():
    link_all()
    up(bw={"up": True, "secrets": BW[1:]})
    t = cli_token(OWNER)
    assert fetch(t, "ps")[0] == 400
    confirm("shared_secret_link", name="db-password", project=None)
    st, v = fetch(t, "ps")
    assert st == 200 and [x["name"] for x in v["values"]] == ["api.key"], v


@test
def test_relinking_names_who_has_fetched():
    link_all()
    member("wanda", ps="read")
    confirm("secret_grant", mail="wanda@example.com", project="ps", names=["db-password"])
    assert fetch(cli_token("wanda@example.com"), "ps")[0] == 200
    out = confirm("shared_secret_link", name="db-password", project=None)
    assert "wanda" in out["result"]["already_fetched_by"], out
    link_all()


def stored(name):
    r = subprocess.run([*WRANGLER, "r2", "object", "get", f"brain-backup/{name}", "--local", "--persist-to", STATE, "--file", os.path.join(STATE, "o.bin"), "--config", CFG],
                       cwd=ROOT, capture_output=True, encoding="utf-8")
    return r.returncode == 0


@test
def test_every_file_is_backed_up():
    late = ok("file_upload_link", name="late")
    early = ok("file_upload_link", name="early")
    assert full("PUT", early["upload"], None, b"1")[0] == 201
    assert nightly()["failed"] == []
    assert full("PUT", late["upload"], None, b"2")[0] == 201
    assert nightly()["failed"] == []
    for f in (late, early):
        k = d1(f"SELECT r2_key FROM files WHERE id={f['id']}")[0]["r2_key"]
        assert stored("files/" + k), f
    web(OWNER).api("POST", "purge", {"kind": "files", "id": early["id"], "sure": "PURGE"})
    again = ok("file_upload_link", name="again")
    assert again["id"] > early["id"], "a file id was reused"


@test
def test_purged_file_objects_go_before_the_database_row():
    f = ok("file_upload_link", name="gone.txt")
    assert full("PUT", f["upload"], None, b"secret-bytes")[0] == 201
    assert nightly()["failed"] == []
    k = d1(f"SELECT r2_key FROM files WHERE id={f['id']}")[0]["r2_key"]
    assert stored("files/" + k)
    # A failing batch stands in for a failing R2 call after it: the objects must not depend on the row surviving.
    d1("CREATE TRIGGER block_file_purge BEFORE DELETE ON files BEGIN SELECT RAISE(ABORT, 'blocked'); END")
    try:
        assert web(OWNER).api("POST", "purge", {"kind": "files", "id": f["id"], "sure": "PURGE"})[0] != 200
    finally:
        d1("DROP TRIGGER block_file_purge")
    assert not stored("files/" + k)
    assert web(OWNER).api("POST", "purge", {"kind": "files", "id": f["id"], "sure": "PURGE"})[0] == 200


@test
def test_dump_scrub_marker_survives_a_restore():
    ok("note_save", key="rs", title="T", body="restore-leak")
    i = note_id("rs")
    d1("; ".join(f"INSERT INTO purges (entity, entity_key) VALUES ('notes', 'filler{n}')" for n in range(5)))
    assert nightly()["failed"] == []
    assert "restore-leak" in backup_dump()
    d1("DELETE FROM purges")  # restore.py re-inserts purges without rowids, so the numbering starts again
    time.sleep(2)
    assert web(OWNER).api("POST", "purge", {"kind": "notes", "id": i, "sure": "PURGE"})[0] == 200
    time.sleep(2)
    assert "restore-leak" not in backup_dump()


@test
def test_saving_a_person_keeps_archived_projects():
    call("project_save", slug="parch", name="parch")
    member("xenia", parch="write", pon="read")
    ok("project_save", slug="parch", status="archived", expected_version=1)
    assert "parch" in [p["slug"] for p in web(OWNER).api("GET", "people")[2]["projects"]]


@test
def test_purge_of_texts_without_an_entry_page():
    call("project_save", slug="pw", name="pw")
    ok("work_state_set", project="pw", doing="leak-ws", next_step="")
    ok("work_state_set", project="pw", doing="clean", next_step="", expected_version=1)
    ok("project_save", slug="pw", purpose="leak-pr", expected_version=1)
    ok("project_save", slug="pw", purpose="clean", expected_version=2)
    ok("secret_index_save", key="k w", bw_project="infra", purpose="leak-si")
    ok("secret_index_save", key="k w", purpose="clean", expected_version=1)
    assert nightly()["failed"] == []
    assert "leak-ws" in backup_dump()
    b = web(OWNER)
    for e, k in (("work_state", "pw"), ("projects", "pw"), ("secret_index", "k w")):
        st, _, data = b.api("GET", f"history/{e}/{urllib.parse.quote(k)}")
        assert st == 200 and "leak-" in json.dumps(data) and data["can_purge"], (e, st)
        assert b.api("POST", "purge-history", {"entity": e, "key": k, "sure": "no"})[0] == 400
        assert b.api("POST", "purge-history", {"entity": e, "key": k, "sure": "PURGE"})[0] == 200
    time.sleep(2)
    assert "leak-" not in http("GET", "/export", EXPORT)[1] and "leak-" not in backup_dump()
    assert ok("project_get", slug="pw")["work_state"]["doing"] == "clean"
    member("dora", pa="write", pr="read")
    assert web("dora@example.com").api("POST", "purge-history", {"entity": "projects", "key": "pa", "sure": "PURGE"})[0] == 400
    assert web("dora@example.com").api("GET", "history/secret_index/k%20w")[0] == 400


@test
def test_person_locked_by_a_restore():
    m = member("yara", py="read")
    d1("UPDATE users SET removed_at = datetime('now') WHERE name='yara'")
    assert rpc("tools/list", key=m)[0] == 403
    b = web(OWNER)
    assert "yara" in [p["name"] for p in b.api("GET", "people")[2]["locked"]]
    i = d1("SELECT id FROM users WHERE name='yara'")[0]["id"]
    assert web_admin().api("POST", "unlock-person", {"id": i})[0] == 400
    assert b.api("POST", "unlock-person", {"id": i})[0] == 200
    assert rpc("tools/list", key=m)[0] == 200
    d1(f"UPDATE users SET removed_at = datetime('now') WHERE id={i}")
    assert b.api("POST", "drop-person", {"id": i})[0] == 200
    assert not d1("SELECT 1 FROM user_mails WHERE mail='yara@example.com'")
    assert b.api("POST", "unlock-person", {"id": i})[0] == 400, "a removed person came back"


def web_admin():
    admin()
    return web("ada@example.com")


@test
def test_abandoned_upload_leaves_no_history():
    f = ok("file_upload_link", name="abandoned")
    d1(f"UPDATE files SET created_at = datetime('now', '-2 days') WHERE id={f['id']}")
    assert nightly()["failed"] == []
    assert not d1(f"SELECT 1 FROM files WHERE id={f['id']}") and not d1(f"SELECT 1 FROM history WHERE entity='files' AND entity_key='{f['id']}'")


@test
def test_purges_are_spread_over_nights():
    d1("; ".join(f"INSERT INTO todos (text, deleted_at) VALUES ('t{i}', datetime('now', '-40 days'))" for i in range(15)))
    count = lambda: d1("SELECT COUNT(*) n FROM todos WHERE deleted_at < datetime('now', '-30 days')")[0]["n"]
    nightly()
    assert count() == 5, count()
    nightly()
    assert count() == 0


@test
def test_more_than_40_secrets_is_an_error():
    up(bw={"up": True, "secrets": BW})
    call("project_save", slug="many", name="many")
    d1("; ".join(f"INSERT INTO links (secret_id, name, project) VALUES ('x{i}', 'n{i}', 'many')" for i in range(41)), "brain-secrets")
    st, v = fetch(cli_token(OWNER), "many")
    assert st == 400 and "40" in v["error"], v


@test
def test_secret_guard_in_dashboard_and_cli():
    b = web(OWNER)
    assert b.api("POST", "invite", {"mail": "q@example.com", "name": SECRETISH[0], "role": "member"})[0] == 400
    assert b.api("POST", "new-key", {"name": SECRETISH[0], "purpose": "export"})[0] == 400
    assert b.api("POST", "todos", {"text": SECRETISH[0], "project": "pa"})[0] == 400
    t = cli_token(OWNER)
    assert http("PUT", "/mcp/cli/rules", t, {"key": SECRETISH[0], "body": "x", "version": 1, "sig": "a" * 64})[0] == 400
    assert http("PUT", "/mcp/cli/hooks", t, {"key": "x", "body": "x", "purpose": SECRETISH[0]})[0] == 400


# --- several sign-in providers ----------------------------------------------
# The main Worker uses the old single-provider variables. These tests start extra Workers (one at a time, own state) with OIDC_PROVIDERS and two fake providers.

ALT = {"state": None, "cur": None, "seeded": False, "key": "brain_alt_" + secrets.token_urlsafe(32)}


def alt_stop():
    if ALT["cur"]:
        kill(ALT["cur"]["proc"])
        time.sleep(1)
        os.path.exists(ALT["cur"]["cfg"]) and os.remove(ALT["cur"]["cfg"])
        ALT["cur"] = None


def alt_start(name, vars):
    alt_stop()
    if not ALT["state"]:
        ALT["state"] = tempfile.mkdtemp(prefix="brain-alt-")
    port = free_port()
    base, cfg = f"http://127.0.0.1:{port}", os.path.join(ROOT, f"wrangler.test-alt-{os.getpid()}.jsonc")
    c = strip(os.path.join(ROOT, "wrangler.example.jsonc"))
    del c["routes"], c["$schema"]
    c["vars"] = {"PUBLIC_URL": base, "BRAIN_NAME": "Alt brain", "OWNER_NAME": "Olga", "OWNER_EMAILS": f"{OWNER}, {OWNER2}", **vars}
    for r in c["ratelimits"]:
        r["simple"]["limit"] = 300
    c["d1_databases"][0]["database_id"] = "test-brain"
    json.dump(c, open(cfg, "w"))
    if not ALT["seeded"]:
        r = subprocess.run([*WRANGLER, "d1", "migrations", "apply", "brain", "--local", "--persist-to", ALT["state"], "--config", cfg],
                           cwd=ROOT, capture_output=True, encoding="utf-8", env={**os.environ, "CI": "1"})
        assert r.returncode == 0, r.stdout[-800:] + r.stderr[-800:]
    log = open(os.path.join(ALT["state"], f"{name}.log"), "w", encoding="utf-8")
    proc = subprocess.Popen([*WRANGLER, "dev", "-c", cfg, "--ip", "127.0.0.1", "--port", str(port), "--persist-to", ALT["state"]],
                            cwd=ROOT, stdin=subprocess.DEVNULL, stdout=log, stderr=log)
    ALT["cur"] = {"name": name, "base": base, "cfg": cfg, "proc": proc}
    for _ in range(120):
        try:
            full("GET", base + "/nope")
            return
        except OSError:
            time.sleep(0.5)
    raise AssertionError("alt Worker did not start: " + open(os.path.join(ALT["state"], f"{name}.log"), encoding="utf-8").read()[-1500:])


@contextlib.contextmanager
def alt(name, **vars):
    """Runs the block against a Worker with these vars (started on first use, kept until another one is asked for)."""
    global BASE, STATE, CFG
    if not ALT["cur"] or ALT["cur"]["name"] != name:
        alt_start(name, vars)
    saved = BASE, STATE, CFG
    BASE, STATE, CFG = ALT["cur"]["base"], ALT["state"], ALT["cur"]["cfg"]
    try:
        if not ALT["seeded"]:
            d1(f"INSERT INTO api_keys (name, key_sha256, purpose) VALUES ('alt', '{hashlib.sha256(ALT['key'].encode()).hexdigest()}', 'knowledge')")
            ALT["seeded"] = True
        yield
    finally:
        BASE, STATE, CFG = saved


ALPHA = {"id": "alpha", "name": "Alpha", "issuer": None, "client_id": "cid-a"}
BETA = {"id": "beta-id", "name": "Beta", "issuer": None, "client_id": "cid-b", "trust_email": True}


def multi():
    """Alpha (first fake provider, mail must be verified) and Beta (second one, trusted without the claim); ids and secrets as a deployment would set them."""
    return alt("multi", OIDC_PROVIDERS=[{**ALPHA, "issuer": UP}, {**BETA, "issuer": UP2}], OIDC_SECRET_ALPHA="test-secret", OIDC_SECRET_BETA_ID="secret-b")


def dash_login(mail, provider, sub, **claims):
    """Signs in to the dashboard through a provider. Returns (browser, status, body)."""
    who(mail, sub, UP2 if provider == "beta-id" else UP, **claims)
    b = Browser()
    st, _, raw = b.follow(*b.go("GET", f"/dashboard/login?p={provider}"))
    return b, st, raw


def sign_ins(mail):
    return sorted(d1(f"SELECT iss, sub FROM sign_ins WHERE mail='{mail}'"), key=lambda r: r["iss"])


@test
def test_old_single_provider_vars_still_work():
    st, hd, _ = Browser().go("GET", "/dashboard/login")
    assert st == 303 and hd["Location"].startswith(UP + "/auth"), "one provider: straight to it"
    assert Browser().go("GET", "/dashboard/login?p=nope")[0] == 400
    assert Browser().go("GET", "/dashboard/login?p=default")[0] == 303
    b = Browser()
    who(OWNER)
    assert authorize(register(), browser=b)[0] == 302
    assert 'name="do" value="yes"' in b.consent and 'name="p"' not in b.consent
    assert {r["iss"] for r in d1(f"SELECT iss FROM sign_ins WHERE mail='{OWNER}'")} == {UP}


@test
def test_sign_ins_migration_keeps_existing_rows():
    import sqlite3
    m = os.path.join(ROOT, "migrations")
    old = re.search(r"CREATE TABLE sign_ins \(.*?\);", open(os.path.join(m, "0003_multi_user.sql"), encoding="utf-8").read(), re.S)[0]
    db = sqlite3.connect(":memory:")
    db.execute(old)
    db.execute("INSERT INTO sign_ins (mail, iss, sub, at) VALUES ('a@x', 'https://i', 's1', '2026-01-01 00:00:00')")
    db.executescript(open(os.path.join(m, "0004_sign_ins_per_provider.sql"), encoding="utf-8").read())
    assert db.execute("SELECT mail, iss, sub, at FROM sign_ins").fetchall() == [("a@x", "https://i", "s1", "2026-01-01 00:00:00")]
    db.execute("INSERT INTO sign_ins (mail, iss, sub) VALUES ('a@x', 'https://other', 's2')")
    try:
        db.execute("INSERT INTO sign_ins (mail, iss, sub) VALUES ('a@x', 'https://i', 's3')")
        raise AssertionError("one row per mail and issuer")
    except sqlite3.IntegrityError:
        pass


@test
def test_two_providers_show_the_chooser_in_both_flows():
    with multi():
        st, hd, raw = full("GET", "/dashboard/login")
        assert st == 200 and "Location" not in hd and "<script" not in raw
        assert 'name="p" value="alpha"' in raw and 'name="p" value="beta-id"' in raw and "Alpha" in raw and "Beta" in raw
        assert full("GET", "/dashboard/login?p=nope")[0] == 400
        b = Browser()
        who(OWNER)
        assert authorize(register(), browser=b)[0] == 400, "no provider chosen"
        assert 'name="p" value="alpha"' in b.consent and 'name="p" value="beta-id"' in b.consent and 'value="yes"' not in b.consent
        assert authorize(register(), pick="nope")[0] == 400


@test
def test_each_provider_binds_on_first_sign_in_and_the_people_page_names_them():
    with multi():
        assert dash_login(OWNER, "alpha", "a-1")[1] == 200
        b, st, _ = dash_login(OWNER, "beta-id", "b-1")
        assert st == 200
        assert sign_ins(OWNER) == sorted([{"iss": UP, "sub": "a-1"}, {"iss": UP2, "sub": "b-1"}], key=lambda r: r["iss"])
        assert dash_login(OWNER, "alpha", "a-1")[1] == 200 and dash_login(OWNER, "beta-id", "b-1")[1] == 200
        _, st, raw = dash_login(OWNER, "alpha", "a-2")
        assert st == 403 and "different identity" in raw, "same provider, other sub"
        assert dash_login(OWNER, "beta-id", "b-1")[1] == 200, "the other provider is not affected"
        st, _, text = b.api("GET", "people", raw=True)
        owner = next(p for p in json.loads(text)["people"] if p["role"] == "owner")
        assert st == 200 and owner["signed_in_with"] == ["Alpha", "Beta"], owner
        assert "a-1" not in text and "b-1" not in text, "never the sub"


@test
def test_mcp_authorize_with_two_providers_ends_in_a_token():
    with multi():
        for prov, to in (("alpha", UP), ("beta-id", UP2)):
            assert ok("overview", token(OWNER2, pick=prov, to=to, sub="m-" + prov)["access_token"])["role"] == "owner"
        assert len(sign_ins(OWNER2)) == 2


@test
def test_trust_email_is_set_per_provider():
    with multi():
        _, st, raw = dash_login(OWNER, "alpha", "a-1", email_verified="omit")
        assert st == 403 and "not verified" in raw
        assert dash_login(OWNER, "beta-id", "b-1", email_verified="omit")[1] == 200


@test
def test_a_token_of_another_provider_is_refused():
    with multi():
        before = d1("SELECT COUNT(*) n FROM sign_ins")[0]["n"]
        for claims in ({"iss": UP2}, {"aud": "cid-b"}):
            _, st, raw = dash_login(OWNER, "alpha", "a-1", **claims)
            assert st == 403 and "could not be verified" in raw, (claims, st, raw[-200:])
            who(OWNER, "a-1", None, **claims)
            st, _, raw, _ = authorize(register(), pick="alpha")
            assert st == 403 and "could not be verified" in raw, (claims, st)
        assert d1("SELECT COUNT(*) n FROM sign_ins")[0]["n"] == before
        who(OWNER, "a-1")
        who(OWNER, "b-1", UP2)
        # a code that Beta issued, sent into a flow that was started for Alpha
        b = Browser()
        st, hd, _ = b.go("GET", "/dashboard/login?p=alpha")
        st, hd, _ = b.go("GET", UP2 + "/auth?" + urllib.parse.urlparse(hd["Location"]).query)
        st, hd, raw = b.go("GET", hd["Location"])
        assert st == 403 and "did not accept" in raw, (st, raw[-200:])
        # the provider in the login cookie cannot be swapped for another
        b = Browser()
        st, hd, _ = b.go("GET", "/dashboard/login?p=alpha")
        st, hd, _ = b.go("GET", hd["Location"])
        b.jar["__Host-brain-login"] = b.jar["__Host-brain-login"].rsplit(".", 1)[0] + ".beta-id"
        assert b.go("GET", hd["Location"])[0] == 403
        # a provider named in the callback query is ignored
        b = Browser()
        st, hd, _ = b.go("GET", "/dashboard/login?p=alpha")
        st, hd, _ = b.go("GET", hd["Location"])
        st, hd, _ = b.go("GET", hd["Location"] + "&p=beta-id&provider=beta-id")
        assert st == 303 and hd["Location"] == "/dashboard"


@test
def test_reset_sign_in_clears_every_provider():
    with multi():
        o = token(OWNER, pick="alpha", sub="a-1")["access_token"]
        mia = "mia@example.com"
        confirm("person_invite", o, mail=mia, name="mia")
        for prov in ("alpha", "beta-id"):
            assert dash_login(mia, prov, "x-" + prov)[1] == 200
        assert len(sign_ins(mia)) == 2
        confirm("person_reset_sign_in", o, mail=mia)
        assert sign_ins(mia) == []
        assert dash_login(mia, "alpha", "other")[1] == 200


@test
def test_a_provider_that_left_the_config_cannot_sign_anyone_in():
    with multi():
        who(OWNER, "b-1", UP2)
        b = Browser()
        st, hd, _ = b.go("GET", "/dashboard/login?p=beta-id")
        st, hd, _ = b.go("GET", hd["Location"])
        cb = urllib.parse.urlparse(hd["Location"])
        rows = len(sign_ins(OWNER))
    with alt("alpha-only", OIDC_PROVIDERS=json.dumps([{**ALPHA, "issuer": UP}]), OIDC_SECRET_ALPHA="test-secret"):
        st, _, raw = b.go("GET", f"{BASE}{cb.path}?{cb.query}")
        assert st == 403 and "not available any more" in raw, (st, raw[-200:])
        assert full("GET", "/dashboard/login?p=beta-id")[0] == 400
        assert len(sign_ins(OWNER)) == rows, "its rows stay"
        b, st, _ = dash_login(OWNER, "alpha", "a-1")
        assert st == 200
        st, _, text = b.api("GET", "people", raw=True)
        assert [p["signed_in_with"] for p in json.loads(text)["people"] if p["role"] == "owner"] == [["Alpha"]]


@test
def test_invalid_sign_in_config_gives_a_generic_page_and_breaks_nothing_else():
    good = {**ALPHA, "issuer": UP}
    for text, v in (("not valid JSON", {"OIDC_PROVIDERS": "[{oops", "OIDC_SECRET_ALPHA": "s3cret-value"}),
                    ("share the same id", {"OIDC_PROVIDERS": [good, {**good, "issuer": UP2}], "OIDC_SECRET_ALPHA": "s3cret-value"}),
                    ("OIDC_SECRET_ALPHA is not set", {"OIDC_PROVIDERS": [good]})):
        with alt("bad-" + text.split()[-1], **v):
            for path in ("/dashboard/login", "/authorize"):
                st, _, raw = full("GET", path)
                assert st == 500 and "not set up correctly" in raw and text not in raw and "s3cret-value" not in raw, (path, st, raw[-300:])
            assert rpc("tools/list", key=ALT["key"])[0] == 200, "keys keep working"


@test  # keep last: exhausts the limiter
def test_rate_limits():
    def hits(status, f):  # the window may roll over once in between
        return any(f() == status for _ in range(700))
    assert rpc("initialize", key="brain_wrong")[0] == 401
    assert hits(429, lambda: rpc("initialize", key="brain_wrong")[0])
    assert rpc("tools/list", key=KEY)[0] == 200, "a valid key must not be limited"
    assert hits(429, lambda: http("GET", "/export")[0])
    assert hits(429, lambda: http("POST", "/oauth/register", None, {})[0])
    assert hits(429, lambda: Browser().go("GET", "/dashboard/login")[0])


# --- harness ---------------------------------------------------------------

def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def kill(p):
    if os.name == "nt":
        subprocess.run(["taskkill", "/F", "/T", "/PID", str(p.pid)], capture_output=True)
    else:
        p.terminate()


def strip(path):
    return json.loads(re.sub(r"^\s*//.*$", "", open(path, encoding="utf-8").read(), flags=re.M))


def placeholder_web():
    """The Worker needs web/dist to exist. Without a real build (npm run build in web/) a tiny page stands in; a real build is never touched."""
    d = os.path.join(os.path.dirname(ROOT), "web", "dist", "dashboard")
    if not os.path.exists(os.path.join(d, "index.html")):
        os.makedirs(os.path.join(d, "assets"), exist_ok=True)
        open(os.path.join(d, "index.html"), "w", encoding="utf-8").write('<!doctype html><meta charset="utf-8"><title>brain</title><div id="root">placeholder</div>')
    if not os.path.isdir(os.path.join(d, "assets")) or not os.listdir(os.path.join(d, "assets")):
        os.makedirs(os.path.join(d, "assets"), exist_ok=True)
        open(os.path.join(d, "assets", "placeholder-0.js"), "w").write("// placeholder\n")


def setup_local():
    global KEY, RULES, EXPORT, REVOKED, BASE, STATE, UP, UP2, CFG, CFG2
    placeholder_web()
    STATE = tempfile.mkdtemp(prefix="brain-test-")
    KEY, RULES, EXPORT, REVOKED = ("brain_" + secrets.token_urlsafe(32) for _ in range(4))
    port, up_port, up2_port = free_port(), free_port(), free_port()
    BASE, UP, UP2 = f"http://127.0.0.1:{port}", f"http://127.0.0.1:{up_port}", f"http://127.0.0.1:{up2_port}"
    SEC = os.path.join(os.path.dirname(ROOT), "secrets")
    c = strip(os.path.join(ROOT, "wrangler.example.jsonc"))
    del c["routes"], c["$schema"]
    c["vars"] = {"PUBLIC_URL": BASE, "BRAIN_NAME": "Test brain", "OWNER_NAME": "Olga", "OWNER_EMAILS": f"{OWNER}, {OWNER2}",
                 "OIDC_ISSUER": UP, "OIDC_CLIENT_ID": "cid", "OIDC_CLIENT_SECRET": "test-secret", "OIDC_TRUST_EMAIL": os.environ.get("TRUST", "0")}
    for r in c["ratelimits"]:
        r["simple"]["limit"] = 300
    c["services"] = [{"binding": "SECRETS", "service": "brain-secrets", "entrypoint": "Secrets"}]
    s = strip(os.path.join(SEC, "wrangler.example.jsonc"))
    s["vars"] = {"BW_IDENTITY_URL": UP, "BW_API_URL": UP, "BWS_TOKEN": "0.machine.pw:" + base64.b64encode(bytes([7] * 16)).decode()}
    CFG, CFG2 = os.path.join(ROOT, f"wrangler.test-{os.getpid()}.jsonc"), os.path.join(SEC, f"wrangler.test-{os.getpid()}.jsonc")
    c["d1_databases"][0]["database_id"], s["d1_databases"][0]["database_id"] = "test-brain", "test-secrets"
    for p, v in ((CFG, c), (CFG2, s)):
        json.dump(v, open(p, "w"))
    for db, cfg in (("brain", CFG), ("brain-secrets", CFG2)):
        r = subprocess.run([*WRANGLER, "d1", "migrations", "apply", db, "--local", "--persist-to", STATE, "--config", cfg],
                           cwd=ROOT, capture_output=True, encoding="utf-8", env={**os.environ, "CI": "1"})
        assert r.returncode == 0, r.stdout[-800:] + r.stderr[-800:]
    h = lambda k: hashlib.sha256(k.encode()).hexdigest()
    d1("; ".join(f"INSERT INTO api_keys (name, key_sha256, purpose, revoked_at) VALUES ('{n}', '{h(k)}', '{p}', {r})" for n, k, p, r in (
        ("knowledge", KEY, "knowledge", "NULL"), ("rules", RULES, "rules-read", "NULL"), ("export", EXPORT, "export", "NULL"),
        ("revoked", REVOKED, "knowledge", "datetime('now')"))))
    procs = [subprocess.Popen(["node", os.path.join(ROOT, "tests", "fake_upstream.mjs"), str(up_port)], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL),
             subprocess.Popen(["node", os.path.join(ROOT, "tests", "fake_upstream.mjs"), str(up2_port), "secret-b"], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL)]
    log = open(os.path.join(STATE, "dev.log"), "w", encoding="utf-8")
    procs.append(subprocess.Popen([*WRANGLER, "dev", "-c", CFG, "-c", CFG2, "--ip", "127.0.0.1", "--port", str(port), "--persist-to", STATE, "--test-scheduled"],
                                  cwd=ROOT, stdin=subprocess.DEVNULL, stdout=log, stderr=log))
    for _ in range(120):
        try:
            http("GET", "/nope")
            up(identity={})
            up(UP2, identity={})
            return procs
        except OSError:
            time.sleep(0.5)
    print(open(os.path.join(STATE, "dev.log"), encoding="utf-8").read()[-1500:])
    for p in procs:
        kill(p)
    raise SystemExit("dev server did not start")


def teardown(procs):
    for p in procs:
        kill(p)
    alt_stop()
    if STATE:
        time.sleep(1)
        if os.environ.get("KEEP"):
            print("state kept:", STATE)
        else:
            shutil.rmtree(STATE, ignore_errors=True)
        for f in (CFG, CFG2):
            if f and os.path.exists(f):
                os.remove(f)
        if ALT["state"]:
            shutil.rmtree(ALT["state"], ignore_errors=True)


def main():
    global KEY, BASE
    procs, failed = [], 0
    only = [a for a in sys.argv[1:] if a.startswith("test_")]
    try:
        if REMOTE:
            KEY, BASE = os.environ["BRAIN_KEY"], os.environ["BRAIN_URL"].rstrip("/")
        else:
            procs = setup_local()
        for fn, remote in TESTS:
            if (REMOTE and not remote) or (only and fn.__name__ not in only):
                continue
            try:
                fn()
                print("PASS ", fn.__name__, flush=True)
            except Exception as e:
                failed += 1
                print("FAIL ", fn.__name__, type(e).__name__, str(e)[:500], "line", __import__('traceback').extract_tb(e.__traceback__)[-1].lineno, flush=True)
    finally:
        teardown(procs)
    print("failed:", failed)
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
