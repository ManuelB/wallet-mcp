import {
  appendTransactionMessageInstructions,
  createDefaultRpcTransport,
  createSolanaRpc,
  createSolanaRpcFromTransport,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  getSignatureFromTransaction,
  isSolanaError,
  lamports,
  pipe,
  setTransactionMessageFeePayerSigner,
  isAddress,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
  SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR,
  type Address,
  type Instruction,
  type RequestAirdropApi,
  type Rpc,
  type KeyPairSigner,
  type Signature,
  type TransactionSigner,
} from "@solana/kit";
import { getAddMemoInstruction } from "@solana-program/memo";
import { getTransferSolInstruction, SYSTEM_PROGRAM_ADDRESS } from "@solana-program/system";
import {
  findAssociatedTokenPda,
  getCreateAssociatedTokenIdempotentInstruction,
  getTransferCheckedInstruction,
  TOKEN_PROGRAM_ADDRESS,
} from "@solana-program/token";
import { formatAmount } from "./amount.js";
import { EURC_DECIMALS, EURC_MINT, SOL, SOL_DECIMALS } from "./config.js";

type SolanaRpc = ReturnType<typeof createSolanaRpc>;

/** Token-2022 ("Token Extensions"); its token accounts work like those of the classic program. */
export const TOKEN_2022_PROGRAM_ADDRESS = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb" as Address;
const TOKEN_PROGRAMS: readonly string[] = [TOKEN_PROGRAM_ADDRESS, TOKEN_2022_PROGRAM_ADDRESS];

/** Something the wallet can send: SOL itself or an SPL token. */
export type Asset =
  | { kind: "sol"; symbol: string; decimals: number; key: string }
  | { kind: "token"; symbol: string; decimals: number; key: string; mint: Address; tokenProgram: Address };
export type TokenAsset = Extract<Asset, { kind: "token" }>;

export const SOL_ASSET: Asset = { kind: "sol", symbol: SOL, decimals: SOL_DECIMALS, key: SOL };
export const EURC_ASSET: TokenAsset = {
  kind: "token",
  symbol: "EURC",
  decimals: EURC_DECIMALS,
  key: EURC_MINT,
  mint: EURC_MINT,
  tokenProgram: TOKEN_PROGRAM_ADDRESS,
};

const LAMPORTS_PER_SOL = 1_000_000_000n;
/** Rent for a new token account (165 bytes) plus transaction fee. */
const ATA_RENT_LAMPORTS = 2_039_280n;
const TX_FEE_LAMPORTS = 5_000n;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * RPC client with retries on throttling (HTTP 429); public endpoints throttle heavily.
 * This is safe for sendTransaction too: the same signed transaction is executed at most once.
 */
export function makeRpc(url: string): SolanaRpc {
  const base = createDefaultRpcTransport({ url });
  const transport = (async (...args: Parameters<typeof base>) => {
    for (let attempt = 0; ; attempt++) {
      try {
        return await base(...args);
      } catch (e) {
        const throttled = isSolanaError(e, SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR) && e.context.statusCode === 429;
        if (!throttled || attempt >= 4) throw e;
        await sleep(500 * 2 ** attempt);
      }
    }
  }) as typeof base;
  return createSolanaRpcFromTransport(transport) as SolanaRpc;
}

export async function tokenAta(owner: Address, asset: TokenAsset): Promise<Address> {
  const [ata] = await findAssociatedTokenPda({ owner, mint: asset.mint, tokenProgram: asset.tokenProgram });
  return ata;
}

export const eurcAta = (owner: Address) => tokenAta(owner, EURC_ASSET);

interface ParsedTokenAccount {
  mint: string;
  owner: string;
  amount: bigint;
}

