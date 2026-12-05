import { generateKeyPairSigner, type Address } from "@solana/kit";
import { MEMO_PROGRAM_ADDRESS } from "@solana-program/memo";
import { SYSTEM_PROGRAM_ADDRESS } from "@solana-program/system";
import { ASSOCIATED_TOKEN_PROGRAM_ADDRESS, TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";
import { describe, expect, it } from "vitest";
import { EURC_MINT, loadConfig, parseLimits } from "../src/config.js";
import { describeLimits } from "../src/server.js";
import {
  buildSolTransferInstructions,
  buildTokenTransferInstructions,
  checkSolTransfer,
  EURC_ASSET,
  TOKEN_2022_PROGRAM_ADDRESS,
  type TokenAsset,
} from "../src/solana.js";

const OTHER_MINT = "So11111111111111111111111111111111111111112" as Address;

describe("limits", () => {
  it("has defaults for SOL and EURC only", () => {
    const cfg = loadConfig({});
    expect([...cfg.limits]).toEqual([
      ["SOL", "0.05"],
      [EURC_MINT, "100"],
    ]);
    expect(cfg.maxPerTx).toBe(100_000_000n);
    expect(cfg.limits.has(OTHER_MINT)).toBe(false);
  });
  it("keeps EURC_MAX_PER_TX and lets WALLET_MAX_PER_TX override and add", () => {
    expect(loadConfig({ EURC_MAX_PER_TX: "20" }).maxPerTx).toBe(20_000_000n);
    const cfg = loadConfig({ EURC_MAX_PER_TX: "20", WALLET_MAX_PER_TX: `sol=0.2, eurc=7 ,${OTHER_MINT}=1.5` });
    expect([...cfg.limits]).toEqual([
      ["SOL", "0.2"],
      [EURC_MINT, "7"],
      [OTHER_MINT, "1.5"],
    ]);
    expect(cfg.maxPerTx).toBe(7_000_000n);
    expect(describeLimits(cfg.limits)).toBe(`0.2 SOL, 7 EURC, 1.5 of token ${OTHER_MINT}`);
  });
  it("rejects what it does not understand", () => {
    for (const bad of ["SOL", "SOL=", "=1", "SOL=1=2", "SOL=-1", "SOL=1e3", "USDC=5", "SOL=abc"]) {
      expect(() => parseLimits(bad, "100"), bad).toThrow(/WALLET_MAX_PER_TX/);
    }
    // More decimals than the currency has: caught at start for SOL.
    expect(() => loadConfig({ WALLET_MAX_PER_TX: "SOL=0.0000000001" })).toThrow();
  });
  it("uses one allowlist for all currencies", () => {
    const a = "8KrwjDhGerQcipCJ7qiyxE5chFQ2AQ9onh3LNG4YdtMK";
    expect(loadConfig({ EURC_ALLOWED_RECIPIENTS: a }).allowedRecipients?.has(a as Address)).toBe(true);
    expect(loadConfig({ WALLET_ALLOWED_RECIPIENTS: a }).allowedRecipients?.has(a as Address)).toBe(true);
    expect(loadConfig({}).allowedRecipients).toBeNull();
  });
});

describe("checkSolTransfer", () => {
  const rentMinimum = 890_880n;
  const base = { balance: 43_507_000n, amount: 6_000_000n, rentMinimum, recipientBalance: 0n };
  it("accepts an ordinary transfer and one that empties the wallet", () => {
    expect(() => checkSolTransfer(base)).not.toThrow();
    expect(() => checkSolTransfer({ ...base, amount: base.balance - 5_000n })).not.toThrow();
    expect(() => checkSolTransfer({ ...base, amount: 1n, recipientBalance: rentMinimum })).not.toThrow();
  });
  it("names the reason the network would reject it", () => {
    expect(() => checkSolTransfer({ ...base, amount: base.balance })).toThrow(/Insufficient SOL/);
    expect(() => checkSolTransfer({ ...base, amount: base.balance - 5_000n - 1n })).toThrow(/would leave/);
    expect(() => checkSolTransfer({ ...base, amount: rentMinimum - 1n })).toThrow(/at least 0.00089088 SOL/);
    expect(() => checkSolTransfer({ ...base, amount: 10n, recipientBalance: 100n })).toThrow(/at least 0.00089078 SOL/);
  });
});

describe("instructions", () => {
  it("sends SOL through the system program, with an optional memo", async () => {
    const sender = await generateKeyPairSigner();
    const to = (await generateKeyPairSigner()).address;
    const [transfer, memo] = buildSolTransferInstructions(sender, to, 6_000_000n, "for fees");
    expect(transfer.programAddress).toBe(SYSTEM_PROGRAM_ADDRESS);
    expect(transfer.accounts?.map((a) => a.address)).toEqual([sender.address, to]);
    expect(memo.programAddress).toBe(MEMO_PROGRAM_ADDRESS);
    expect(buildSolTransferInstructions(sender, to, 1n)).toHaveLength(1);
  });
  it("sends a token with the token program its mint belongs to", async () => {
    const sender = await generateKeyPairSigner();
    const owner = (await generateKeyPairSigner()).address;
    const source = (await generateKeyPairSigner()).address;
    const tokenAccount = (await generateKeyPairSigner()).address;
    const dest = { tokenAccount, owner, needsCreation: true };

    const classic = buildTokenTransferInstructions(sender, source, dest, 5n, EURC_ASSET);
    expect(classic.map((i) => i.programAddress)).toEqual([ASSOCIATED_TOKEN_PROGRAM_ADDRESS, TOKEN_PROGRAM_ADDRESS]);
    expect(classic[1].accounts?.map((a) => a.address)).toEqual([source, EURC_MINT, tokenAccount, sender.address]);

    const asset: TokenAsset = {
      kind: "token", symbol: "X", decimals: 2, key: OTHER_MINT, mint: OTHER_MINT,
      tokenProgram: TOKEN_2022_PROGRAM_ADDRESS,
    };
    const modern = buildTokenTransferInstructions(sender, source, { ...dest, needsCreation: false }, 5n, asset, "m");
    expect(modern.map((i) => i.programAddress)).toEqual([TOKEN_2022_PROGRAM_ADDRESS, MEMO_PROGRAM_ADDRESS]);
    const create = buildTokenTransferInstructions(sender, source, dest, 5n, asset)[0];
    expect(create.accounts?.map((a) => a.address)).toContain(TOKEN_2022_PROGRAM_ADDRESS);
  });
});
