import { Button } from "@ui-sdk/react/button";
import { ArrowRight, CornerDownRight, Plug } from "lucide-react";
import { Link } from "react-router";
import type { Overview } from "../api";
import { ago, agoFull, greeting, parseTime, projectColor } from "../lib";
import { Callout, Empty, Load, PageTop, Skeleton, Tag, TodoRow, useApi, useShell, useTodoChange } from "../ui";

const WHAT: Record<string, string> = {
  notes: "changed a note", todos: "changed a todo", roadmap_items: "changed a roadmap item", files: "changed a file", projects: "changed the project",
  work_state: "updated work state", rules: "changed the rules", hooks: "changed a hook", secret_index: "changed the secret names",
};

const backupBad = (b: NonNullable<Overview["backup"]>) => !b.ran || b.failed.length > 0 || b.late || b.canary.startsWith("error");

export function Dashboard() {
  const { me, openConnect } = useShell();
  const q = useApi<Overview>("overview");
  return (
    <>
      <PageTop>
        <b>Dashboard</b><span className="sp" />
        {q.data?.backup?.at && <Tag kind={backupBad(q.data.backup) ? "warn" : "ok"}><span className="dot" />backup {parseTime(q.data.backup.at!).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}</Tag>}
        {q.data?.backup?.ran && me.secrets && <Tag kind={q.data.backup.canary.startsWith("error") ? "warn" : "ok"}><span className="dot" />secrets {q.data.backup.canary.startsWith("error") ? "check failed" : "ok"}</Tag>}
        <Button onClick={openConnect}><Plug size={14} />Connect</Button>
      </PageTop>
      <div className="content">
        <div className="eyebrow">{new Date().toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" })}</div>
        <h1>{greeting()}, {me.name}</h1>
        <Load q={q} skeleton={<div style={{ marginTop: 28 }}><Skeleton rows={5} /></div>}>{(o) => <Body o={o} setTodos={(todos) => q.setData((d) => d && { ...d, todos })} />}</Load>
      </div>
    </>
  );
}

function Body({ o, setTodos }: { o: Overview; setTodos: (t: Overview["todos"]) => void }) {
  const change = useTodoChange(o.todos, setTodos, (t) => t.status === "open");
  const wip = o.projects.filter((p) => p.status === "active" && p.doing).sort((a, b) => (b.work_updated_at ?? "").localeCompare(a.work_updated_at ?? "")).slice(0, 8);
  const moved = o.projects.filter((p) => p.work_updated_at && Date.now() - parseTime(p.work_updated_at).getTime() < 86400_000).length;
  const withTodos = o.projects.filter((p) => p.open_todos > 0).length;
  const b = o.backup;
  return (
    <>
      <p className="sub">{moved > 0 ? `${moved} ${moved === 1 ? "project" : "projects"} moved in the last 24 hours. Here is where each one stands.` : "Here is where each project stands."}</p>
      {b && (backupBad(b) || b.scrub_pending > 0) && (
        <Callout kind="warn">
          {!b.ran && <div>The nightly backup has not run yet.</div>}
          {b.late && <div>The nightly backup has not run since {parseTime(b.at!).toLocaleString("en-GB")}.</div>}
          {b.failed.length > 0 && <div>The last backup failed at: {b.failed.join(", ")}.</div>}
          {b.canary.startsWith("error") && <div>The secrets check reported: {b.canary}</div>}
          {b.scrub_pending > 0 && <div>A purge is still being applied to {b.scrub_pending} {b.scrub_pending === 1 ? "backup" : "backups"}. It continues every ten minutes.</div>}
        </Callout>
      )}
      <div className="card kpis">
        <div className="kpi"><div className="l">Active projects</div><div className="v">{o.counts.active}</div><div className="h">{o.counts.paused} paused</div></div>
        <div className="kpi"><div className="l">Open todos</div><div className="v">{o.counts.open_todos}</div><div className="h">across {withTodos} {withTodos === 1 ? "project" : "projects"}</div></div>
        <div className="kpi"><div className="l">Roadmap</div><div className="v">{o.counts.roadmap_doing} <small>in progress</small></div><div className="h">{o.counts.roadmap_done} items done</div></div>
        <div className="kpi"><div className="l">Notes</div><div className="v">{o.counts.notes}</div><div className="h">not archived</div></div>
      </div>
      <div className="grid2">
        <div className="card">
          <div className="ch"><h2>Work in progress</h2><Link to="/projects">All projects <ArrowRight size={14} /></Link></div>
          {wip.length === 0 && <Empty title="Nothing in progress">Projects show up here once Claude has recorded what it is working on.</Empty>}
          {wip.map((p) => (
            <Link key={p.slug} to={`/projects/${p.slug}`} className="wrow">
              <span className="sq" style={{ background: projectColor(p.slug) }} />
              <div style={{ minWidth: 0 }}>
                <div className="n">{p.name}</div>
                <div className="d">{p.doing}</div>
                {p.next_step && <div className="nx"><CornerDownRight size={14} aria-hidden="true" /><span>{p.next_step}</span></div>}
              </div>
              <div className="t">{agoFull(p.work_updated_at)}{p.open_todos > 0 && <div style={{ marginTop: 8 }}><Tag>{p.open_todos} {p.open_todos === 1 ? "todo" : "todos"}</Tag></div>}</div>
            </Link>
          ))}
        </div>
        <div className="col">
          <div className="card">
            <div className="ch"><h2>Next up</h2><Link to="/todos">All todos <ArrowRight size={14} /></Link></div>
            {o.todos.length === 0 && <Empty title="No open todos">Nothing waiting.</Empty>}
            {o.todos.map((t) => <TodoRow key={t.id} todo={t} writable={!!t.writable} onChange={change} meta={`${t.project_name ?? "No project"} · ${ago(t.created_at)}`} />)}
          </div>
          <div className="card">
            <div className="ch"><h2>Activity</h2></div>
            {o.activity.length === 0 && <Empty title="No activity yet" />}
            {o.activity.map((a, i) => (
              <div className="arow" key={i}><b>{a.who}</b><span className="what">{WHAT[a.entity] ?? `changed ${a.entity}`}{a.project ? ` in ${a.project}` : ""}</span><span className="tm">{ago(a.at)}</span></div>
            ))}
          </div>
        </div>
      </div>
    </>
  );
}
