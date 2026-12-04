export class ApiError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

async function call<T>(method: "GET" | "POST", path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const r = await fetch(`/dashboard/api/${path}`, {
    method, signal, credentials: "same-origin",
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await r.json().catch(() => ({})) as { error?: string };
  if (r.status === 401) { location.assign("/dashboard/login"); throw new ApiError("Signing in...", 401); }
  if (!r.ok) throw new ApiError(data.error ?? `The server answered ${r.status}.`, r.status);
  return data as T;
}

export const api = {
  get: <T>(path: string, signal?: AbortSignal) => call<T>("GET", path, undefined, signal),
  post: <T = { ok: true }>(path: string, body: unknown = {}) => call<T>("POST", path, body),
};

export type Role = "owner" | "admin" | "member";
export interface Me { name: string; role: Role; brain: string; publicUrl: string; secrets: boolean }
export interface Todo { id: number; text: string; status: "open" | "done" | "dropped"; project: string | null; project_name?: string | null; created_at: string; updated_at?: string; done_at?: string | null; version: number; writable?: boolean }
export interface WorkProject { slug: string; name: string; status: string; purpose: string; remotes: string[]; doing: string | null; next_step: string | null; work_updated_at: string | null; open_todos: number }
export interface Overview {
  projects: WorkProject[];
  counts: { active: number; paused: number; done: number; open_todos: number; notes: number; roadmap_doing: number; roadmap_done: number };
  activity: { at: string; who: string; entity: string; key: string; project: string | null }[];
  backup: { ran: boolean; at: string | null; failed: string[]; canary: string; late: boolean; scrub_pending: number } | null;
}
export interface ProjectRow { slug: string; name: string; status: string; purpose: string; doing: string | null; work_updated_at: string | null; open_todos: number; notes: number; files: number; roadmap_total: number; roadmap_done: number }
export interface RoadmapItem { id: number; phase: string; outcome: string; status: "open" | "doing" | "done" | "dropped"; position: number }
export interface ProjectView {
  project: { slug: string; name: string; status: string; purpose: string; stack: string; remotes: string[] } | null;
  work_state: { doing: string; next_step: string; updated_at: string } | null;
  roadmap: RoadmapItem[];
  todos: Todo[];
  notes: { id: number; key: string; title: string; tags: string; archived: number; updated_at: string }[];
  files: { id: number; name: string; size: number; type: string; note: string; archived: number; updated_at: string }[];
  writable: boolean;
}
export interface TodosView { todos: Todo[]; projects: { slug: string; name: string; writable: boolean }[]; can_add_without_project: boolean }
export interface SearchHit { kind: "note" | "project" | "todo" | "file"; id: number | null; project: string | null; key: string; title: string; excerpt: string }