/** Reads an account and returns the token data if it is an SPL token account. */
async function readAccount(
  rpc: SolanaRpc,
  addr: Address,
): Promise<{ exists: boolean; owner?: string; token?: ParsedTokenAccount; mintDecimals?: number }> {
  const { value } = await rpc.getAccountInfo(addr, { encoding: "jsonParsed" }).send();
  if (!value) return { exists: false };
  const data = value.data as unknown as {
    parsed?: {
      type?: string;
      info?: { mint: string; owner: string; tokenAmount: { amount: string }; decimals: number };
    };
  };
  const info = data.parsed?.type === "account" ? data.parsed.info : undefined;
  return {
    exists: true,
    owner: value.owner,
    token: info && { mint: info.mint, owner: info.owner, amount: BigInt(info.tokenAmount.amount) },
    mintDecimals: data.parsed?.type === "mint" ? data.parsed.info?.decimals : undefined,
  };
}

/**
 * Resolves what the caller names as currency: "SOL", "EURC" or the mint address of any
 * SPL token. Decimals and token program of a mint are read from the chain, never guessed.
 */
export async function resolveAsset(rpc: SolanaRpc, currency: string): Promise<Asset> {
  const name = currency.trim();
  const upper = name.toUpperCase();
  if (upper === SOL) return SOL_ASSET;
  if (upper === "EURC" || name === EURC_MINT) return EURC_ASSET;
  if (!isAddress(name)) {
    throw new Error(
      `Unknown currency "${currency}". Use "SOL", "EURC" or the mint address of an SPL token ` +
        "(a symbol alone does not identify a token: anyone can create one with the same name).",
    );
  }
  const acc = await readAccount(rpc, name);
  if (!acc.exists) throw new Error(`There is no token mint at ${name} on this cluster.`);
  if (!TOKEN_PROGRAMS.includes(acc.owner ?? "") || acc.mintDecimals === undefined) {
    throw new Error(`${name} is not the mint address of an SPL token.`);
  }
  return {
    kind: "token",
    symbol: `${name.slice(0, 4)}…${name.slice(-4)}`,
    decimals: acc.mintDecimals,
    key: name,
    mint: name,
    tokenProgram: acc.owner as Address,
  };
}

/** Balance of a token in the owner's associated token account. */
export async function getTokenBalance(rpc: SolanaRpc, owner: Address, asset: TokenAsset) {
  const ata = await tokenAta(owner, asset);
  const acc = await readAccount(rpc, ata);
  return { amount: acc.token?.amount ?? 0n, ata };
}

export async function getBalances(rpc: SolanaRpc, owner: Address) {
  const ata = await eurcAta(owner);
  const [sol, acc] = await Promise.all([
    rpc.getBalance(owner, { commitment: "confirmed" }).send(),
    readAccount(rpc, ata),
  ]);
  return { lamports: BigInt(sol.value), eurc: acc.token?.amount ?? 0n, ata };
}

export function formatSol(l: bigint): string {
  return (Number(l) / Number(LAMPORTS_PER_SOL)).toFixed(6).replace(/\.?0+$/, "") || "0";
}

const json = (v: unknown) => JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x));

/**
 * Polls for confirmation, without WebSocket, so that any HTTP RPC provider works.
 * Aborts once the blockhash has expired; after that the transaction can no longer be executed.
 */
async function waitForConfirmation(rpc: SolanaRpc, signature: Signature, lastValidBlockHeight: bigint) {
  for (;;) {
    const { value } = await rpc.getSignatureStatuses([signature]).send();
    const status = value[0];
    if (status) {
      if (status.err) throw new Error(`The transaction ${signature} failed: ${json(status.err)}`);
      if (status.confirmationStatus === "confirmed" || status.confirmationStatus === "finalized") return;
    }
    const height = await rpc.getBlockHeight({ commitment: "confirmed" }).send();
    if (height > lastValidBlockHeight) {
      throw new Error(
        `The transaction ${signature} was not confirmed in time and has expired. Nothing was transferred.`,
      );
    }
    await sleep(1000);
  }
}

async function sendInstructions(rpc: SolanaRpc, payer: KeyPairSigner, instructions: Instruction[]): Promise<Signature> {
  const { value: blockhash } = await rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(payer, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(blockhash, m),
    (m) => appendTransactionMessageInstructions(instructions, m),
  );
  const tx = await signTransactionMessageWithSigners(message);
  const signature = getSignatureFromTransaction(tx);
  // The RPC node's preflight simulation catches errors before fees are incurred.
  await rpc
    .sendTransaction(getBase64EncodedWireTransaction(tx), { encoding: "base64", preflightCommitment: "confirmed" })
    .send();
  await waitForConfirmation(rpc, signature, blockhash.lastValidBlockHeight);
  return signature;
}

