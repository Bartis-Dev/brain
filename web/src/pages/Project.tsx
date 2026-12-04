import { Button } from "@ui-sdk/react/button";
import { Dialog, DialogBackdrop, DialogContent, DialogDescription, DialogTitle } from "@ui-sdk/react/dialog";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs";
import { ArrowRight, FileText, GitBranch, History, Paperclip, Plus } from "lucide-react";
import { type ReactNode, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import type { ProjectView, Todo } from "../api";
import { ago, agoFull, projectColor, size } from "../lib";
import { Roadmap } from "../Roadmap";
import { AddTodoForm, Empty, Load, PageTop, Skeleton, StatusTag, Tag, TodoRow, useApi, useTodoChange } from "../ui";

const TABS = ["overview", "todos", "roadmap", "notes", "files", "history"] as const;

export function Project() {
  const { slug = "-" } = useParams();
  const [params, setParams] = useSearchParams();
  const tab = TABS.find((t) => t === params.get("tab")) ?? "overview";
  const [adding, setAdding] = useState(false);
  const q = useApi<ProjectView>(`project/${slug}`);
  const setTodos = (todos: Todo[]) => q.setData((d) => d && { ...d, todos });
  const change = useTodoChange(q.data?.todos, setTodos, undefined, q.reload);
  const name = q.data ? (q.data.project?.name ?? "Without project") : slug;
  return (
    <>
      <PageTop>
        <Link to="/projects">Projects</Link><span>/</span><b>{name}</b><span className="sp" />
        {q.data?.writable && <Button onClick={() => setAdding(true)}><Plus size={14} />Add todo</Button>}
      </PageTop>
      <div className="content" style={{ paddingBottom: 0 }}>
        <Load q={q} skeleton={<Skeleton rows={6} />}>{(v) => {
          const p = v.project;
          const open = v.todos.filter((t) => t.status === "open"), done = v.todos.filter((t) => t.status === "done");
          const doneItems = v.roadmap.filter((r) => r.status === "done").length;
          const row = (t: Todo) => <TodoRow key={t.id} todo={t} writable={v.writable} onChange={change} meta={t.status === "done" ? `done ${agoFull(t.done_at)}` : agoFull(t.created_at)} />;
          return (
            <>
              <div className="ph">
                <span className="sq" style={{ background: projectColor(p?.slug ?? null) }} />
                <div className="info">
                  <h1>{p?.name ?? "Without project"} {p && <StatusTag status={p.status} />}</h1>
                  <p className="sub">{p ? p.purpose : "Entries that belong to no project."}</p>
                </div>
                {p && p.remotes.length > 0 && <div className="remotes">{p.remotes.map((r) => <Tag key={r}><GitBranch size={12} aria-hidden="true" />{r}</Tag>)}</div>}
              </div>
              <Tabs value={tab} onValueChange={(t) => setParams((x) => { if (t === "overview") x.delete("tab"); else x.set("tab", String(t)); return x; }, { replace: true })}>
                <TabsList aria-label="Project">
                  <TabsTab value="overview">Overview</TabsTab>
                  <TabsTab value="todos">Todos <span className="c">{open.length}</span></TabsTab>
                  <TabsTab value="roadmap">Roadmap <span className="c">{v.roadmap.length}</span></TabsTab>
                  <TabsTab value="notes">Notes <span className="c">{v.notes.length}</span></TabsTab>
                  <TabsTab value="files">Files <span className="c">{v.files.length}</span></TabsTab>
                  <TabsTab value="history">History</TabsTab>
                </TabsList>

                <TabsPanel value="overview">
                  <div className="grid2" style={{ paddingBottom: 48 }}>
                    <div className="col">
                      {p && (
                        <div className="card">
                          <div className="ch"><h2>Work state</h2>{v.work_state && <span className="mut">updated {agoFull(v.work_state.updated_at)}</span>}</div>
                          {v.work_state?.doing || v.work_state?.next_step ? (
                            <div className="ws">
                              {v.work_state.doing && <div><div className="lbl">Doing</div><p>{v.work_state.doing}</p></div>}
                              {v.work_state.next_step && <div className="next"><div className="lbl">Next step</div>{v.work_state.next_step}</div>}
                            </div>
                          ) : <Empty title="No work state yet">Claude records what it is doing and the next step here.</Empty>}
                        </div>
                      )}
                      {p && (
                        <div className="card">
                          <div className="ch"><h2>Roadmap</h2>{v.roadmap.length > 0 && <Tag kind="acc">{doneItems}/{v.roadmap.length} done</Tag>}</div>
                          {v.roadmap.length > 0 ? <Roadmap items={v.roadmap} /> : <Empty title="No roadmap yet">Phases and outcomes appear here once Claude plans them.</Empty>}
                        </div>
                      )}
                    </div>
                    <div className="col">
                      <div className="card">
                        <div className="ch"><h2>Open todos</h2><button type="button" className="mut" style={{ all: "unset", cursor: "pointer", display: "flex", gap: 4, alignItems: "center" }} onClick={() => setParams({ tab: "todos" }, { replace: true })}>{open.length} open <ArrowRight size={14} /></button></div>
                        {open.length === 0 && done.length === 0 && <Empty title="No todos">Nothing to do here.</Empty>}
                        {open.slice(0, 8).map(row)}
                        {done.slice(0, 2).map(row)}
                      </div>
                      <div className="card">
                        <div className="ch"><h2>Notes and files</h2></div>
                        {v.notes.length + v.files.length === 0 && <Empty title="Nothing saved yet" />}
                        {v.notes.slice(0, 5).map((n) => <Link key={n.id} to={`/entry/notes/${n.id}`} className="lrow"><FileText size={15} aria-hidden="true" /><span className="t">{n.title}</span><span className="tm">{ago(n.updated_at)}</span></Link>)}
                        {v.files.slice(0, 5).map((f) => <Link key={f.id} to={`/entry/files/${f.id}`} className="lrow"><Paperclip size={15} aria-hidden="true" /><span className="t">{f.name}</span><span className="tm">{size(f.size)}</span></Link>)}
                      </div>
                    </div>
                  </div>
                </TabsPanel>

                <TabsPanel value="todos">
                  <div className="card" style={{ marginBottom: 48 }}>
                    {v.writable && <div className="addform"><AddTodoForm project={p?.slug ?? null} onAdded={q.reload} /></div>}
                    {v.todos.length === 0 && <Empty title="No todos">Nothing to do here.</Empty>}
                    {v.todos.map(row)}
                  </div>
                </TabsPanel>

                <TabsPanel value="roadmap">
                  <div className="card" style={{ marginBottom: 48 }}>{v.roadmap.length > 0 ? <Roadmap items={v.roadmap} /> : <Empty title="No roadmap yet" />}</div>
                </TabsPanel>

                <TabsPanel value="notes">
                  <div className="card" style={{ marginBottom: 48 }}>
                    {v.notes.length === 0 && <Empty title="No notes" />}
                    {v.notes.map((n) => <Link key={n.id} to={`/entry/notes/${n.id}`} className="lrow"><FileText size={15} aria-hidden="true" /><span className="t">{n.title}</span>{n.archived ? <Tag>archived</Tag> : null}<span className="tm">{n.key} · {ago(n.updated_at)}</span></Link>)}
                  </div>
                </TabsPanel>

                <TabsPanel value="files">
                  <div className="card" style={{ marginBottom: 48 }}>
                    {v.files.length === 0 && <Empty title="No files" />}
                    {v.files.map((f) => <Link key={f.id} to={`/entry/files/${f.id}`} className="lrow"><Paperclip size={15} aria-hidden="true" /><span className="t">{f.name}</span>{f.archived ? <Tag>archived</Tag> : null}<span className="tm">{size(f.size)} · {ago(f.updated_at)}</span></Link>)}
                  </div>
                </TabsPanel>

                <TabsPanel value="history">
                  <div className="card" style={{ marginBottom: 48 }}>
                    {p ? (
                      <>
                        <HistoryLink to={`/history/projects/${p.slug}`}>Project changes</HistoryLink>
                        <HistoryLink to={`/history/work_state/${p.slug}`}>Work state changes</HistoryLink>
                      </>
                    ) : <Empty title="No history here">Entries without a project have their own history on the entry.</Empty>}
                  </div>
                </TabsPanel>
              </Tabs>
            </>
          );
        }}</Load>
      </div>
      <Dialog open={adding} onOpenChange={setAdding}>
        <DialogBackdrop />
        <DialogContent style={{ width: "min(520px, calc(100vw - 24px))" }}>
          <DialogTitle>Add a todo</DialogTitle>
          <DialogDescription>It is added to {name}.</DialogDescription>
          <AddTodoForm project={slug === "-" ? null : slug} onAdded={() => { setAdding(false); q.reload(); }} />
        </DialogContent>
      </Dialog>
    </>
  );
}

function HistoryLink({ to, children }: { to: string; children: ReactNode }) {
  return <Link to={to} className="lrow"><History size={15} aria-hidden="true" /><span className="t">{children}</span><ArrowRight size={14} style={{ marginLeft: "auto" }} /></Link>;
}
