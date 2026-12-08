// Schema pieces every definition file shares. patternHint is ours (shown in errors, stripped before agents see it).
export const ADDR = "^[1-9A-HJ-NP-Za-km-z]{32,44}$";
export const SIG = "^[1-9A-HJ-NP-Za-km-z]{64,90}$";
export const RAW = "^[0-9]{1,20}$";
export const B64 = "^[A-Za-z0-9+/]+={0,2}$";
export const SOL = "So11111111111111111111111111111111111111112";

export const wallet = (description = "Wallet address") => ({ type: "string", pattern: ADDR, patternHint: "a Solana address", description });
export const mint = (description = "Token mint address") => ({ type: "string", pattern: ADDR, patternHint: "a token mint address", description });
export const raw = (description = "Amount as a raw integer in the token's smallest unit (lamports for SOL)") => ({ type: "string", pattern: RAW, patternHint: "a whole number as a string, in the token's smallest unit", description });
export const bps = (description = "Basis points (100 = 1%)", maximum = 10000) => ({ type: "integer", minimum: 0, maximum, description });
export const text = (description, maxLength = 200) => ({ type: "string", maxLength, description });
export const signedTx = (description = "The signed transaction, base64") => ({ type: "string", pattern: B64, maxLength: 4000, patternHint: "a base64 transaction", description });
export const obj = (properties, required = []) => ({ type: "object", properties, required, additionalProperties: false });
