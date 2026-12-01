import type { Caller } from "./auth";
import { type Env, randomToken, sha256Hex, ToolError } from "./env";
import type { Change } from "./people";

/** First call: nothing changes, returns a summary and a code. Second call with the code executes exactly that change. */
export async function confirmable(env: Env, c: Caller, tool: string, args: object, code: string | undefined, prepare: () => Promise<Change>): Promise<unknown> {
  const change = await prepare();
  // The summary shows the state the user said yes to; if that state changed meanwhile, the code is worthless.
  const fingerprint = JSON.stringify([tool, args, change.summary]);
  if (!code) {
    const fresh = randomToken(12);
    await env.DB.batch([
      env.DB.prepare("DELETE FROM pending_changes WHERE expires_at < datetime('now')"),
      env.DB.prepare("INSERT INTO pending_changes (code_sha256, user_id, change_json, expires_at) VALUES (?, ?, ?, datetime('now', '+10 minutes'))")
        .bind(await sha256Hex(fresh), c.userId, fingerprint),
    ]);
    return {
      not_done_yet: change.summary,
      next: "Show this to the user word for word and ask for a yes in the chat. Only after their yes, call this tool again with the same arguments and confirm_code.",
      confirm_code: fresh,
      valid_minutes: 10,
    };
  }
  const row = await env.DB.prepare(
    "DELETE FROM pending_changes WHERE code_sha256 = ? AND user_id = ? AND expires_at >= datetime('now') RETURNING change_json",
  ).bind(await sha256Hex(code), c.userId).first<{ change_json: string }>();
  if (row?.change_json !== fingerprint) throw new ToolError("This code does not fit this change, was used, or expired. Nothing was changed; call again without a code.");
  return { done: change.summary, result: await change.run() };
}
