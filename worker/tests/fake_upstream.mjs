// Stand-in for the OIDC provider and for Bitwarden, with real signatures and real encryption.
// node fake_upstream.mjs <port> [client secret]: run it twice for two providers (own issuer, own key).
import { createServer } from "node:http";
import { createCipheriv, createHash, createHmac, generateKeyPairSync, randomBytes, sign } from "node:crypto";

const port = Number(process.argv[2]), secret = process.argv[3] ?? "test-secret", base = `http://127.0.0.1:${port}`;
const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const b64u = (x) => Buffer.from(x).toString("base64url");
let identity = {}, bw = { up: true, secrets: [] };
const codes = new Map();

const enc2 = (text, key) => {
  const iv = randomBytes(16), c = createCipheriv("aes-256-cbc", key.subarray(0, 32), iv);
  const ct = Buffer.concat([c.update(text, "utf8"), c.final()]);
  const mac = createHmac("sha256", key.subarray(32)).update(Buffer.concat([iv, ct])).digest();
  return `2.${iv.toString("base64")}|${ct.toString("base64")}|${mac.toString("base64")}`;
};
const TOKEN_KEY = Buffer.alloc(16, 7), ORG = randomBytes(64);
const prk = createHmac("sha256", "bitwarden-accesstoken").update(TOKEN_KEY).digest();
const t1 = createHmac("sha256", prk).update("sm-access-token\x01").digest();
const DERIVED = Buffer.concat([t1, createHmac("sha256", prk).update(Buffer.concat([t1, Buffer.from("sm-access-token\x02")])).digest()]);

createServer(async (req, res) => {
  const url = new URL(req.url, base);
  let body = "";
  for await (const c of req) body += c;
  const json = (v, s = 200) => { res.writeHead(s, { "Content-Type": "application/json" }); res.end(JSON.stringify(v)); };
  const p = url.pathname;
  if (p === "/set") { ({ identity = identity, bw = bw } = { identity, bw, ...JSON.parse(body) }); return json({}); }
  if (p === "/.well-known/openid-configuration") return json({ issuer: base, authorization_endpoint: `${base}/auth`, token_endpoint: `${base}/token`, jwks_uri: `${base}/jwks` });
  if (p === "/jwks") return json({ keys: [{ ...publicKey.export({ format: "jwk" }), kid: "k", alg: "RS256", use: "sig" }] });
  if (p === "/auth") {
    const code = randomBytes(8).toString("hex"), q = Object.fromEntries(url.searchParams);
    codes.set(code, { ...q, identity });
    res.writeHead(302, { Location: `${q.redirect_uri}?${new URLSearchParams({ code, state: q.state })}` });
    return res.end();
  }
  if (p === "/token") {
    const f = new URLSearchParams(body), c = codes.get(f.get("code"));
    codes.delete(f.get("code"));
    if (!c || f.get("client_secret") !== secret || f.get("redirect_uri") !== c.redirect_uri
      || createHash("sha256").update(f.get("code_verifier")).digest("base64url") !== c.code_challenge) return json({ error: "invalid_grant" }, 400);
    const now = Math.floor(Date.now() / 1000);
    const claims = { iss: base, aud: c.client_id, iat: now, exp: now + 300, nonce: c.nonce, email_verified: true, ...c.identity };
    if (claims.email_verified === "omit") delete claims.email_verified;
    const head = `${b64u(JSON.stringify({ alg: "RS256", kid: "k" }))}.${b64u(JSON.stringify(claims))}`;
    return json({ id_token: `${head}.${b64u(sign("sha256", Buffer.from(head), privateKey))}`, access_token: "x", token_type: "Bearer" });
  }
  if (!bw.up) return json({}, 500);
  if (p === "/connect/token") {
    const f = new URLSearchParams(body);
    if (f.get("client_id") !== "machine" || f.get("client_secret") !== "pw") return json({}, 400);
    return json({ access_token: `x.${b64u(JSON.stringify({ organization: "org" }))}.x`, encrypted_payload: enc2(JSON.stringify({ encryptionKey: ORG.toString("base64") }), DERIVED) });
  }
  if (p === "/organizations/org/secrets") return json({ secrets: bw.secrets.map((s) => ({ id: s.id, key: enc2(s.name, ORG) })) });
  const s = /^\/secrets\/(.+)$/.exec(p) && bw.secrets.find((x) => p === `/secrets/${x.id}`);
  if (s) {
    let value = enc2(s.value, ORG);
    if (s.tampered) value = value.slice(0, -6) + "AAAAA=";
    return json({ id: s.id, key: enc2(s.name, ORG), value });
  }
  json({}, 404);
}).listen(port, "127.0.0.1", () => console.log("ready"));
