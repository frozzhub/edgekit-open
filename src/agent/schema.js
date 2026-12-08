// A small JSON Schema check for agent tool input: the subset the definitions use (type, enum, pattern, min/max,
// items, properties, required, additionalProperties: false, default). Routes validate again; this one gives an agent
// a clear message naming the field before any route runs.
import { HttpError } from "../http.js";

const fail = (at, msg) => { throw new HttpError(400, `${at} ${msg}`); };
const kindOf = (v) => (Array.isArray(v) ? "array" : v === null ? "null" : typeof v);

export function check(s, v, at = "input") {
  if (v === undefined && s.default !== undefined) v = structuredClone(s.default);
  if (v === undefined) return undefined; // optional and left out; "required" is checked by the parent object
  const t = s.type;
  if (t === "integer") { if (!Number.isInteger(v)) fail(at, "must be a whole number."); }
  else if (t === "number") { if (typeof v !== "number" || !Number.isFinite(v)) fail(at, "must be a number."); }
  else if (t && kindOf(v) !== t) fail(at, `must be ${t === "array" || t === "object" ? "an" : "a"} ${t}.`);
  if (s.enum && !s.enum.includes(v)) fail(at, `must be one of: ${s.enum.join(", ")}.`);
  if (typeof v === "string") {
    if (s.minLength != null && v.length < s.minLength) fail(at, `must be at least ${s.minLength} characters.`);
    if (s.maxLength != null && v.length > s.maxLength) fail(at, `must be at most ${s.maxLength} characters.`);
    if (s.pattern && !new RegExp(s.pattern).test(v)) fail(at, s.patternHint ? `must be ${s.patternHint}.` : "isn't in the right format.");
  }
  if (typeof v === "number") {
    if (s.minimum != null && v < s.minimum) fail(at, `must be at least ${s.minimum}.`);
    if (s.maximum != null && v > s.maximum) fail(at, `must be at most ${s.maximum}.`);
  }
  if (Array.isArray(v)) {
    if (s.minItems != null && v.length < s.minItems) fail(at, `needs at least ${s.minItems} items.`);
    if (s.maxItems != null && v.length > s.maxItems) fail(at, `takes at most ${s.maxItems} items.`);
    if (s.items) v = v.map((x, i) => check(s.items, x, `${at}[${i}]`));
  }
  if (kindOf(v) === "object" && (s.properties || s.required || s.additionalProperties === false)) {
    const props = s.properties || {}, out = {};
    for (const k of Object.keys(v)) if (!(k in props) && s.additionalProperties === false) fail(`${at}.${k}`, "isn't a field this tool takes.");
    for (const k of s.required || []) if (v[k] === undefined && props[k]?.default === undefined) fail(`${at}.${k}`, "is required.");
    for (const [k, ps] of Object.entries(props)) { const x = check(ps, v[k], `${at}.${k}`); if (x !== undefined) out[k] = x; }
    for (const k of Object.keys(v)) if (!(k in props)) out[k] = v[k];
    return out;
  }
  return v;
}

// Schemas sent to agents leave out our private hint field.
export function publicSchema(s) {
  return JSON.parse(JSON.stringify(s, (k, v) => (k === "patternHint" ? undefined : v)));
}
