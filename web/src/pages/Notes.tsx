import { FileText } from "lucide-react";
import { Link, useSearchParams } from "react-router";
import { ago } from "../lib";
import { Empty, ListFilters, Load, PageTop, Tag, useApi } from "../ui";

interface NoteRow { id: number; key: string; title: string; tags: string; archived: number; project: string | null; project_name: string | null; updated_at: string }

export function Notes() {
  const [params, setParams] = useSearchParams();
  const project = params.get("project") ?? "", text = params.get("q") ?? "";
  const set = (k: string, v: string) => setParams((p) => { if (v) p.set(k, v); else p.delete(k); return p; }, { replace: true });
  const q = useApi<{ notes: NoteRow[] }>(`notes${project ? `?project=${encodeURIComponent(project)}` : ""}`);
  return (
    <>
      <PageTop><b>Notes</b></PageTop>
      <div className="content">
        <h1>Notes</h1>
        <p className="sub">Decisions, gotchas and background that Claude keeps for you.</p>
        <ListFilters project={project} onProject={(v) => set("project", v)} text={text} onText={(v) => set("q", v)} placeholder="Filter notes" />
        <Load q={q}>{({ notes }) => {
          const f = text.trim().toLowerCase();
          const shown = notes.filter((n) => !f || `${n.title} ${n.key} ${n.tags}`.toLowerCase().includes(f));
          return (
            <div className="card">
              {shown.length === 0 && <Empty title={notes.length ? "No note matches" : "No notes yet"}>{notes.length ? "Try another word." : "Claude saves notes with note_save."}</Empty>}
              {shown.map((n) => (
                <Link key={n.id} to={`/entry/notes/${n.id}`} className="lrow">
                  <FileText size={15} aria-hidden="true" />
                  <span className="t">{n.title}</span>
                  {n.archived ? <Tag>archived</Tag> : null}
                  <span className="mut hide-s">{n.project_name ?? "No project"}</span>
                  <span className="tm">{n.key} · {ago(n.updated_at)}</span>
                </Link>
              ))}
            </div>
          );
        }}</Load>
      </div>
    </>
  );
}
