# offline restore check with sqlite: dump -> sql -> equal dump, history unchanged
import sqlite3, glob, json, sys, os
R=os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(R, "scripts"))
import restore
def fresh():
    d=sqlite3.connect(":memory:"); d.execute("pragma foreign_keys=on")
    for f in sorted(glob.glob(os.path.join(R, "worker", "migrations", "*.sql"))): d.executescript(open(f,encoding="utf-8").read())
    return d
def dump(d):
    d.row_factory=sqlite3.Row
    return {"exported_at":"2026-12-01 00:00:00","tables":{t:[dict(r) for r in d.execute(f"select * from {t} order by rowid")] for t in restore.ORDER},"secrets":None}
a=fresh()
a.executescript("insert into projects(slug,name) values('p','It''s'); insert into users(name,role) values('x','member'); insert into user_projects values(2,'p','read');")
a.execute("insert into notes(project,key,title,body) values('p','k','t',?)",("ä'\n;--"*30000,))
a.execute("update notes set body=body||'x', updated_by=2 where key='k'")
a.execute("insert into todos(project,text) values('p',?)", ("a" + chr(0) + "b",))
d=dump(a); sql=restore.brain_sql(json.loads(json.dumps(d)))
assert all(len(s.encode())<=90000 for s in sql), max(len(s.encode()) for s in sql)
b=fresh()
for s in sql: b.execute(s)
e=dump(b); 
assert [u["removed_at"] for u in e["tables"]["users"]] == [None, "2026-12-01 00:00:00"], "a member came back unlocked"
for u in d["tables"]["users"][1:]: u["removed_at"] = "2026-12-01 00:00:00"
for t in restore.ORDER: assert d["tables"][t]==e["tables"][t], t
d["tables"]["work_state"].append({"project":"p","doing":"leak-ws"}); d["tables"]["projects"][0]["purpose"]="leak-pr"
d["tables"]["purges"]+=[{"entity":"history:work_state","entity_key":"p","at":"2026-12-02 00:00:00"},{"entity":"history:projects","entity_key":"p","at":"2026-12-02 00:00:00"}]
assert "leak-" not in "\n".join(restore.brain_sql(d))
d["tables"]["purges"].append({"entity":"notes","entity_key":"2","at":"2026-12-02 00:00:00"})
s="\n".join(restore.brain_sql(d)); assert "ä''" not in s
g=restore.secrets_sql({"secrets":{"grants":[{"user_id":1,"secret_id":"a","granted_by":1,"at":"x","suspended":0}]}})
assert g[0].endswith("'x', 1);"), g
print("restore ok", len(sql))
