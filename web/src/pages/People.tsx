import { Button } from "@ui-sdk/react/button";
import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@ui-sdk/react/dialog";
import { Field, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@ui-sdk/react/select";
import { toast } from "@ui-sdk/react/toast";
import { Pencil, Plus, ShieldAlert, UserMinus } from "lucide-react";
import { useState } from "react";
import { api } from "../api";
import { Callout, Confirm, Empty, errorText, Load, PageTop, send, Tag, useApi, useShell } from "../ui";

type Access = "read" | "write";
interface Person { id: number; name: string; role: "owner" | "admin" | "member"; mails: string[]; signed_in_with: string[]; projects: { project: string; access: Access }[]; editable: boolean }
interface PeopleView { people: Person[]; locked: { id: number; name: string; role: string; mails: string }[]; projects: { slug: string; name: string }[]; roles: string[]; connect: string }
interface Result { summary: string; warning?: string; rotate_these_secrets: string[] }

const LEVELS = [{ value: "none", label: "No access" }, { value: "read", label: "Read" }, { value: "write", label: "Read and write" }];

/** One form for inviting and changing: the same fields, the same access rows. */
function PersonForm({ view, person, onDone, onResult }: { view: PeopleView; person?: Person; onDone: () => void; onResult: (r: Result, mail: string, invited: boolean) => void }) {
  const [mail, setMail] = useState(person?.mails[0] ?? "");
  const [name, setName] = useState(person?.name ?? "");
  const [role, setRole] = useState(person?.role === "admin" ? "admin" : "member");
  const [access, setAccess] = useState<Record<string, string>>(() => Object.fromEntries((person?.projects ?? []).map((p) => [p.project, p.access])));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit(e: React.SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    setBusy(true); setError(null);
    const body: Record<string, string> = { mail: mail.trim(), name: name.trim(), role };
    if (role !== "admin") for (const [slug, a] of Object.entries(access)) if (a === "read" || a === "write") body[`p:${slug}`] = a;
    try {
      const r = await api.post<Result>(person ? "person" : "invite", body);
      onResult(r, body.mail, !person);
      onDone();
    } catch (err) { setError(errorText(err)); } finally { setBusy(false); }
  }
  return (
    <form onSubmit={submit} className="stackf">
      {!person && <Field><FieldLabel>Mail</FieldLabel><Input type="email" required value={mail} onChange={(e) => setMail(e.target.value)} autoComplete="off" placeholder="name@example.com" /></Field>}
      <Field><FieldLabel>Name</FieldLabel><Input value={name} maxLength={100} onChange={(e) => setName(e.target.value)} autoComplete="off" /></Field>
      {view.roles.length > 1 ? (
        <Field>
          <FieldLabel>Role</FieldLabel>
          <Select items={view.roles.map((r) => ({ value: r, label: r }))} value={role} onValueChange={(v) => v && setRole(v)}>
            <SelectTrigger aria-label="Role"><SelectValue /></SelectTrigger>
            <SelectContent>{view.roles.map((r) => <SelectItem key={r} value={r}>{r}</SelectItem>)}</SelectContent>
          </Select>
        </Field>
      ) : null}
      {role === "admin" ? <Callout>Admins see and change every project.</Callout> : (
        <div>
          <div className="lbl">Project access</div>
          {view.projects.length === 0 && <p className="mut">There are no projects yet.</p>}
          <div className="access">
            {view.projects.map((p) => (
              <div className="arow2" key={p.slug}>
                <span>{p.name}</span>
                <Select items={LEVELS} value={access[p.slug] ?? "none"} onValueChange={(v) => v && setAccess((a) => ({ ...a, [p.slug]: v }))}>
                  <SelectTrigger aria-label={`Access to ${p.name}`} style={{ minWidth: 150 }}><SelectValue /></SelectTrigger>
                  <SelectContent>{LEVELS.map((l) => <SelectItem key={l.value} value={l.value}>{l.label}</SelectItem>)}</SelectContent>
                </Select>
              </div>
            ))}
          </div>
        </div>
      )}
      {error && <Callout kind="bad">{error}</Callout>}
      <div className="dlg-actions">
        <DialogClose render={<Button type="button" />}>Cancel</DialogClose>
        <Button type="submit" data-variant="solid" disabled={busy || (!person && !mail.trim())}>{person ? "Save" : "Invite"}</Button>
      </div>
    </form>
  );
}

export function People() {
  const { me } = useShell();
  const q = useApi<PeopleView>("people");
  const [editing, setEditing] = useState<Person | "new" | null>(null);
  const [asking, setAsking] = useState<{ what: "remove" | "reset" | "drop"; mail: string; name: string; id?: number; open: boolean } | null>(null);
  const [notice, setNotice] = useState<{ title: string; r: Result; hint?: string } | null>(null);
  const owner = me.role === "owner";
  const show = (title: string, r: Result, hint?: string) => { setNotice({ title, r, hint }); toast.success(title); q.reload(); };
  return (
    <>
      <PageTop><b>People</b><span className="sp" />{q.data && <Button data-variant="solid" onClick={() => setEditing("new")}><Plus size={14} />Invite</Button>}</PageTop>
      <div className="content">
        <h1>People</h1>
        <p className="sub">Who can sign in to this brain and what they may see. Changes apply at once.</p>
        {notice && (
          <div role="status">
            <Callout><b>{notice.title}.</b> {notice.r.summary}{notice.hint && <div style={{ marginTop: 4, color: "var(--muted)" }}>{notice.hint}</div>}</Callout>
            {notice.r.warning && <Callout kind="warn">{notice.r.warning}</Callout>}
            {notice.r.rotate_these_secrets.length > 0 && <Callout kind="bad"><b>Rotate these secrets.</b> This person has fetched these values: {notice.r.rotate_these_secrets.join(", ")}</Callout>}
          </div>
        )}
        <Load q={q}>{(v) => (
          <>
            {v.locked.map((p) => (
              <Callout kind="warn" key={p.id}>
                <div><b>{p.name}</b> <span className="mono">{p.role}, locked</span></div>
                <div>{p.mails} came back with a restored backup and cannot sign in until you decide.</div>
                <div className="filters" style={{ margin: "8px 0 0" }}>
                  <Button onClick={async () => { if (await send("unlock-person", { id: p.id }, `${p.name} can sign in again`)) q.reload(); }}>Let back in</Button>
                  <Button data-variant="danger" onClick={() => setAsking({ what: "drop", mail: p.mails, name: p.name, id: p.id, open: true })}>Remove</Button>
                </div>
              </Callout>
            ))}
            <div className="card">
              {v.people.length === 0 && <Empty title="Nobody here yet" />}
              {v.people.map((p) => (
                <div className="prow" key={p.id}>
                  <div className="av" aria-hidden="true">{p.name.slice(0, 1).toUpperCase()}</div>
                  <div className="pmain">
                    <div className="pname"><b>{p.name}</b><Tag kind={p.role === "member" ? "" : "acc"}>{p.role}</Tag></div>
                    <div className="mut">{p.mails.join(", ")}</div>
                    {p.signed_in_with.length > 0 && <div className="stats"><span className="mut">Signed in with</span>{p.signed_in_with.map((n) => <Tag key={n}>{n}</Tag>)}</div>}
                    <div className="stats">
                      {p.role !== "member" ? <Tag>every project</Tag>
                        : p.projects.length === 0 ? <span className="mut">No project access</span>
                          : p.projects.map((a) => <Tag key={a.project} kind={a.access === "write" ? "ok" : ""}>{a.project} · {a.access}</Tag>)}
                    </div>
                    {p.role === "owner" && <div className="mut" style={{ marginTop: 6 }}>The owner's mails are set in the deployment config.</div>}
                  </div>
                  <div className="pacts">
                    {p.editable && <Button onClick={() => setEditing(p)}><Pencil size={14} />Change</Button>}
                    {owner && p.role !== "owner" && <Button onClick={() => setAsking({ what: "reset", mail: p.mails[0], name: p.name, open: true })}><ShieldAlert size={14} />Reset sign-in</Button>}
                    {p.editable && <Button data-variant="danger" onClick={() => setAsking({ what: "remove", mail: p.mails[0], name: p.name, open: true })}><UserMinus size={14} />Remove</Button>}
                  </div>
                </div>
              ))}
            </div>
            <p className="sub" style={{ marginTop: 14 }}>brain sends no mail. Tell new people to add <code>{v.connect}</code> as a connector and to sign in with their address.</p>

            <Dialog open={editing !== null} onOpenChange={(o) => !o && setEditing(null)}>
              <DialogBackdrop />
              <DialogContent style={{ width: "min(520px, calc(100vw - 24px))", maxHeight: "calc(100dvh - 24px)", overflowY: "auto" }}>
                <DialogTitle>{editing === "new" ? "Invite someone" : `Change ${editing?.name}`}</DialogTitle>
                <DialogDescription>{editing === "new" ? "They can sign in with this address right away." : editing?.mails.join(", ")}</DialogDescription>
                {editing && <PersonForm key={editing === "new" ? "new" : editing.id} view={v} person={editing === "new" ? undefined : editing} onDone={() => setEditing(null)}
                  onResult={(r, mail, invited) => show(invited ? "Invited" : "Changed", r, invited ? `Tell ${mail} to add ${v.connect} as a connector and to sign in with this address.` : undefined)} />}
              </DialogContent>
            </Dialog>

            <Confirm open={asking?.what === "remove" && asking.open} onClose={() => setAsking((a) => a && { ...a, open: false })} title={`Remove ${asking?.name}?`} label="Remove"
              action={async () => { show("Removed", await api.post<Result>("remove-person", { mail: asking!.mail })); }}>
              {asking?.name} loses access to this brain at once.
            </Confirm>
            <Confirm open={asking?.what === "reset" && asking.open} onClose={() => setAsking((a) => a && { ...a, open: false })} title={`Reset sign-in of ${asking?.name}?`} label="Reset sign-in"
              action={async () => { show("Reset", await api.post<Result>("reset-sign-in", { mail: asking!.mail })); }}>
              {asking?.name} is signed out everywhere and has to sign in again.
            </Confirm>
            <Confirm open={asking?.what === "drop" && asking.open} onClose={() => setAsking((a) => a && { ...a, open: false })} title={`Remove ${asking?.name} for good?`} label="Remove"
              action={async () => { const r = await api.post<Omit<Result, "summary">>("drop-person", { id: asking!.id }); show("Removed", { summary: `${asking!.name} is removed for good.`, ...r }); }}>
              {asking?.name} stays locked out and loses all project access.
            </Confirm>
          </>
        )}</Load>
      </div>
    </>
  );
}
