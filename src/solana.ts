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
import {
  findAssociatedTokenPda,
  getCreateAssociatedTokenIdempotentInstruction,
  getTransferCheckedInstruction,
  TOKEN_PROGRAM_ADDRESS,
} from "@solana-program/token";
import { formatAmount } from "./amount.js";
import { EURC_DECIMALS, EURC_MINT } from "./config.js";

type SolanaRpc = ReturnType<typeof createSolanaRpc>;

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

export async function eurcAta(owner: Address): Promise<Address> {
  const [ata] = await findAssociatedTokenPda({
    owner,
    mint: EURC_MINT,
    tokenProgram: TOKEN_PROGRAM_ADDRESS,
  });
  return ata;
}

interface ParsedTokenAccount {
  mint: string;
  owner: string;
  amount: bigint;
}

/** Reads an account and returns the token data if it is an SPL token account. */
async function readAccount(
  rpc: SolanaRpc,
  addr: Address,
): Promise<{ exists: boolean; owner?: string; token?: ParsedTokenAccount }> {
  const { value } = await rpc.getAccountInfo(addr, { encoding: "jsonParsed" }).send();
  if (!value) return { exists: false };
  const data = value.data as unknown as {
    parsed?: { type?: string; info?: { mint: string; owner: string; tokenAmount: { amount: string } } };
  };
  const info = data.parsed?.type === "account" ? data.parsed.info : undefined;
  return {
    exists: true,
    owner: value.owner,
    token: info && { mint: info.mint, owner: info.owner, amount: BigInt(info.tokenAmount.amount) },
  };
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
 * Resolves the destination account. `to` is normally a wallet address; then its
 * EURC account (ATA) is used. If an EURC token account is passed directly, the payment goes there.
 */
export async function resolveDestination(rpc: SolanaRpc, to: Address): Promise<Destination> {
  const acc = await readAccount(rpc, to);
  if (acc.owner === TOKEN_PROGRAM_ADDRESS) {
    if (!acc.token) throw new Error(`${to} is a token mint, not a wallet address.`);
    if (acc.token.mint !== EURC_MINT) {
      throw new Error(`${to} is a token account for a different token (${acc.token.mint}), not for EURC.`);
    }
    return { tokenAccount: to, owner: acc.token.owner as Address, needsCreation: false };
  }
  const tokenAccount = await eurcAta(to);
  const ata = await readAccount(rpc, tokenAccount);
  return { tokenAccount, owner: to, needsCreation: !ata.exists };
}

/** Builds the instructions for an EURC transfer: create the recipient account if needed, transfer, memo. */
export function buildTransferInstructions(
  sender: TransactionSigner,
  source: Address,
  dest: Destination,
  amount: bigint,
  memo?: string,
): Instruction[] {
  const instructions: Instruction[] = [];
  if (dest.needsCreation) {
    instructions.push(
      getCreateAssociatedTokenIdempotentInstruction({
        payer: sender,
        ata: dest.tokenAccount,
        owner: dest.owner,
        mint: EURC_MINT,
        tokenProgram: TOKEN_PROGRAM_ADDRESS,
      }),
    );
  }
  instructions.push(
    getTransferCheckedInstruction({
      source,
      mint: EURC_MINT,
      destination: dest.tokenAccount,
      authority: sender,
      amount,
      decimals: EURC_DECIMALS,
    }),
  );
  if (memo) instructions.push(getAddMemoInstruction({ memo }));
  return instructions;
}

export async function sendEurc(
  rpc: SolanaRpc,
  sender: KeyPairSigner,
  dest: Destination,
  amount: bigint,
  memo?: string,
): Promise<Signature> {
  const { lamports: sol, eurc, ata: source } = await getBalances(rpc, sender.address);
  if (eurc < amount) {
    throw new Error(
      `Insufficient EURC balance: available ${formatAmount(eurc, EURC_DECIMALS)} EURC, required ${formatAmount(amount, EURC_DECIMALS)} EURC.`,
    );
  }
  const needed = TX_FEE_LAMPORTS + (dest.needsCreation ? ATA_RENT_LAMPORTS : 0n);
  if (sol < needed) {
    throw new Error(
      `Not enough SOL for fees: available ${formatSol(sol)} SOL, about ${formatSol(needed)} SOL required` +
        (dest.needsCreation ? " (including rent for the recipient's new EURC account)." : "."),
    );
  }
  return sendInstructions(rpc, sender, buildTransferInstructions(sender, source, dest, amount, memo));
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
