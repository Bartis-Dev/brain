import { Button } from "@ui-sdk/react/button";
import { toast } from "@ui-sdk/react/toast";
import { History, RotateCcw, Trash2 } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { api } from "../api";
import { Callout, Confirm, Load, PageTop, send, Tag, useApi, useShell } from "../ui";

interface EntryView { kind: string; id: number; title: string | null; body: string | null; deleted: boolean; writes: boolean; fields: Record<string, string | number> }

const LABEL: Record<string, string> = { notes: "Note", todos: "Todo", roadmap_items: "Roadmap item", files: "File" };
const LIST: Record<string, [string, string]> = { notes: ["/notes", "Notes"], todos: ["/todos", "Todos"], roadmap_items: ["/roadmaps", "Roadmaps"], files: ["/files", "Files"] };

export function Entry() {
  const { kind = "", id = "" } = useParams();
  const { me } = useShell();
  const nav = useNavigate();
  const q = useApi<EntryView>(`entry/${kind}/${id}`);
  const [asking, setAsking] = useState<"delete" | "purge" | null>(null);
  const owner = me.role === "owner";
  const [listTo, listName] = LIST[kind] ?? ["/projects", "Projects"];
  return (
    <>
      <PageTop><Link to={listTo}>{listName}</Link><span>/</span><b>{q.data?.title || LABEL[kind] || "Entry"}</b></PageTop>
      <div className="content">
        <Load q={q}>{(e) => (
          <>
            <div className="eyebrow">{LABEL[e.kind] ?? e.kind}</div>
            <h1>{e.title || "(empty)"} {e.deleted && <Tag kind="warn">deleted</Tag>}</h1>
            <div className="filters" style={{ marginTop: 18 }}>
              {e.writes && !e.deleted && <Button onClick={() => setAsking("delete")}><Trash2 size={14} />Delete</Button>}
              {owner && e.deleted && (
                <Button data-variant="solid" onClick={async () => { if (await send("restore", { kind: e.kind, id: e.id }, "Restored")) q.reload(); }}><RotateCcw size={14} />Restore</Button>
              )}
              <Link to={`/history/${e.kind}/${e.id}`} className="btn-link"><History size={14} />History</Link>
            </div>
            {e.deleted && <Callout kind="warn">This entry is in the trash. It is removed for good after 30 days.</Callout>}
            <div className="card">
              <dl className="fields">
                {Object.entries(e.fields).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{String(v)}</dd></div>)}
              </dl>
            </div>
            {e.body && <><div className="group-h">Body</div><div className="card"><pre className="body-pre">{e.body}</pre></div></>}

            {owner && (
              <>
                <div className="group-h">Purge</div>
                <div className="card ws">
                  <p>Removes this entry and its whole history from brain and its backups, for example because a secret slipped in. Copies made with <code>brain export</code> and Cloudflare's D1 time travel (up to 30 days) are not reached.</p>
                  <div><Button data-variant="danger" onClick={() => setAsking("purge")}>Purge for good</Button></div>
                </div>
              </>
            )}

            <Confirm open={asking === "delete"} onClose={() => setAsking(null)} title="Delete this entry?" label="Delete"
              action={async () => {
                const r = await api.post<{ project: string | null }>("delete", { kind: e.kind, id: e.id });
                toast.success("Moved to the trash");
                nav(r.project ? `/projects/${r.project}` : listTo);
              }}>
              <b>{e.title || "(empty)"}</b> moves to the trash. The owner can restore it for 30 days.
            </Confirm>
            <Confirm open={asking === "purge"} onClose={() => setAsking(null)} title="Purge for good?" label="Purge for good" typed="PURGE"
              action={async (word) => {
                await api.post("purge", { kind: e.kind, id: e.id, sure: word });
                toast.success("Purged");
                nav("/");
              }}>
              The entry and its whole history are removed from brain and the backups. This cannot be undone.
            </Confirm>
          </>
        )}</Load>
      </div>
    </>
  );
}
