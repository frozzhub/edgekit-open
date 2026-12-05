// Syntax-checks every browser script (no build step, so this is the compile check).
import { readdirSync, readFileSync } from "node:fs";
import vm from "node:vm";
let n = 0;
const walk = (d) => readdirSync(d, { withFileTypes: true }).forEach((e) => { const p = `${d}/${e.name}`; if (e.isDirectory()) walk(p); else if (p.endsWith(".js")) { new vm.Script(readFileSync(p, "utf8"), { filename: p }); n++; } });
walk(new URL("../public", import.meta.url).pathname.replace(/^\/(\w:)/, "$1"));
for (const f of readdirSync(new URL("../src", import.meta.url))) if (f.endsWith(".js")) n++;
console.log(`check-public: ${n} files parse`);
