import { Download, Paperclip } from "lucide-react";
import { Link, useSearchParams } from "react-router";
import { ago, size } from "../lib";
import { Empty, ListFilters, Load, PageTop, send, Tag, useApi } from "../ui";

interface FileRow { id: number; name: string; size: number; type: string; note: string; archived: number; project: string | null; project_name: string | null; updated_at: string }

export function Files() {
  const [params, setParams] = useSearchParams();
  const project = params.get("project") ?? "", text = params.get("q") ?? "";
  const set = (k: string, v: string) => setParams((p) => { if (v) p.set(k, v); else p.delete(k); return p; }, { replace: true });
  const q = useApi<{ files: FileRow[] }>(`files${project ? `?project=${encodeURIComponent(project)}` : ""}`);
  async function download(id: number) {
    const r = await send<{ download: string }>(`files/${id}/link`, {});
    if (r) location.assign(r.download);
  }
  return (
    <>
      <PageTop><b>Files</b></PageTop>
      <div className="content">
        <h1>Files</h1>
        <p className="sub">Download opens a link that works for five minutes.</p>
        <ListFilters project={project} onProject={(v) => set("project", v)} text={text} onText={(v) => set("q", v)} placeholder="Filter files" />
        <Load q={q}>{({ files }) => {
          const f = text.trim().toLowerCase();
          const shown = files.filter((x) => !f || `${x.name} ${x.note} ${x.type}`.toLowerCase().includes(f));
          return (
            <div className="card">
              {shown.length === 0 && <Empty title={files.length ? "No file matches" : "No files yet"}>{files.length ? "Try another word." : "Claude uploads files with file_upload_link."}</Empty>}
              {shown.map((x) => (
                <div key={x.id} className="lrow">
                  <Paperclip size={15} aria-hidden="true" />
                  <Link to={`/entry/files/${x.id}`} className="t">{x.name}</Link>
                  {x.archived ? <Tag>archived</Tag> : null}
                  <span className="mut hide-s">{x.project_name ?? "No project"}</span>
                  <span className="tm">{size(x.size)} · {ago(x.updated_at)}</span>
                  <button type="button" className="icon-btn" aria-label={`Download ${x.name}`} title="Download" onClick={() => download(x.id)}><Download size={15} /></button>
                </div>
              ))}
            </div>
          );
        }}</Load>
      </div>
    </>
  );
}
