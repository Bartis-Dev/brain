import { Check } from "lucide-react";
import type { RoadmapItem } from "./api";

const STATUS_COLOR = { done: "var(--ok)", doing: "var(--acc)", open: "var(--muted)", dropped: "var(--muted)" };

/** Timeline: one lane per phase in the order of the items' positions. */
export function Roadmap({ items }: { items: RoadmapItem[] }) {
  const phases = new Map<string, RoadmapItem[]>();
  for (const it of items) phases.set(it.phase, [...(phases.get(it.phase) ?? []), it]);
  const lanes = [...phases].map(([name, list]) => {
    const counted = list.filter((i) => i.status !== "dropped");
    const done = counted.filter((i) => i.status === "done").length;
    const state = counted.length > 0 && done === counted.length ? "done" : counted.some((i) => i.status === "doing") || done > 0 ? "doing" : "open";
    return { name, list, done, total: counted.length, state };
  });
  const n = lanes.length;
  const finished = lanes.filter((l) => l.state === "done").length;
  const active = lanes.some((l) => l.state === "doing") ? 0.5 : 0;
  // The line only needs to reach the lane nodes, which sit at the left edge of each lane.
  const line = { "--ok-stop": `${(finished / n) * 100}%`, "--acc-stop": `${((finished + active) / n) * 100}%` } as React.CSSProperties;
  return (
    <div className="tl">
      <div className="tl-grid" style={{ gridTemplateColumns: `repeat(${n}, minmax(190px, 1fr))` }}>
        <div className="tl-line" style={line} />
        {lanes.map((l) => (
          <div className="lane" key={l.name}>
            <div className="hd">
              <span className={`node ${l.state}`}>{l.state === "done" ? <Check size={13} strokeWidth={3} aria-label="done" /> : l.state === "doing" ? <i /> : null}</span>
              <b title={l.name}>{l.name}</b>
              <span className="mono">{l.done}/{l.total}</span>
            </div>
            {l.list.map((it) => (
              <div className={`it ${it.status}`} key={it.id}>
                {it.outcome}
                <span className="s" style={{ color: STATUS_COLOR[it.status] }}>{it.status}</span>
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
