// AGENT-REVIEW-1 H1. The browser keeps the new mint (and DBC config) keypair until the create confirms, so a retry
// after an unknown or failed send rebuilds the SAME coin and only one can land (launchlab.js "review 5, N8",
// dbc.js "S1", launch.js keeps s.mint until sendSigned returns). The agent tools say the opposite: "a fresh keypair
// ... (never reuse one)" plus "Never send the same signed transaction twice". An agent whose create came back unknown
// therefore relaunches with a new key: a second coin, a second dev buy (up to 50 SOL on pump.fun), second fees.
import { test } from "node:test";
import assert from "node:assert/strict";
import { TOOLS } from "../../src/agent/index.js";

const KEYS = [["launch_pumpfun_build", "mint"], ["launchlab_launch_build", "mint"], ["meteora_pool_build", "mint"], ["dbc_launch_build", "mint"], ["dbc_launch_build", "configKey"]];
const SAME = /same (\w+ )?(key ?pair|key)\b/i;

for (const [name, key] of KEYS) {
  test(`H1 ${name}.${key}: a retry of the same launch reuses the same keypair`, () => {
    const d = TOOLS.get(name), field = d.input.properties[key].description;
    assert.doesNotMatch(field, /\(never reuse one\)/i, `${name}.${key} tells the agent never to reuse the key, so a retry after an unknown create makes a second coin`);
    assert.match(`${field} ${d.next || ""}`, SAME, `${name}: must say to retry with the same ${key} keypair until the create is confirmed failed or its blockhash has expired`);
  });
}
