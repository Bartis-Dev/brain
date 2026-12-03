import { Empty, Load, PageTop, useApi } from "../ui";

export function Log() {
  const q = useApi<{ log: { at: string; who: string; action: string; detail: string }[] }>("log");
  return (
    <>
      <PageTop><b>Log</b></PageTop>
      <div className="content">
        <h1>Log</h1>
        <p className="sub">Changes to people, rights, grants, keys and rules. The latest 500.</p>
        <Load q={q}>{({ log }) => (
          <div className="card">
            {log.length === 0 ? <Empty title="Nothing yet" /> : (
              <div className="scroll"><table className="tbl">
                <thead><tr><th>When</th><th>Who</th><th>What</th><th>Detail</th></tr></thead>
                <tbody>{log.map((r, i) => <tr key={i}><td className="mono nw">{r.at}</td><td>{r.who}</td><td>{r.action}</td><td className="detail">{r.detail}</td></tr>)}</tbody>
              </table></div>
            )}
          </div>
        )}</Load>
      </div>
    </>
  );
}
