// A D1 stand-in on node:sqlite with the real migrations, so tests run the SQL as written (unique keys,
// CHECK constraints, all-or-nothing batches). `hook(kind, sql)` runs before every write: the crash harness throws
// from it to kill the process at that write.
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";

const MIG = new URL("../migrations/", import.meta.url);

export function makeD1({ hook = null, file = ":memory:" } = {}) {
  const db = new DatabaseSync(file);
  const fresh = !db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").get();
  if (fresh) for (const f of readdirSync(MIG).filter((f) => f.endsWith(".sql")).sort()) db.exec(readFileSync(new URL(f, MIG), "utf8"));
  const plain = (r) => (r ? { ...r } : null);
  const isWrite = (sql) => !/^\s*select/i.test(sql);
  const stmt = (sql, args = []) => ({
    sql, args,
    bind: (...a) => stmt(sql, a),
    async run() { if (isWrite(sql)) d1.hook?.("write", sql); const r = db.prepare(sql).run(...args); return { success: true, meta: { changes: r.changes } }; },
    async all() { return { results: db.prepare(sql).all(...args).map(plain) }; },
    async first(col) { const r = plain(db.prepare(sql).get(...args)); return col ? r?.[col] ?? null : r; },
  });
  const d1 = {
    hook, raw: db,
    prepare: (sql) => stmt(sql),
    async batch(list) {
      d1.hook?.("batch", list.map((s) => s.sql.slice(0, 40)).join(" | "));
      db.exec("BEGIN");
      try {
        const out = list.map((s) => { const r = db.prepare(s.sql); return /^\s*select/i.test(s.sql) ? { results: r.all(...s.args).map(plain) } : { success: true, meta: { changes: r.run(...s.args).changes } }; });
        db.exec("COMMIT");
        return out;
      } catch (e) { db.exec("ROLLBACK"); throw e; }
    },
  };
  return d1;
}
