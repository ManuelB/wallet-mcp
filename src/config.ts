import { address, type Address } from "@solana/kit";
import { parseAmount } from "./amount.js";

export type Cluster = "devnet" | "mainnet";

/** EURC by Circle: the same mint on devnet and mainnet (verified on-chain, SPL Token, 6 decimals). */
export const EURC_MINT = address("HzwqbKZw8HxMN6bF2yFZNrht3c2iXXzpKcFu7uBEDKtr");
export const EURC_DECIMALS = 6;

const DEFAULT_RPC: Record<Cluster, string> = {
  devnet: "https://api.devnet.solana.com",
  mainnet: "https://api.mainnet-beta.solana.com",
};

export interface Config {
  cluster: Cluster;
  rpcUrl: string;
  /** Upper limit per transfer in EURC base units. */
  maxPerTx: bigint;
  /** If set, only these recipients are allowed. */
  allowedRecipients: Set<Address> | null;
  circleApiKey: string | null;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const cluster = (env.SOLANA_CLUSTER ?? "devnet").toLowerCase();
  if (cluster !== "devnet" && cluster !== "mainnet") {
    throw new Error(`SOLANA_CLUSTER must be "devnet" or "mainnet", not "${cluster}".`);
  }
  const allow = (env.EURC_ALLOWED_RECIPIENTS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => address(s));
  return {
    cluster,
    rpcUrl: env.SOLANA_RPC_URL || DEFAULT_RPC[cluster],
    maxPerTx: parseAmount(env.EURC_MAX_PER_TX ?? "100", EURC_DECIMALS),
    allowedRecipients: allow.length ? new Set(allow) : null,
    circleApiKey: env.CIRCLE_API_KEY || null,
  };
}

export function explorerUrl(cluster: Cluster, kind: "tx" | "address", id: string): string {
  return `https://explorer.solana.com/${kind}/${id}${cluster === "devnet" ? "?cluster=devnet" : ""}`;
}
