import { Switch, SwitchThumb } from "@ui-sdk/react/switch";
import { useState } from "react";
import { Link } from "react-router";
import type { RoadmapItem } from "../api";
import { projectColor } from "../lib";
import { Roadmap } from "../Roadmap";
import { Empty, Load, PageTop, StatusTag, Tag, useApi } from "../ui";

export function Roadmaps() {
  const q = useApi<{ projects: { slug: string; name: string; status: string; items: RoadmapItem[] }[] }>("roadmaps");
  const [onlyWithItems, setOnly] = useState(true);
  return (
    <>
      <PageTop><b>Roadmaps</b></PageTop>
      <div className="content">
        <h1>Roadmaps</h1>
        <p className="sub">Phases and outcomes of every project. Claude keeps them up to date.</p>
        <div className="filters">
          <label className="switch-row">
            <Switch checked={onlyWithItems} onCheckedChange={setOnly}><SwitchThumb /></Switch>
            Hide projects without a roadmap
          </label>
        </div>
        <Load q={q}>{({ projects }) => {
          const shown = onlyWithItems ? projects.filter((p) => p.items.length > 0) : projects;
          if (shown.length === 0) return <div className="card"><Empty title={projects.length ? "No project has a roadmap yet" : "No projects yet"}>{projects.length ? "Switch the filter off to see every project." : "Claude creates projects with project_save."}</Empty></div>;
          return shown.map((p) => {
            const counted = p.items.filter((i) => i.status !== "dropped"), done = counted.filter((i) => i.status === "done").length;
            return (
              <section className="card block" key={p.slug}>
                <div className="ch">
                  <h2 className="ph-name"><span className="sq" style={{ background: projectColor(p.slug), marginTop: 0 }} /><Link to={`/projects/${p.slug}`}>{p.name}</Link><StatusTag status={p.status} /></h2>
                  {counted.length > 0 && <Tag kind="acc">{done}/{counted.length} done</Tag>}
                </div>
                {p.items.length > 0 ? <Roadmap items={p.items} /> : <Empty title="No roadmap yet">Phases and outcomes appear here once Claude plans them.</Empty>}
              </section>
            );
          });
        }}</Load>
      </div>
    </>
  );
}
