import { SegmentedControl, SegmentedControlIndicator, SegmentedControlItem } from "@ui-sdk/react/segmented-control";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@ui-sdk/react/select";
import { useSearchParams } from "react-router";
import type { Todo, TodosView } from "../api";
import { ago } from "../lib";
import { AddTodoForm, Empty, Load, PageTop, TodoRow, useApi, useTodoChange } from "../ui";

export function Todos() {
  const [params, setParams] = useSearchParams();
  const status = params.get("status") ?? "open", project = params.get("project") ?? "";
  const set = (k: string, v: string) => setParams((p) => { if (v) p.set(k, v); else p.delete(k); return p; }, { replace: true });
  const q = useApi<TodosView>(`todos?status=${status}${project ? `&project=${encodeURIComponent(project)}` : ""}`);
  const change = useTodoChange<Todo>(q.data?.todos, (todos) => q.setData((d) => d && { ...d, todos }), (t) => t.status === status);
  return (
    <>
      <PageTop><b>Todos</b></PageTop>
      <div className="content">
        <h1>Todos</h1>
        <p className="sub">Check off, drop or reopen. Click a text to edit it.</p>
        <div className="filters">
          <SegmentedControl aria-label="Status" value={status} onValueChange={(v) => v && set("status", v === "open" ? "" : v)}>
            <SegmentedControlIndicator />
            {["open", "done", "dropped"].map((s) => <SegmentedControlItem key={s} value={s}>{s}</SegmentedControlItem>)}
          </SegmentedControl>
          {q.data && (
            <Select value={project || "all"} onValueChange={(v) => v && set("project", v === "all" ? "" : v)}
              items={[{ value: "all", label: "All projects" }, ...(q.data.can_add_without_project ? [{ value: "-", label: "No project" }] : []), ...q.data.projects.map((p) => ({ value: p.slug, label: p.name }))]}>
              <SelectTrigger aria-label="Project" style={{ minWidth: 180 }}><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All projects</SelectItem>
                {q.data.can_add_without_project && <SelectItem value="-">No project</SelectItem>}
                {q.data.projects.map((p) => <SelectItem key={p.slug} value={p.slug}>{p.name}</SelectItem>)}
              </SelectContent>
            </Select>
          )}
        </div>
        <Load q={q}>{(d) => (
          <div className="card">
            {d.projects.some((p) => p.writable) && <AddTodoForm projects={d.projects} canNone={d.can_add_without_project} onAdded={q.reload} />}
            {d.todos.length === 0 && <Empty title={`No ${status} todos`}>{status === "open" ? "Nothing waiting. Add one above." : "Nothing here."}</Empty>}
            {d.todos.map((t) => <TodoRow key={t.id} todo={t} writable={!!t.writable} onChange={change} meta={`${t.project_name ?? "No project"} · ${ago(t.status === "done" ? t.done_at : t.created_at)}`} />)}
          </div>
        )}</Load>
      </div>
    </>
  );
}