export interface Destination {
  /** Token account the transfer goes to. */
  tokenAccount: Address;
  /** Owner of the token account. */
  owner: Address;
  /** true if the token account is only created with this transfer. */
  needsCreation: boolean;
}

/**
 * Resolves the destination account of a token transfer. `to` is normally a wallet address;
 * then its associated token account is used. If a token account for this token is passed
 * directly, the payment goes there.
 */
export async function resolveTokenDestination(rpc: SolanaRpc, to: Address, asset: TokenAsset): Promise<Destination> {
  const acc = await readAccount(rpc, to);
  if (TOKEN_PROGRAMS.includes(acc.owner ?? "")) {
    if (!acc.token) throw new Error(`${to} is a token mint, not a wallet address.`);
    if (acc.token.mint !== asset.mint) {
      throw new Error(`${to} is a token account for a different token (${acc.token.mint}), not for ${asset.symbol}.`);
    }
    return { tokenAccount: to, owner: acc.token.owner as Address, needsCreation: false };
  }
  const tokenAccount = await tokenAta(to, asset);
  const ata = await readAccount(rpc, tokenAccount);
  return { tokenAccount, owner: to, needsCreation: !ata.exists };
}

export const resolveDestination = (rpc: SolanaRpc, to: Address) => resolveTokenDestination(rpc, to, EURC_ASSET);

/** Builds the instructions for a token transfer: create the recipient account if needed, transfer, memo. */
export function buildTokenTransferInstructions(
  sender: TransactionSigner,
  source: Address,
  dest: Destination,
  amount: bigint,
  asset: TokenAsset,
  memo?: string,
): Instruction[] {
  const instructions: Instruction[] = [];
  if (dest.needsCreation) {
    instructions.push(
      getCreateAssociatedTokenIdempotentInstruction({
        payer: sender,
        ata: dest.tokenAccount,
        owner: dest.owner,
        mint: asset.mint,
        tokenProgram: asset.tokenProgram,
      }),
    );
  }
  instructions.push(
    getTransferCheckedInstruction(
      {
        source,
        mint: asset.mint,
        destination: dest.tokenAccount,
        authority: sender,
        amount,
        decimals: asset.decimals,
      },
      { programAddress: asset.tokenProgram },
    ),
  );
  if (memo) instructions.push(getAddMemoInstruction({ memo }));
  return instructions;
}

export const buildTransferInstructions = (
  sender: TransactionSigner,
  source: Address,
  dest: Destination,
  amount: bigint,
  memo?: string,
) => buildTokenTransferInstructions(sender, source, dest, amount, EURC_ASSET, memo);

export async function sendToken(
  rpc: SolanaRpc,
  sender: KeyPairSigner,
  asset: TokenAsset,
  dest: Destination,
  amount: bigint,
  memo?: string,
): Promise<Signature> {
  const [{ value: sol }, { amount: balance, ata: source }] = await Promise.all([
    rpc.getBalance(sender.address, { commitment: "confirmed" }).send(),
    getTokenBalance(rpc, sender.address, asset),
  ]);
  if (balance < amount) {
    throw new Error(
      `Insufficient ${asset.symbol} balance: available ${formatAmount(balance, asset.decimals)} ${asset.symbol}, ` +
        `required ${formatAmount(amount, asset.decimals)} ${asset.symbol}.`,
    );
  }
  const needed = TX_FEE_LAMPORTS + (dest.needsCreation ? ATA_RENT_LAMPORTS : 0n);
  if (BigInt(sol) < needed) {
    throw new Error(
      `Not enough SOL for fees: available ${formatSol(BigInt(sol))} SOL, about ${formatSol(needed)} SOL required` +
        (dest.needsCreation ? ` (including rent for the recipient's new ${asset.symbol} account).` : "."),
    );
  }
  return sendInstructions(rpc, sender, buildTokenTransferInstructions(sender, source, dest, amount, asset, memo));
}

