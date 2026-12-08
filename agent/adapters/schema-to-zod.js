// JSON Schema (the subset edgekit tools use) -> zod. Pass your own `z` so this file has no dependency.
// Tested against zod 4.6 (also works with zod 3: only z.object/string/number/boolean/array/enum are used).
// Handles: object (properties, required, additionalProperties:false), string (pattern, minLength, maxLength, enum),
// integer/number (minimum, maximum), boolean, array (items, minItems, maxItems), default, description.
// Unknown keywords (e.g. patternHint) are ignored; an unknown type becomes z.any().
export function schemaToZod(z, s = {}) {
  let t;
  switch (s.type) {
    case "object": {
      const req = new Set(s.required || []);
      const shape = {};
      for (const [k, v] of Object.entries(s.properties || {})) {
        const f = schemaToZod(z, v);
        shape[k] = req.has(k) ? f : f.optional();
      }
      t = z.object(shape);
      if (s.additionalProperties === false) t = t.strict();
      break;
    }
    case "string":
      if (s.enum) { t = z.enum(s.enum); break; }
      t = z.string();
      if (s.minLength != null) t = t.min(s.minLength);
      if (s.maxLength != null) t = t.max(s.maxLength);
      if (s.pattern) t = t.regex(new RegExp(s.pattern));
      break;
    case "integer": case "number":
      t = z.number();
      if (s.type === "integer") t = t.int();
      if (s.minimum != null) t = t.min(s.minimum);
      if (s.maximum != null) t = t.max(s.maximum);
      break;
    case "boolean": t = z.boolean(); break;
    case "array":
      t = z.array(schemaToZod(z, s.items || {}));
      if (s.minItems != null) t = t.min(s.minItems);
      if (s.maxItems != null) t = t.max(s.maxItems);
      break;
    default: t = z.any();
  }
  if (s.default !== undefined) t = t.default(s.default);
  return s.description ? t.describe(s.description) : t;
}
