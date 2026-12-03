import { Button } from "@ui-sdk/react/button";
import { toast } from "@ui-sdk/react/toast";
import { useState } from "react";
import { api } from "../api";
import { Callout, Confirm, Empty, Load, PageTop, Tag, useApi, useShell } from "../ui";

interface SecretsView {
  secrets: { name: string; project: string | null; users: { name: string; suspended: boolean }[] }[];
  suspended: number;
  log: { at: string; who: string; action: string; name: string }[];
}

export function Secrets() {
  const { me } = useShell();
  const q = useApi<SecretsView>("secrets");
  const [asking, setAsking] = useState(false);
  return (
    <>
      <PageTop><b>Secrets</b></PageTop>
      <div className="content">
        <h1>Shared secrets</h1>
        <p className="sub">Names only. Values stay in Bitwarden and reach people only through <code>brain run</code>. Ask Claude to link, grant or revoke.</p>
        <Load q={q}>{(v) => (
          <>
            {v.suspended > 0 && (
              <Callout kind="warn">
                <div>{v.suspended} {v.suspended === 1 ? "grant is" : "grants are"} suspended after a restore.</div>
                {me.role === "owner" && <div style={{ marginTop: 8 }}><Button onClick={() => setAsking(true)}>Confirm all of them</Button></div>}
              </Callout>
            )}
            <div className="card">
              {v.secrets.length === 0 ? <Empty title="No shared secrets">The shared Bitwarden project is empty.</Empty> : (
                <div className="scroll"><table className="tbl">
                  <thead><tr><th>Secret</th><th>Project</th><th>May use it</th></tr></thead>
                  <tbody>{v.secrets.map((s) => (
                    <tr key={s.name}>
                      <td className="mono">{s.name}</td>
                      <td>{s.project ?? <span className="mut">not linked</span>}</td>
                      <td><div className="stats">{s.users.length === 0 ? <span className="mut">nobody</span> : s.users.map((u) => <Tag key={u.name} kind={u.suspended ? "warn" : ""}>{u.name}{u.suspended ? " (suspended)" : ""}</Tag>)}</div></td>
                    </tr>
                  ))}</tbody>
                </table></div>
              )}
            </div>
            <div className="group-h">Access log</div>
            <div className="card">
              {v.log.length === 0 ? <Empty title="Nothing yet" /> : (
                <div className="scroll"><table className="tbl">
                  <thead><tr><th>When</th><th>Who</th><th>What</th><th>Secret</th></tr></thead>
                  <tbody>{v.log.map((l, i) => <tr key={i}><td className="mono nw">{l.at}</td><td>{l.who}</td><td>{l.action}</td><td className="mono">{l.name}</td></tr>)}</tbody>
                </table></div>
              )}
            </div>
            <Confirm open={asking} onClose={() => setAsking(false)} title="Confirm all suspended grants?" label="Confirm all"
              action={async () => { await api.post("confirm-grants", {}); toast.success("Grants confirmed"); q.reload(); }}>
              Everybody listed as suspended may use their secrets again.
            </Confirm>
          </>
        )}</Load>
      </div>
    </>
  );
}