export const sendEurc = (rpc: SolanaRpc, sender: KeyPairSigner, dest: Destination, amount: bigint, memo?: string) =>
  sendToken(rpc, sender, EURC_ASSET, dest, amount, memo);

export function buildSolTransferInstructions(
  sender: TransactionSigner,
  to: Address,
  amount: bigint,
  memo?: string,
): Instruction[] {
  const instructions: Instruction[] = [getTransferSolInstruction({ source: sender, destination: to, amount })];
  if (memo) instructions.push(getAddMemoInstruction({ memo }));
  return instructions;
}

const sol = (l: bigint) => formatAmount(l, SOL_DECIMALS);

/**
 * Checks a SOL transfer against what the network would reject anyway, with a readable reason:
 * an account must hold either nothing or at least the rent-exempt minimum.
 */
export function checkSolTransfer(p: {
  balance: bigint;
  amount: bigint;
  rentMinimum: bigint;
  recipientBalance: bigint;
}): void {
  const needed = p.amount + TX_FEE_LAMPORTS;
  if (p.balance < needed) {
    throw new Error(
      `Insufficient SOL balance: available ${sol(p.balance)} SOL, required ${sol(needed)} SOL including the fee.`,
    );
  }
  const left = p.balance - needed;
  if (left > 0n && left < p.rentMinimum) {
    throw new Error(
      `The transfer would leave ${sol(left)} SOL in the wallet, less than the network's minimum balance of ` +
        `${sol(p.rentMinimum)} SOL. Send less, or everything except the fee.`,
    );
  }
  if (p.recipientBalance + p.amount < p.rentMinimum) {
    throw new Error(
      `The recipient account would hold less than the network's minimum balance of ${sol(p.rentMinimum)} SOL. ` +
        `Send at least ${sol(p.rentMinimum - p.recipientBalance)} SOL.`,
    );
  }
}

/** Sends SOL to a wallet address. `to` must not be a token account or a program. */
export async function sendSol(
  rpc: SolanaRpc,
  sender: KeyPairSigner,
  to: Address,
  amount: bigint,
  memo?: string,
): Promise<Signature> {
  const [{ value: balance }, recipient, rentMinimum] = await Promise.all([
    rpc.getBalance(sender.address, { commitment: "confirmed" }).send(),
    rpc.getAccountInfo(to, { encoding: "base64" }).send(),
    rpc.getMinimumBalanceForRentExemption(0n).send(),
  ]);
  if (recipient.value && recipient.value.owner !== SYSTEM_PROGRAM_ADDRESS) {
    throw new Error(
      `${to} is not a wallet address (the account belongs to the program ${recipient.value.owner}). ` +
        "SOL is only sent to wallet addresses.",
    );
  }
  checkSolTransfer({
    balance: BigInt(balance),
    amount,
    rentMinimum: BigInt(rentMinimum),
    recipientBalance: BigInt(recipient.value?.lamports ?? 0n),
  });
  return sendInstructions(rpc, sender, buildSolTransferInstructions(sender, to, amount, memo));
}

/** Requests devnet SOL for transaction fees. */
export async function airdropSol(rpc: SolanaRpc, to: Address, sol = 1n): Promise<Signature> {
  // requestAirdrop only exists on test clusters; the general RPC type does not include the method.
  const signature = await (rpc as unknown as Rpc<RequestAirdropApi>)
    .requestAirdrop(to, lamports(sol * LAMPORTS_PER_SOL), { commitment: "confirmed" })
    .send();
  const height = await rpc.getBlockHeight({ commitment: "confirmed" }).send();
  await waitForConfirmation(rpc, signature, height + 150n);
  return signature;
}

/**
 * Requests devnet EURC through Circle's faucet API (requires a Circle API key).
 * The credit is asynchronous and usually takes a few seconds.
 */
export async function circleFaucetDrip(apiKey: string, to: Address): Promise<void> {
  const res = await fetch("https://api.circle.com/v1/faucet/drips", {
    method: "POST",
    headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
    body: JSON.stringify({ address: to, blockchain: "SOL-DEVNET", native: false, usdc: false, eurc: true }),
  });
  if (!res.ok) {
    throw new Error(`The Circle faucet responded with HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
  }
}
