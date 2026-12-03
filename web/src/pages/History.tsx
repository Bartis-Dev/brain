import { Button } from "@ui-sdk/react/button";
import { toast } from "@ui-sdk/react/toast";
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { api } from "../api";
import { agoFull } from "../lib";
import { Callout, Confirm, Empty, Load, PageTop, useApi } from "../ui";

interface HistoryView { entity: string; key: string; text: boolean; can_revert: boolean; can_purge: boolean; rows: { id: number; at: string; who: string; state: unknown }[] }

const KINDS = ["notes", "todos", "roadmap_items", "files"];

export function HistoryPage() {
  const { entity = "", key = "" } = useParams();
  const nav = useNavigate();
  const q = useApi<HistoryView>(`history/${entity}/${encodeURIComponent(key)}`);
  const [revert, setRevert] = useState<number | null>(null);
  const [purge, setPurge] = useState(false);
  const back = KINDS.includes(entity) ? `/entry/${entity}/${key}` : entity === "projects" || entity === "work_state" ? `/projects/${key}` : "/trash";
  return (
    <>
      <PageTop><Link to={back}>Back</Link><span>/</span><b>History</b></PageTop>
      <div className="content">
        <div className="eyebrow">{entity} · {key}</div>
        <h1>History</h1>
        <p className="sub">Each entry is the state before a change, newest first.</p>
        <Load q={q}>{(h) => (
          <>
            <div className="card">
              {h.rows.length === 0 && <Empty title="Never changed" />}
              {h.rows.map((r) => (
                <div className="hrow" key={r.id}>
                  <div className="hhead">
                    <span><b>{r.who}</b> <span className="mut">{r.at} UTC · {agoFull(r.at)}</span></span>
                    {h.can_revert && <Button onClick={() => setRevert(r.id)}>Go back to this state</Button>}
                  </div>
                  <pre className="body-pre">{JSON.stringify(r.state, null, 2)}</pre>
                </div>
              ))}
            </div>
            {h.can_purge && (
              <>
                <div className="group-h">Purge the history</div>
                <div className="card ws">
                  <p>Forgets all older states, also in the backups. Change the current text first, if the secret is still in it.</p>
                  <div><Button data-variant="danger" onClick={() => setPurge(true)}>Purge for good</Button></div>
                </div>
              </>
            )}
            <Confirm open={revert !== null} onClose={() => setRevert(null)} title="Go back to this state?" label="Go back"
              action={async () => { await api.post("revert", { id: revert }); toast.success("The old state is current again"); q.reload(); }}>
              <Callout>Nothing is lost: the state before is added to this history.</Callout>
            </Confirm>
            <Confirm open={purge} onClose={() => setPurge(false)} title="Purge the history?" label="Purge for good" typed="PURGE"
              action={async (word) => { await api.post("purge-history", { entity: h.entity, key: h.key, sure: word }); toast.success("History purged"); nav(back); }}>
              All older states of this text are removed from brain and the backups. This cannot be undone.
            </Confirm>
          </>
        )}</Load>
      </div>
    </>
  );
}
