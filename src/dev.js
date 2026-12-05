// Dev tools (T13): read a coin's authorities and metadata; build an unsigned tx that revokes the mint or freeze
// authority. The wallet must be the current authority, the fee payer and the only signer. The server never signs.
import { PublicKey, VersionedTransaction, ComputeBudgetProgram, ComputeBudgetInstruction, TransactionInstruction } from "@solana/web3.js";
import { AuthorityType, ExtensionType, createSetAuthorityInstruction, decodeSetAuthorityInstruction, getExtensionData, getDefaultAccountState, AccountState, TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID } from "@solana/spl-token";
import { HttpError } from "./http.js";
import { rpcCall } from "./rpc.js";
import { readMint, pubkey, pack } from "./tools.js";

// Copied from @pump-fun/pump-sdk dist/esm/index.js:31181 (MPL_TOKEN_METADATA_PROGRAM_ID; not exported there).
export const METADATA_PROGRAM_ID = new PublicKey("metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s");
const C = { commitment: "confirmed" };
const KIND = { mint: AuthorityType.MintTokens, freeze: AuthorityType.FreezeAccount };
const MAX_PRIORITY_LAMPORTS = 100_000n; // 0.0001 SOL; a revoke never needs more (review 3, M5)
const CU_SET_AUTHORITY = 5_000; // generous; SetAuthority uses ~3k on Token-2022

const isDefault = (b) => b.every((x) => x === 0);
// Borsh string reader over a Buffer; returns [text, next offset]. Throws on a bad length.
function str(buf, o) {
  const n = buf.readUInt32LE(o);
  if (n > 1_000 || o + 4 + n > buf.length) throw new Error("bad string");
  return [buf.subarray(o + 4, o + 4 + n).toString("utf8").replace(/\0+$/, ""), o + 4 + n];
}

// Metaplex Token Metadata account → {name, symbol, uri, updateAuthority, mutable}. Layout: key u8, update_authority,
// mint, name, symbol, uri, seller_fee u16, creators Option<Vec<{32,u8,u8}>>, primary_sale bool, is_mutable bool.
export function parseMetaplex(buf, mint) {
  if (buf.length < 65 || buf[0] !== 4) return null; // 4 = MetadataV1
  if (!buf.subarray(33, 65).equals(mint.toBuffer())) return null;
  const ua = buf.subarray(1, 33);
  let o = 65, name, symbol, uri, mutable = null;
  [name, o] = str(buf, o); [symbol, o] = str(buf, o); [uri, o] = str(buf, o);
  o += 2;
  if (buf[o] === 1) { const n = buf.readUInt32LE(o + 1); o += 5 + n * 34; } else o += 1;
  o += 1;
  if (o < buf.length) mutable = buf[o] === 1;
  return { source: "Metaplex", name, symbol, uri, updateAuthority: isDefault(ua) ? null : new PublicKey(ua).toBase58(), mutable };
}
// Token-2022 TokenMetadata extension: update_authority (32, zero = none), mint, name, symbol, uri, extra.
export function parseT22Meta(buf) {
  if (!buf || buf.length < 64) return null;
  const ua = buf.subarray(0, 32);
  let o = 64, name, symbol, uri;
  [name, o] = str(buf, o); [symbol, o] = str(buf, o); [uri, o] = str(buf, o);
  return { source: "Token-2022", name, symbol, uri, updateAuthority: isDefault(ua) ? null : new PublicKey(ua).toBase58(), mutable: !isDefault(ua) };
}

export async function token(env, mintStr) {
  const m = await readMint(env, mintStr);
  let metadata = null;
  if (m.exts.includes(ExtensionType.TokenMetadata)) { try { metadata = parseT22Meta(getExtensionData(ExtensionType.TokenMetadata, m.mint.tlvData)); } catch {} }
  if (!metadata) {
    const pda = PublicKey.findProgramAddressSync([Buffer.from("metadata"), METADATA_PROGRAM_ID.toBuffer(), m.pk.toBuffer()], METADATA_PROGRAM_ID)[0];
    const a = (await rpcCall(env, "getAccountInfo", [pda.toBase58(), { encoding: "base64", ...C }])).value;
    if (a && a.owner === METADATA_PROGRAM_ID.toBase58()) { try { metadata = parseMetaplex(Buffer.from(a.data[0], "base64"), m.pk); } catch {} }
  }
  return {
    mint: m.pk.toBase58(), program: m.program.equals(TOKEN_2022_PROGRAM_ID) ? "Token-2022" : "Token", programId: m.program.toBase58(),
    decimals: m.mint.decimals, supply: String(m.mint.supply),
    mintAuthority: m.mint.mintAuthority?.toBase58() || null, freezeAuthority: m.mint.freezeAuthority?.toBase58() || null,
    metadata,
  };
}

