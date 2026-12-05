import { address, isAddress, type Address } from "@solana/kit";
import { parseAmount } from "./amount.js";

export type Cluster = "devnet" | "mainnet";

/** EURC by Circle: the same mint on devnet and mainnet (verified on-chain, SPL Token, 6 decimals). */
export const EURC_MINT = address("HzwqbKZw8HxMN6bF2yFZNrht3c2iXXzpKcFu7uBEDKtr");
export const EURC_DECIMALS = 6;
export const SOL_DECIMALS = 9;
/** Key of the native currency in the limits; tokens are keyed by their mint address. */
export const SOL = "SOL";
const DEFAULT_SOL_MAX_PER_TX = "0.05";

const DEFAULT_RPC: Record<Cluster, string> = {
  devnet: "https://api.devnet.solana.com",
  mainnet: "https://api.mainnet-beta.solana.com",
};

export interface Config {
  cluster: Cluster;
  rpcUrl: string;
  /** Upper limit per transfer in EURC base units. */
  maxPerTx: bigint;
  /**
   * Upper limit per transfer for every currency that may be sent, as a decimal amount.
   * Key: "SOL" or the mint address of a token. A currency without an entry cannot be sent.
   */
  limits: Map<string, string>;
  /** If set, only these recipients are allowed. */
  allowedRecipients: Set<Address> | null;
  circleApiKey: string | null;
}

/**
 * Parses WALLET_MAX_PER_TX ("SOL=0.05,EURC=100,<mint address>=25") on top of the defaults.
 * The amounts are checked against the currency's decimals when a transfer is made.
 */
export function parseLimits(spec: string, eurcMax: string): Map<string, string> {
  const limits = new Map<string, string>([
    [SOL, DEFAULT_SOL_MAX_PER_TX],
    [EURC_MINT, eurcMax],
  ]);
  for (const entry of spec.split(",").map((s) => s.trim()).filter(Boolean)) {
    const [name, value, ...rest] = entry.split("=").map((s) => s.trim());
    if (!name || !value || rest.length || !/^\d+(\.\d+)?$/.test(value)) {
      throw new Error(`WALLET_MAX_PER_TX: "${entry}" is not of the form CURRENCY=AMOUNT, e.g. "SOL=0.05".`);
    }
    const upper = name.toUpperCase();
    if (upper === SOL) limits.set(SOL, value);
    else if (upper === "EURC") limits.set(EURC_MINT, value);
    else if (isAddress(name)) limits.set(name, value);
    else throw new Error(`WALLET_MAX_PER_TX: "${name}" is neither SOL, EURC nor a token mint address.`);
  }
  return limits;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const cluster = (env.SOLANA_CLUSTER ?? "devnet").toLowerCase();
  if (cluster !== "devnet" && cluster !== "mainnet") {
    throw new Error(`SOLANA_CLUSTER must be "devnet" or "mainnet", not "${cluster}".`);
  }
  const eurcMax = env.EURC_MAX_PER_TX ?? "100";
  const limits = parseLimits(env.WALLET_MAX_PER_TX ?? "", eurcMax);
  parseAmount(limits.get(SOL)!, SOL_DECIMALS); // fail at start, not at the first transfer
  const allow = (env.WALLET_ALLOWED_RECIPIENTS ?? env.EURC_ALLOWED_RECIPIENTS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => address(s));
  return {
    cluster,
    rpcUrl: env.SOLANA_RPC_URL || DEFAULT_RPC[cluster],
    maxPerTx: parseAmount(limits.get(EURC_MINT)!, EURC_DECIMALS),
    limits,
    allowedRecipients: allow.length ? new Set(allow) : null,
    circleApiKey: env.CIRCLE_API_KEY || null,
  };
}

export function explorerUrl(cluster: Cluster, kind: "tx" | "address", id: string): string {
  return `https://explorer.solana.com/${kind}/${id}${cluster === "devnet" ? "?cluster=devnet" : ""}`;
}
