import { Button } from "@ui-sdk/react/button";
import { Field, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@ui-sdk/react/select";
import { toast } from "@ui-sdk/react/toast";
import { useState } from "react";
import { api } from "../api";
import { Callout, Confirm, CopyBox, Empty, errorText, Load, PageTop, Tag, useApi } from "../ui";

interface KeysView { keys: { id: number; name: string; purpose: string; created_at: string; last_used_at: string | null; revoked_at: string | null }[]; purposes: string[] }

const WHAT: Record<string, string> = { knowledge: "knowledge: like a Claude connection", "rules-read": "rules-read: the session start hook", export: "export: full backup" };

export function Keys() {
  const q = useApi<KeysView>("keys");
  const [name, setName] = useState("");
  const [purpose, setPurpose] = useState("knowledge");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The new key lives in this state only until it is dismissed or the page is left.
  const [fresh, setFresh] = useState<string | null>(null);
  const [revoke, setRevoke] = useState<{ id: number; name: string; open: boolean } | null>(null);
  async function create(e: React.SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy || !name.trim()) return;
    setBusy(true); setError(null);
    try {
      const r = await api.post<{ key: string }>("new-key", { name: name.trim(), purpose });
      setFresh(r.key); setName("");
      toast.success("Key created");
      q.reload();
    } catch (err) { setError(errorText(err)); } finally { setBusy(false); }
  }
  return (
    <>
      <PageTop><b>Keys</b></PageTop>
      <div className="content">
        <h1>Keys</h1>
        <p className="sub">For scripts of the owner. Each key does exactly one thing. Claude apps sign in and need no key.</p>
        {fresh && (
          <Callout kind="warn">
            <div><b>Copy this key now into Bitwarden.</b> It is shown only this once, and brain stores only its hash.</div>
            <CopyBox value={fresh} />
            <div style={{ marginTop: 10 }}><Button onClick={() => setFresh(null)}>I have saved it</Button></div>
          </Callout>
        )}
        <Load q={q}>{(v) => (
          <>
            <div className="card">
              {v.keys.length === 0 ? <Empty title="No keys" /> : (
                <div className="scroll"><table className="tbl">
                  <thead><tr><th>Name</th><th>Purpose</th><th>Created</th><th>Last used</th><th /></tr></thead>
                  <tbody>{v.keys.map((k) => (
                    <tr key={k.id}>
                      <td>{k.name}</td><td><Tag>{k.purpose}</Tag></td><td className="mono nw">{k.created_at}</td><td className="mono nw">{k.last_used_at ?? "never"}</td>
                      <td className="r">{k.revoked_at ? <Tag kind="warn">revoked</Tag> : <Button data-variant="danger" onClick={() => setRevoke({ id: k.id, name: k.name, open: true })}>Revoke</Button>}</td>
                    </tr>
                  ))}</tbody>
                </table></div>
              )}
            </div>
            <div className="group-h">New key</div>
            <form className="card ws" onSubmit={create}>
              <Field><FieldLabel>Name</FieldLabel><Input value={name} maxLength={100} onChange={(e) => setName(e.target.value)} autoComplete="off" placeholder="nightly export" /></Field>
              <Field>
                <FieldLabel>Purpose</FieldLabel>
                <Select items={v.purposes.map((p) => ({ value: p, label: WHAT[p] ?? p }))} value={purpose} onValueChange={(p) => p && setPurpose(p)}>
                  <SelectTrigger aria-label="Purpose"><SelectValue /></SelectTrigger>
                  <SelectContent>{v.purposes.map((p) => <SelectItem key={p} value={p}>{WHAT[p] ?? p}</SelectItem>)}</SelectContent>
                </Select>
              </Field>
              {error && <Callout kind="bad">{error}</Callout>}
              <div><Button type="submit" data-variant="solid" disabled={busy || !name.trim()}>Create key</Button></div>
            </form>
            <Confirm open={!!revoke?.open} onClose={() => setRevoke((r) => r && { ...r, open: false })} title={`Revoke ${revoke?.name}?`} label="Revoke"
              action={async () => { await api.post("revoke-key", { id: revoke!.id }); toast.success("Key revoked"); q.reload(); }}>
              Scripts that use this key stop working at once. This cannot be undone.
            </Confirm>
          </>
        )}</Load>
      </div>
    </>
  );
}
