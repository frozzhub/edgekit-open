// AGENT-REVIEW-1 M5 and L1, dbc_launch_build.
// M5: in mode config the config belongs to someone else. Its poolCreationFee (route limit up to 100 SOL) is paid by the
// launcher to the config's partner, and its fee settings apply to the dev buy. The browser shows "Pool creation fee
// X SOL, paid by whoever launches" and costLamports before the wallet opens (public/tools/dbc.js); the agent tool never
// says to read summary.costLamports or summary.settings.poolCreationFee before signing.
// L1: when the own-curve config transaction landed but the second one fails, the browser says to launch again on
// "Existing config" with the config address; the agent's next stops at step 3 with no way back.
import { test } from "node:test";
import assert from "node:assert/strict";
import { TOOLS } from "../../src/agent/index.js";

const d = TOOLS.get("dbc_launch_build"), t = `${d.description} ${d.next}`;
test("M5 dbc_launch_build tells the agent to check costLamports before signing", () => assert.match(t, /costLamports/));
test("M5 dbc_launch_build warns about a config's pool creation fee", () => assert.match(t, /creation fee|poolCreationFee/i));
test("L1 dbc_launch_build says how to finish after the config landed but the coin didn't", () => assert.match(d.next, /mode (")?config(")?.*(config|configKey)|existing config/i));

test("two-step DBC: the agent is told the build's cost covers step 1 only and dbc_launch_check gives step 2's", () => {
  assert.match(t, /covers step 1 only/);
  assert.match(TOOLS.get("dbc_launch_check").description, /costLamports/);
});
