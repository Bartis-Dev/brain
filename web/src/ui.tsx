import { AlertDialog, AlertDialogBackdrop, AlertDialogClose, AlertDialogContent, AlertDialogDescription, AlertDialogTitle } from "@ui-sdk/react/alert-dialog";
import { Button } from "@ui-sdk/react/button";
import { Checkbox, CheckboxIndicator } from "@ui-sdk/react/checkbox";
import { Field, FieldLabel } from "@ui-sdk/react/field";
import { Input, InputClear, InputGroup } from "@ui-sdk/react/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@ui-sdk/react/select";
import { toast } from "@ui-sdk/react/toast";
import { AlertTriangle, Check, CircleSlash, Copy, Plus, RotateCcw } from "lucide-react";
import { createContext, type Dispatch, type ReactNode, type SetStateAction, useContext, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api, ApiError, type Me, type ProjectRow, type Todo } from "./api";

/** What the shell gives every page. */
export const ShellContext = createContext<{ me: Me; slot: HTMLElement | null; openConnect: () => void }>(null!);
export const useShell = () => useContext(ShellContext);

/** Content for the top bar (breadcrumb, actions) rendered by a page. */
export function PageTop({ children }: { children: ReactNode }) {
  const { slot } = useShell();
  return slot ? createPortal(children, slot) : null;
}

export const errorText = (e: unknown) => (e instanceof ApiError ? e.message : "Something went wrong. Check the connection and try again.");

/** GET with abort. `slow` turns true after 400 ms without an answer: only then a skeleton is worth showing. */
export function useApi<T>(path: string | null) {
  const [state, set] = useState<{ path: string; data: T | null; error: string | null }>({ path: "", data: null, error: null });
  const [slow, setSlow] = useState(false);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (path === null) return;
    const ac = new AbortController();
    setSlow(false);
    const timer = setTimeout(() => setSlow(true), 400);
    api.get<T>(path, ac.signal)
      .then((data) => set({ path, data, error: null }))
      // A failed reload of the view already shown keeps it; the caller reports the failure.
      .catch((e) => { if (!ac.signal.aborted) set((s) => (s.path === path && s.data !== null ? s : { path, data: null, error: errorText(e) })); })
      .finally(() => clearTimeout(timer));
    return () => { ac.abort(); clearTimeout(timer); };
  }, [path, tick]);
  const mine = state.path === path;
  const setData: Dispatch<SetStateAction<T | null>> = (v) =>
    set((s) => ({ ...s, data: typeof v === "function" ? (v as (x: T | null) => T | null)(s.data) : v }));
  return { data: mine ? state.data : null, error: mine ? state.error : null, slow, setData, reload: () => setTick((n) => n + 1) };
}

export function Skeleton({ rows = 4 }: { rows?: number }) {
  return (
    <div className="card" role="status" aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} style={{ padding: "14px 20px", borderBottom: i < rows - 1 ? "1px solid var(--line2)" : 0 }}>
          <div className="skel" style={{ height: 14, width: `${60 + ((i * 17) % 30)}%` }} />
          <div className="skel" style={{ height: 12, width: `${35 + ((i * 23) % 30)}%`, marginTop: 8 }} />
        </div>
      ))}
    </div>
  );
}

/** Error as a callout, nothing for the first 400 ms, then a skeleton, then the page. */
export function Load<T>({ q, skeleton = <Skeleton />, children }: { q: ReturnType<typeof useApi<T>>; skeleton?: ReactNode; children: (data: T) => ReactNode }) {
  if (q.error) return <Callout kind="bad">{q.error}</Callout>;
  if (!q.data) return q.slow ? skeleton : null;
  return children(q.data);
}

export function Callout({ kind = "info", children }: { kind?: "info" | "warn" | "bad"; children: ReactNode }) {
  return <div className={`callout ${kind === "info" ? "" : kind}`} role={kind === "bad" ? "alert" : "status"}><AlertTriangle size={16} aria-hidden="true" /><div>{children}</div></div>;
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return <div className="empty"><b>{title}</b>{children}</div>;
}

export const Tag = ({ kind = "", children }: { kind?: "" | "ok" | "warn" | "acc"; children: ReactNode }) => <span className={`tag ${kind}`}>{children}</span>;

export function StatusTag({ status }: { status: string }) {
  return <Tag kind={status === "active" ? "ok" : status === "paused" ? "warn" : ""}>{status === "active" && <span className="dot" />}{status}</Tag>;
}

