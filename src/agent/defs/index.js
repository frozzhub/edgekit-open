// Every agent tool definition file. Each group owns one file; see docs/AGENT-API.md for the format.
import trade from "./trade.js";
import market from "./market.js";
import wallets from "./wallets.js";
import launch from "./launch.js";
import create from "./create.js";

export default [...trade, ...market, ...wallets, ...launch, ...create];
