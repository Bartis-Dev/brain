// Read-only client for Bitwarden Secrets Manager with WebCrypto only. Bitwarden offers no supported way for Workers,
// so this follows the documented protocol of its clients and may break if that changes (see the daily canary).
const enc = new TextEncoder(), dec = new TextDecoder();
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const hmacKey = (k: BufferSource, u: "sign" | "verify") => crypto.subtle.importKey("raw", k, { name: "HMAC", hash: "SHA-256" }, false, [u]);

export function parseToken(t: string) {
  const i = t.indexOf(":"), [v, id, secret, ...rest] = t.slice(0, i).split(".");
  const key = unb64(t.slice(i + 1));
  if (i < 0 || v !== "0" || !id || !secret || rest.length || key.length !== 16) throw new Error("malformed access token");
  return { id, secret, key };
}

export async function deriveKey(key: Uint8Array): Promise<Uint8Array> {
  const prk = await crypto.subtle.sign("HMAC", await hmacKey(enc.encode("bitwarden-accesstoken"), "sign"), key);
  // HKDF-Expand only: the extract step above is Bitwarden's, so WebCrypto's HKDF (extract and expand) does not fit.
  const k = await hmacKey(prk, "sign"), info = enc.encode("sm-access-token");
  const t1 = new Uint8Array(await crypto.subtle.sign("HMAC", k, new Uint8Array([...info, 1])));
  const t2 = new Uint8Array(await crypto.subtle.sign("HMAC", k, new Uint8Array([...t1, ...info, 2])));
  return new Uint8Array([...t1, ...t2]);
}

/** Only authenticated AES-256-CBC (type 2); the MAC is checked before anything is decrypted. */
export async function decrypt(s: string, key: Uint8Array): Promise<string> {
  const m = /^2\.([^|]+)\|([^|]+)\|([^|]+)$/.exec(s);
  if (!m || key.length !== 64) throw new Error("unsupported ciphertext");
  const [iv, ct, mac] = m.slice(1).map(unb64);
  if (!(await crypto.subtle.verify("HMAC", await hmacKey(key.slice(32), "verify"), mac, new Uint8Array([...iv, ...ct])))) throw new Error("bad mac");
  const k = await crypto.subtle.importKey("raw", key.slice(0, 32), "AES-CBC", false, ["decrypt"]);
  return dec.decode(await crypto.subtle.decrypt({ name: "AES-CBC", iv }, k, ct));
}

export async function login(token: string, identityUrl: string, apiUrl: string) {
  const t = parseToken(token);
  const r = await fetch(`${identityUrl}/connect/token`, { method: "POST",
    body: new URLSearchParams({ grant_type: "client_credentials", scope: "api.secrets", client_id: t.id, client_secret: t.secret }) });
  if (!r.ok) throw new Error(`login HTTP ${r.status}`);
  const j = await r.json<{ access_token: string; encrypted_payload: string }>();
  const orgKey = unb64(JSON.parse(await decrypt(j.encrypted_payload, await deriveKey(t.key))).encryptionKey);
  const org = JSON.parse(atob(j.access_token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).organization as string;
  const get = async <T>(p: string): Promise<T> => {
    const r = await fetch(apiUrl + p, { headers: { Authorization: `Bearer ${j.access_token}` } });
    if (!r.ok) throw new Error(`api HTTP ${r.status}`);
    return r.json<T>();
  };
  return {
    list: async () => Promise.all((await get<{ secrets: { id: string; key: string }[] }>(`/organizations/${org}/secrets`)).secrets
      .map(async (s) => ({ id: s.id, name: await decrypt(s.key, orgKey) }))),
    secret: async (id: string) => {
      const s = await get<{ key: string; value: string }>(`/secrets/${encodeURIComponent(id)}`);
      return { name: await decrypt(s.key, orgKey), value: await decrypt(s.value, orgKey) };
    },
  };
}