/** Optimistic todo changes: the list updates at once and goes back if the server says no. */
export function useTodoChange<T extends Todo>(list: T[] | undefined, setList: (l: T[]) => void, keep: (t: T) => boolean = () => true, reload?: () => void) {
  const latest = useRef(list);
  latest.current = list;
  // After a failure the server's state is fetched once all changes in flight have settled. A change that started
  // within a few seconds of such a reload fetches again when it succeeds, because the reload's answer may predate it.
  const flight = useRef({ n: 0, failed: false, until: 0 });
  const settle = (failed: boolean, nearReload: boolean) => {
    const f = flight.current;
    f.n -= 1;
    f.failed ||= failed;
    if (f.n === 0 && (f.failed || nearReload) && reload) { f.failed = false; f.until = Date.now() + 5000; reload(); }
  };
  return async (id: number, patch: { status?: Todo["status"]; text?: string }) => {
    const before = latest.current;
    if (!before) return;
    const next = before.map((t) => (t.id === id ? { ...t, ...patch } : t)).filter(keep);
    latest.current = next;
    setList(next);
    flight.current.n += 1;
    const nearReload = Date.now() < flight.current.until;
    try {
      await api.post(`todos/${id}`, patch);
      settle(false, nearReload);
    } catch (e) {
      settle(true, nearReload);
      if (!reload) {
        const old = before.find((t) => t.id === id)!;
        const cur = latest.current ?? [];
        if (cur.some((t) => t.id === id)) { latest.current = cur.map((t) => (t.id === id ? old : t)); setList(latest.current); }
      }
      toast.error("Could not change the todo", { description: errorText(e) });
    }
  };
}

export function TodoRow({ todo, meta, writable, onChange }: { todo: Todo; meta?: ReactNode; writable: boolean; onChange: (id: number, patch: { status?: Todo["status"]; text?: string }) => void }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(todo.text);
  const settled = useRef(false);
  const finish = (save: boolean) => {
    if (settled.current) return;
    settled.current = true;
    setEditing(false);
    const t = text.trim();
    if (save && t && t !== todo.text) onChange(todo.id, { text: t });
    else setText(todo.text);
  };
  return (
    <div className={`trow ${todo.status}`}>
      <Checkbox checked={todo.status === "done"} disabled={!writable} aria-label={`Done: ${todo.text}`}
        onCheckedChange={(v) => onChange(todo.id, { status: v ? "done" : "open" })}>
        <CheckboxIndicator><Check aria-hidden="true" /></CheckboxIndicator>
      </Checkbox>
      <div className="body">
        {editing ? (
          <Input autoFocus value={text} aria-label="Todo text" maxLength={2000} onChange={(e) => setText(e.target.value)} onBlur={() => finish(true)}
            onKeyDown={(e) => { if (e.key === "Enter") finish(true); if (e.key === "Escape") finish(false); }} />
        ) : (
          <button type="button" className="x-btn x" disabled={!writable} title={writable ? "Click to edit" : undefined}
            onClick={() => { settled.current = false; setText(todo.text); setEditing(true); }}>{todo.text}</button>
        )}
        {meta && <div className="m">{meta}</div>}
      </div>
      {writable && (
        <div className="acts">
          {todo.status === "open" && <button type="button" className="icon-btn" aria-label="Drop todo" title="Drop" onClick={() => onChange(todo.id, { status: "dropped" })}><CircleSlash size={15} /></button>}
          {todo.status !== "open" && <button type="button" className="icon-btn" aria-label="Reopen todo" title="Reopen" onClick={() => onChange(todo.id, { status: "open" })}><RotateCcw size={15} /></button>}
        </div>
      )}
    </div>
  );
}

/** Add form. With `project` the todo goes there; without it, a project select. */
export function AddTodoForm({ projects, project, canNone, onAdded }: { projects?: { slug: string; name: string; writable: boolean }[]; project?: string | null; canNone?: boolean; onAdded: () => void }) {
  const writable = (projects ?? []).filter((p) => p.writable);
  const [text, setText] = useState("");
  const [sel, setSel] = useState<string>(project ?? writable[0]?.slug ?? "-");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const items = [...(canNone ? [{ value: "-", label: "No project" }] : []), ...writable.map((p) => ({ value: p.slug, label: p.name }))];
  async function submit(e: React.SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!text.trim() || busy) return;
    setBusy(true); setError(null);
    try {
      await api.post("todos", { text: text.trim(), project: project === undefined ? sel : (project ?? "-") });
      setText("");
      toast.success("Todo added");
      onAdded();
    } catch (err) { setError(errorText(err)); } finally { setBusy(false); }
  }
  return (
    <form onSubmit={submit} className="addform" style={project !== undefined ? { padding: 0, border: 0 } : undefined}>
      <Input value={text} onChange={(e) => setText(e.target.value)} placeholder="What needs doing?" aria-label="New todo" maxLength={2000} />
      {project === undefined && (
        <Select items={items} value={sel} onValueChange={(v) => v && setSel(v)}>
          <SelectTrigger aria-label="Project" style={{ minWidth: 160 }}><SelectValue /></SelectTrigger>
          <SelectContent>{items.map((i) => <SelectItem key={i.value} value={i.value}>{i.label}</SelectItem>)}</SelectContent>
        </Select>
      )}
      <Button type="submit" data-variant="solid" disabled={!text.trim() || busy}><Plus size={15} />Add</Button>
      {error && <div style={{ flexBasis: "100%" }}><Callout kind="bad">{error}</Callout></div>}
    </form>
  );
}