// The built tx must be exactly: compute budget, then one SetAuthority(mint, wallet, kind → none) on the coin's token
// program. Wallet = fee payer and only signer, no lookup tables. Anything else → false.
export function checkRevokeTx(b64, { wallet, mint, program, which }) {
  if (which !== "mint" && which !== "freeze") return false;
  try {
    const tx = VersionedTransaction.deserialize(Buffer.from(b64, "base64"));
    const msg = tx.message, keys = msg.staticAccountKeys;
    if (msg.header.numRequiredSignatures !== 1 || !keys[0].equals(wallet)) return false;
    if (msg.addressTableLookups?.length) return false;
    const ixs = msg.compiledInstructions.map((ix) => new TransactionInstruction({
      programId: keys[ix.programIdIndex], data: Buffer.from(ix.data),
      keys: ix.accountKeyIndexes.map((i) => ({ pubkey: keys[i], isSigner: msg.isAccountSigner(i), isWritable: msg.isAccountWritable(i) })),
    }));
    const cb = ixs.filter((ix) => ix.programId.equals(ComputeBudgetProgram.programId));
    let units = 200_000n, price = 0n;
    for (const ix of cb) {
      const t = ComputeBudgetInstruction.decodeInstructionType(ix);
      if (t === "SetComputeUnitLimit") units = BigInt(ComputeBudgetInstruction.decodeSetComputeUnitLimit(ix).units);
      else if (t === "SetComputeUnitPrice") price = BigInt(ComputeBudgetInstruction.decodeSetComputeUnitPrice(ix).microLamports);
      else return false;
    }
    if (units > 20_000n || (units * price) / 1_000_000n > MAX_PRIORITY_LAMPORTS) return false;
    const main = ixs.filter((ix) => !ix.programId.equals(ComputeBudgetProgram.programId));
    if (main.length !== 1 || !main[0].programId.equals(program)) return false;
    if (![TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID].some((p) => p.equals(program))) return false;
    const d = decodeSetAuthorityInstruction(main[0], program);
    return main[0].keys.length === 2 && d.keys.account.pubkey.equals(mint) && d.keys.currentAuthority.pubkey.equals(wallet)
      && d.keys.currentAuthority.isSigner && d.data.authorityType === KIND[which] && d.data.newAuthority === null;
  } catch { return false; }
}

async function revoke(env, b) {
  const wallet = pubkey(b.wallet, "wallet");
  if (!PublicKey.isOnCurve(wallet.toBytes())) throw new HttpError(400, "That address can't sign, so it isn't a wallet.");
  const which = b.which;
  if (which !== "mint" && which !== "freeze") throw new HttpError(400, "Choose the mint or the freeze authority.");
  const m = await readMint(env, b.mint);
  const now = which === "mint" ? m.mint.mintAuthority : m.mint.freezeAuthority;
  const label = which === "mint" ? "mint authority" : "freeze authority";
  if (!now) throw new HttpError(400, `This coin has no ${label}. It's already revoked.`);
  if (which === "freeze" && m.exts.includes(ExtensionType.DefaultAccountState) && getDefaultAccountState(m.mint)?.state === AccountState.Frozen)
    throw new HttpError(400, "New accounts of this coin start frozen. Revoking the freeze authority would leave every new holder frozen for good, so we won't build it. Change the default account state first.");
  if (!now.equals(wallet)) throw new HttpError(403, `Your wallet isn't this coin's ${label}. Only ${now.toBase58()} can revoke it.`);
  const bh = (await rpcCall(env, "getLatestBlockhash", [C])).value.blockhash;
  const [t] = pack(wallet, [{ ixs: [createSetAuthorityInstruction(m.pk, wallet, KIND[which], null, [], m.program)], cu: CU_SET_AUTHORITY }], bh);
  if (!checkRevokeTx(t.b64, { wallet, mint: m.pk, program: m.program, which })) throw new HttpError(500, "The transaction didn't pass our checks. Nothing was built.");
  const bal = BigInt((await rpcCall(env, "getBalance", [wallet.toBase58(), C])).value);
  if (bal < t.fee) throw new HttpError(400, `Not enough SOL for the network fee. It needs about ${t.fee} lamports.`);
  return { tx: t.b64, summary: { which, mint: m.pk.toBase58(), program: m.program.toBase58(), fee: String(t.fee) } };
}

export async function dev(req, env, url, { body, limited, refuseBlocked, json }) {
  const p = url.pathname, method = req.method;
  const tm = p.match(/^\/api\/dev\/token\/([^/]+)$/);
  if (tm && method === "GET") { await limited(env, req, "dev"); return json(await token(env, tm[1])); }
  if (p === "/api/dev/revoke" && method === "POST") {
    refuseBlocked(env, req);
    await limited(env, req, "dev");
    const b = await body(req);
    if (!b || typeof b !== "object") throw new HttpError(400, "That request couldn't be read.");
    return json(await revoke(env, b));
  }
  throw new HttpError(404, "Not found.");
}
