export class HttpError extends Error {
  constructor(status, message, detail) { super(message); this.status = status; this.detail = detail; }
}
export const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...headers } });
export async function body(req) {
  if (!/application\/json/.test(req.headers.get("content-type") || "")) throw new HttpError(415, "Send JSON.");
  if (Number(req.headers.get("content-length") || 0) > 64_000) throw new HttpError(413, "That request is too big.");
  try { return await req.json(); } catch { throw new HttpError(400, "That request couldn't be read."); }
}
export function sameOrigin(req, url) {
  const o = req.headers.get("origin");
  if (o && o !== url.origin) throw new HttpError(403, "Requests must come from this site.");
}
export async function limited(env, req, key) {
  if (!env.RL) return;
  const { success } = await env.RL.limit({ key: `${key}:${req.headers.get("cf-connecting-ip") || "local"}` });
  if (!success) throw new HttpError(429, "Slow down a little and try again.");
}
export const ADDR = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
export function addr(v, what = "address") {
  if (typeof v !== "string" || !ADDR.test(v)) throw new HttpError(400, `That isn't a valid ${what}.`);
  return v;
}
// Geoblock (D7): browsing is fine, building any transaction is refused.
export function blocked(env, req) {
  const c = req.cf?.country || "";
  return String(env.BLOCKED_COUNTRIES || "").split(",").map((s) => s.trim()).filter(Boolean).includes(c);
}
export function refuseBlocked(env, req) {
  if (blocked(env, req)) throw new HttpError(451, "This isn't available in your region.");
}