/** A change that is not a form: runs it, shows `success` as a toast or the API text as an error toast. Null when it failed. */
export async function send<T = { ok: true }>(path: string, body: unknown, success?: string): Promise<T | null> {
  try {
    const r = await api.post<T>(path, body);
    if (success) toast.success(success);
    return r;
  } catch (e) {
    toast.error("Could not do that", { description: errorText(e) });
    return null;
  }
}

/**
 * Asks before something that cannot be undone. With `typed` the person must type that word first (PURGE).
 * An error from `action` stays in the dialog, so nothing is lost when the server says no.
 */
export function Confirm({ open, onClose, title, children, label, typed, action }: {
  open: boolean; onClose: () => void; title: string; children: ReactNode; label: string; typed?: string; action: (word: string) => Promise<unknown>;
}) {
  const [word, setWord] = useState("");
  const blocked = typed !== undefined && word !== typed;
  return (
    <AlertDialog open={open} onOpenChange={(o) => { if (!o) { onClose(); setWord(""); } }} pendingAnnouncement="Working">
      <AlertDialogBackdrop />
      <AlertDialogContent style={{ width: "min(480px, calc(100vw - 24px))" }}>
        <AlertDialogTitle>{title}</AlertDialogTitle>
        <AlertDialogDescription render={<div className="dlg-body" />}>{children}</AlertDialogDescription>
        {typed !== undefined && (
          <Field>
            <FieldLabel>Type {typed} to confirm</FieldLabel>
            <Input value={word} onChange={(e) => setWord(e.target.value)} autoComplete="off" spellCheck={false} />
          </Field>
        )}
        <AlertDialogClose
          data-variant="danger" value="confirm"
          action={async () => { try { await action(word); } catch (e) { throw new Error(errorText(e)); } }}
          render={(props, state) => (
            <div className="dlg-foot">
              {state.error instanceof Error && <div className="dlg-err" role="alert">{state.error.message}</div>}
              <div className="dlg-actions">
                <AlertDialogClose>Cancel</AlertDialogClose>
                <button {...props} disabled={blocked}>{state.pending ? "Working..." : state.error ? "Try again" : label}</button>
              </div>
            </div>
          )}
        />
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** A value shown once, with a copy button. */
export function CopyBox({ value }: { value: string }) {
  return (
    <div className="copybox">
      <code>{value}</code>
      <Button aria-label="Copy" onClick={async () => {
        try { await navigator.clipboard.writeText(value); toast.success("Copied"); } catch { toast.error("Could not copy", { description: "Select the text and copy it by hand." }); }
      }}><Copy size={14} /></Button>
    </div>
  );
}

/** Project and text filter of the notes and files lists. `project` is a slug, "-" for entries without one, "" for all. */
export function ListFilters({ project, onProject, text, onText, placeholder }: { project: string; onProject: (v: string) => void; text: string; onText: (v: string) => void; placeholder: string }) {
  const { me } = useShell();
  const q = useApi<{ projects: ProjectRow[] }>("projects");
  const items = [{ value: "all", label: "All projects" }, ...(me.role !== "member" ? [{ value: "-", label: "No project" }] : []), ...(q.data?.projects ?? []).map((p) => ({ value: p.slug, label: p.name }))];
  return (
    <div className="filters">
      <InputGroup style={{ maxWidth: 340, width: "100%" }}>
        <Input type="search" aria-label={placeholder} placeholder={placeholder} value={text} onChange={(e) => onText(e.target.value)} />
        <InputClear aria-label="Clear filter" />
      </InputGroup>
      <Select items={items} value={project || "all"} onValueChange={(v) => v && onProject(v === "all" ? "" : v)}>
        <SelectTrigger aria-label="Project" style={{ minWidth: 180 }}><SelectValue /></SelectTrigger>
        <SelectContent>{items.map((i) => <SelectItem key={i.value} value={i.value}>{i.label}</SelectItem>)}</SelectContent>
      </Select>
    </div>
  );
}
