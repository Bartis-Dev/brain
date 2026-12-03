import { Button } from "@ui-sdk/react/button";
import { FileText, History, ListChecks, Map as MapIcon, Paperclip } from "lucide-react";
import { Link } from "react-router";
import { Empty, Load, PageTop, send, useApi } from "../ui";

interface TrashView { entries: { kind: string; id: number; project: string | null; label: string; deleted_at: string }[]; texts: { entity: string; key: string }[] }

const ICON: Record<string, typeof FileText> = { notes: FileText, todos: ListChecks, roadmap_items: MapIcon, files: Paperclip };
const NAME: Record<string, string> = { notes: "note", todos: "todo", roadmap_items: "roadmap item", files: "file" };

export function Trash() {
  const q = useApi<TrashView>("trash");
  return (
    <>
      <PageTop><b>Trash</b></PageTop>
      <div className="content">
        <h1>Trash</h1>
        <p className="sub">Deleted entries are removed for good after 30 days.</p>
        <Load q={q}>{(v) => (
          <>
            <div className="card">
              {v.entries.length === 0 && <Empty title="The trash is empty" />}
              {v.entries.map((e) => {
                const Icon = ICON[e.kind] ?? FileText;
                return (
                  <div className="lrow" key={`${e.kind}-${e.id}`}>
                    <Icon size={15} aria-hidden="true" />
                    <Link to={`/entry/${e.kind}/${e.id}`} className="t">{e.label || "(empty)"}</Link>
                    <span className="mut hide-s">{NAME[e.kind]} · {e.project ?? "no project"}</span>
                    <span className="tm">{e.deleted_at}</span>
                    <Button onClick={async () => { if (await send("restore", { kind: e.kind, id: e.id }, "Restored")) q.reload(); }}>Restore</Button>
                  </div>
                );
              })}
            </div>
            <div className="group-h">History of rules, hooks and secret names</div>
            <div className="card">
              {v.texts.length === 0 && <Empty title="No history yet" />}
              {v.texts.map((t) => (
                <Link key={`${t.entity}/${t.key}`} to={`/history/${t.entity}/${encodeURIComponent(t.key)}`} className="lrow">
                  <History size={15} aria-hidden="true" /><span className="t">{t.key}</span><span className="tm">{t.entity}</span>
                </Link>
              ))}
            </div>
          </>
        )}</Load>
      </div>
    </>
  );
}
