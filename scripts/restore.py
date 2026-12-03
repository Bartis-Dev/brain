"""Turn a brain export into SQL for a fresh deployment (Python stdlib only).

  python -I restore.py <dump.json> <outdir>

Writes brain.sql and secrets.sql. Both need an EMPTY database with all migrations applied:
  wrangler d1 execute <database> --remote --file <outdir>/brain.sql      (config of worker/)
  wrangler d1 execute <database> --remote --file <outdir>/secrets.sql    (config of secrets/, if you use secrets)
Afterwards everybody signs in again, keys must be created again, and all secret grants are suspended
until the owner confirms them in the web UI. Files are separate, see docs/backup.md.
"""
import json
import os
import re
import sys

# Parents before children, because of the foreign keys.
ORDER = ["users", "user_mails", "sign_ins", "projects", "user_projects", "roadmap_items", "todos", "notes", "rules", "hooks",
         "secret_index", "work_state", "files", "audit", "purges", "history"]
SECRETS = ["links", "grants", "log"]
NAME = re.compile(r"^[a-z_0-9]+$")
MAX = 90_000  # D1 takes at most 100 KB per statement


def lit(v):
    if v is None:
        return "NULL"
    if isinstance(v, (int, float)) and not isinstance(v, bool):
        return repr(v)
    if not isinstance(v, str):
        raise ValueError(f"unexpected value of type {type(v).__name__}")
    if "\x00" in v:
        return f"CAST(X'{v.encode().hex()}' AS TEXT)"
    return "'" + v.replace("'", "''") + "'"


def pieces(s, size):
    """Split text into parts whose UTF-8 encoding, with doubled quotes, stays below size."""
    out, cur, n = [], [], 0
    for c in s:
        k = 2 if c == "'" else len(c.encode())
        if n + k > size:
            out.append("".join(cur))
            cur, n = [], 0
        cur.append(c)
        n += k
    return out + ["".join(cur)]


def insert(table, row, pk):
    """One INSERT; a text that would make it too long is appended in further statements."""
    cols = list(row)
    if not all(NAME.match(c) for c in [table, *cols]):
        raise ValueError("unexpected table or column name")
    long = {c: pieces(v, 40_000) for c, v in row.items() if isinstance(v, str) and len(v.encode()) > 20_000}
    first = [lit(long[c][0]) if c in long else lit(row[c]) for c in cols]
    out = [f"INSERT INTO {table} ({', '.join(cols)}) VALUES ({', '.join(first)});"]
    where = " AND ".join(f"{k} IS {lit(row[k])}" for k in pk)
    for c, ps in long.items():
        out += [f"UPDATE {table} SET {c} = {c} || {lit(p)} WHERE {where};" for p in ps[1:]]
    if any(len(s.encode()) > MAX for s in out):
        raise ValueError(f"a row of {table} is too large to restore")
    return out


PK = {"users": ["id"], "user_mails": ["mail"], "sign_ins": ["mail", "iss"], "projects": ["slug"], "user_projects": ["user_id", "project"],
      "rules": ["key"], "hooks": ["key"], "secret_index": ["key"], "work_state": ["project"], "purges": ["entity", "entity_key"],
      "links": ["secret_id"], "grants": ["user_id", "secret_id"]}


def brain_sql(dump):
    t = dump["tables"]
    unknown = set(t) - set(ORDER)
    if unknown:
        raise ValueError(f"unknown tables in the dump: {unknown}; use the restore script of the version that wrote it")
    gone = {(p["entity"], str(p["entity_key"])) for p in t.get("purges", []) if p["at"] >= dump["exported_at"]}
    # Rows the migrations create themselves, and what the appended texts add to the history, are removed again.
    texts = {(e[8:], k) for e, k in gone if e.startswith("history:")}
    out = ["DELETE FROM notes;", "DELETE FROM users;", "DELETE FROM history;"]
    for table in ORDER:
        if table == "history":
            out.append("DELETE FROM history;")
        for row in t.get(table, []):
            if (table, str(row.get("id"))) in gone or (table == "history" and (row["entity"], str(row["entity_key"])) in gone):
                continue
            key = str(row.get(PK.get(table, ["id"])[0]))
            if table == "history" and (row["entity"], str(row["entity_key"])) in texts:
                continue
            if (table, key) in texts:
                if table != "projects":
                    continue
                row = {**row, "purpose": "", "stack": "", "paths": "", "links": ""}
            if table == "users" and row["role"] != "owner" and not row["removed_at"]:
                row = {**row, "removed_at": dump["exported_at"]}  # whoever was removed after this dump must not come back by itself
            out += insert(table, row, PK.get(table, ["id"]))
    return out


def secrets_sql(dump):
    s = dump.get("secrets") or {}
    out = []
    for table in SECRETS:
        for row in s.get(table, []):
            if table == "grants":
                row = {**row, "suspended": 1}  # nothing that was revoked after this export comes back by itself
            out += insert(table, row, PK.get(table, ["id"]))
    return out


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    with open(sys.argv[1], encoding="utf-8") as f:
        d = json.load(f)
    os.makedirs(sys.argv[2], exist_ok=True)
    for name, sql in (("brain.sql", brain_sql(d)), ("secrets.sql", secrets_sql(d))):
        with open(os.path.join(sys.argv[2], name), "w", encoding="utf-8", newline="\n") as f:
            f.write("\n".join(sql) + "\n")
        print(name, len(sql), "statements")
