import { Input, InputClear, InputGroup } from "@ui-sdk/react/input";
import { useState } from "react";
import { Link } from "react-router";
import type { ProjectRow } from "../api";
import { projectColor } from "../lib";
import { Empty, Load, PageTop, Tag, useApi } from "../ui";

const ORDER = ["active", "paused", "done", "archived"];

export function Projects() {
  const q = useApi<{ projects: ProjectRow[] }>("projects");
  const [filter, setFilter] = useState("");
  return (
    <>
      <PageTop><b>Projects</b></PageTop>
      <div className="content">
        <h1>Projects</h1>
        <p className="sub">Everything you can see, grouped by status.</p>
        <div className="filters">
          <InputGroup style={{ maxWidth: 340, width: "100%" }}>
            <Input type="search" aria-label="Filter projects" placeholder="Filter projects" value={filter} onChange={(e) => setFilter(e.target.value)} />
            <InputClear aria-label="Clear filter" />
          </InputGroup>
        </div>
        <Load q={q}>{({ projects }) => {
          const f = filter.trim().toLowerCase();
          const shown = projects.filter((p) => !f || `${p.slug} ${p.name} ${p.purpose}`.toLowerCase().includes(f));
          if (shown.length === 0) return <div className="card"><Empty title={projects.length ? "No project matches" : "No projects yet"}>{projects.length ? "Try another word." : "Claude creates projects with project_save."}</Empty></div>;
          return ORDER.filter((s) => shown.some((p) => p.status === s)).map((s) => (
            <section key={s}>
              <div className="group-h">{s} · {shown.filter((p) => p.status === s).length}</div>
              <div className="pgrid">
                {shown.filter((p) => p.status === s).map((p) => (
                  <Link key={p.slug} to={`/projects/${p.slug}`} className="card pcard">
                    <h3><span className="sq" style={{ background: projectColor(p.slug), marginTop: 0 }} />{p.name}</h3>
                    <p>{p.purpose || "No purpose written down yet."}</p>
                    <div className="stats">
                      <Tag>{p.open_todos} open</Tag><Tag>{p.notes} {p.notes === 1 ? "note" : "notes"}</Tag><Tag>{p.files} {p.files === 1 ? "file" : "files"}</Tag>
                      {p.roadmap_total > 0 && <Tag kind="acc">{p.roadmap_done}/{p.roadmap_total} roadmap</Tag>}
                    </div>
                  </Link>
                ))}
              </div>
            </section>
          ));
        }}</Load>
      </div>
    </>
  );
}
