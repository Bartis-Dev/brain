import { SegmentedControl, SegmentedControlIndicator, SegmentedControlItem } from "@ui-sdk/react/segmented-control";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@ui-sdk/react/select";
import { useEffect } from "react";
import { useSearchParams } from "react-router";
import type { ProjectRow, Todo, TodosView } from "../api";
import { ago, projectColor } from "../lib";
import { AddTodoForm, Empty, Load, PageTop, Skeleton, TodoRow, useApi, useShell, useTodoChange } from "../ui";

const NONE = "-";

/** One project at a time: a list of projects with their open todos on the left, that project's todos on the right. */
export function Todos() {
  const { me } = useShell();
  const [params, setParams] = useSearchParams();
  const set = (k: string, v: string) => setParams((p) => { if (v) p.set(k, v); else p.delete(k); return p; }, { replace: true });
  const status = params.get("status") ?? "open";
  const list = useApi<{ projects: ProjectRow[] }>("projects");
  // Most recently worked on first, so the default is the project in hand.
  const projects = (list.data?.projects ?? []).filter((p) => p.status !== "archived")
    .sort((a, b) => (b.work_updated_at ?? "").localeCompare(a.work_updated_at ?? "") || a.name.localeCompare(b.name));
  const canNone = me.role !== "member";
  // "No project" only once the list has loaded and is empty; earlier it would be written into the URL and stick.
  const project = params.get("project") ?? projects[0]?.slug ?? (list.data && canNone ? NONE : "");
  useEffect(() => { if (!params.get("project") && project) set("project", project); }, [project]); // eslint-disable-line react-hooks/exhaustive-deps

  const q = useApi<TodosView>(project ? `todos?status=${status}&project=${encodeURIComponent(project)}` : null);
  const change = useTodoChange<Todo>(q.data?.todos, (todos) => q.setData((d) => d && { ...d, todos }), (t) => t.status === status, q.reload);
  // The counts in the project list follow each change.
  const onChange: typeof change = async (id, patch) => { await change(id, patch); list.reload(); };
  const writable = project === NONE ? canNone : !!q.data?.projects.find((p) => p.slug === project)?.writable;
  const name = project === NONE ? "No project" : projects.find((p) => p.slug === project)?.name ?? project;
  const items = [...projects.map((p) => ({ value: p.slug, label: p.name })), ...(canNone ? [{ value: NONE, label: "No project" }] : [])];

  return (
    <>
      <PageTop><b>Todos</b></PageTop>
      <div className="content">
        <h1>Todos</h1>
        <p className="sub">One project at a time. Check off, drop or reopen; click a text to edit it.</p>
        {!list.data ? <Load q={list} skeleton={<Skeleton rows={4} />}>{() => null}</Load> : projects.length === 0 && !canNone ? <Empty title="No projects yet">Todos belong to a project. Ask Claude to create one.</Empty> : (
          <div className="todo-layout">
            <nav className="todo-projects card" aria-label="Projects">
              {projects.map((p) => (
                <button key={p.slug} type="button" className="tp" aria-current={p.slug === project ? "true" : undefined} onClick={() => set("project", p.slug)}>
                  <span className="sq" style={{ background: projectColor(p.slug) }} /><span className="n">{p.name}</span>
                  {p.open_todos > 0 && <span className="c">{p.open_todos}</span>}
                </button>
              ))}
              {canNone && <button type="button" className="tp" aria-current={project === NONE ? "true" : undefined} onClick={() => set("project", NONE)}><span className="sq" /><span className="n">No project</span></button>}
            </nav>
            <div className="todo-pick">
              <Select items={items} value={project} onValueChange={(v) => v && set("project", v)}>
                <SelectTrigger aria-label="Project" style={{ width: "100%" }}><SelectValue /></SelectTrigger>
                <SelectContent>{items.map((i) => <SelectItem key={i.value} value={i.value}>{i.label}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <section className="todo-main" aria-label={`Todos of ${name}`}>
              <div className="filters">
                <h2 className="todo-title">{name}</h2>
                <SegmentedControl aria-label="Status" value={status} onValueChange={(v) => v && set("status", v === "open" ? "" : v)}>
                  <SegmentedControlIndicator />
                  {["open", "done", "dropped"].map((s) => <SegmentedControlItem key={s} value={s}>{s}</SegmentedControlItem>)}
                </SegmentedControl>
              </div>
              <Load q={q}>{(d) => (
                <div className="card">
                  {writable && status === "open" && <AddTodoForm key={project} project={project === NONE ? null : project} onAdded={() => { q.reload(); list.reload(); }} />}
                  {d.todos.length === 0 && <Empty title={`No ${status} todos`}>{status === "open" ? (writable ? "Nothing waiting. Add one above." : "Nothing waiting.") : "Nothing here."}</Empty>}
                  {d.todos.map((t) => <TodoRow key={t.id} todo={t} writable={!!t.writable} onChange={onChange} meta={ago(t.status === "done" ? t.done_at : t.created_at)} />)}
                </div>
              )}</Load>
            </section>
          </div>
        )}
      </div>
    </>
  );
}
