import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { address, isAddress, type Address } from "@solana/kit";
import { z } from "zod";
import { formatAmount, parseAmount } from "./amount.js";
import { EURC_DECIMALS, EURC_MINT, SOL, explorerUrl, type Config } from "./config.js";
import { createWallet, listWalletNames, loadWallet } from "./keystore.js";
import {
  airdropSol,
  circleFaucetDrip,
  formatSol,
  getBalances,
  getTokenBalance,
  makeRpc,
  resolveAsset,
  resolveTokenDestination,
  sendSol,
  sendToken,
  type Asset,
} from "./solana.js";

const walletArg = z
  .string()
  .default("default")
  .describe('Name of the wallet in the keyring. Default: "default".');

const eurc = (v: bigint) => formatAmount(v, EURC_DECIMALS);

function ok(data: Record<string, unknown>) {
  return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] };
}

function fail(e: unknown) {
  const text = e instanceof Error ? e.message : String(e);
  return { content: [{ type: "text" as const, text }], isError: true };
}

/** Wraps error handling so tool errors reach the model as a readable message. */
const guard =
  <A>(fn: (args: A) => Promise<ReturnType<typeof ok>>) =>
  async (args: A) => {
    try {
      return await fn(args);
    } catch (e) {
      return fail(e);
    }
  };

/** "0.05 SOL, 100 EURC, 25 of <mint>" – the limits as the tools announce them. */
export function describeLimits(limits: Map<string, string>): string {
  return [...limits]
    .map(([key, max]) => (key === SOL ? `${max} SOL` : key === EURC_MINT ? `${max} EURC` : `${max} of token ${key}`))
    .join(", ");
}

export function buildServer(cfg: Config): McpServer {
  const rpc = makeRpc(cfg.rpcUrl);
  const limitsText = () => describeLimits(cfg.limits);
  const server = new McpServer(
    { name: "wallet-mcp", version: "0.1.0" },
    {
      instructions:
        `Solana wallet on ${cfg.cluster}, holding EURC. Private keys are stored in the operating system keyring ` +
        "and are not exposed by any tool. send_money transfers SOL, EURC or any SPL token named by its mint " +
        `address. Limits per transaction: ${limitsText()}; a currency without a limit cannot be sent.`,
    },
  );

  /** Refuses amounts above the configured limit and currencies that have none. */
  function checkLimit(asset: Asset, units: bigint) {
    const limit = cfg.limits.get(asset.key);
    if (limit === undefined) {
      throw new Error(
        `No limit is configured for ${asset.symbol}, so it cannot be sent. Only the user can allow it, by adding ` +
          `"${asset.key}=<maximum amount>" to WALLET_MAX_PER_TX in the server configuration.`,
      );
    }
    const max = parseAmount(limit, asset.decimals);
    if (units > max) {
      throw new Error(
        `The amount ${formatAmount(units, asset.decimals)} ${asset.symbol} exceeds the limit of ` +
          `${formatAmount(max, asset.decimals)} ${asset.symbol} per transaction (WALLET_MAX_PER_TX). ` +
          "Only the user can change the limit in the server configuration.",
      );
    }
  }

  function checkAllowed(...recipients: Address[]) {
    if (cfg.allowedRecipients && !recipients.some((r) => cfg.allowedRecipients!.has(r))) {
      throw new Error(
        `The recipient ${recipients[0]} is not on the list of allowed recipients (WALLET_ALLOWED_RECIPIENTS).`,
      );
    }
  }

  /**
   * Asks the human directly for confirmation if the client supports it. That way an
   * injected instruction (prompt injection) alone cannot trigger a payment.
   */
  async function confirm(what: string, wallet: string, recipient: Address, memo?: string) {
    if (!server.server.getClientCapabilities()?.elicitation) return;
    const answer = await server.server.elicitInput({
      message:
        `Send ${what} from wallet "${wallet}" to ${recipient} (${cfg.cluster})?` +
        (memo ? `\nMemo: ${memo}` : "") +
        "\nThe transfer cannot be undone.",
      requestedSchema: {
        type: "object",
        properties: { confirm: { type: "boolean", title: "Execute transfer", default: false } },
        required: ["confirm"],
      },
    });
    if (answer.action !== "accept" || answer.content?.confirm !== true) {
      throw new Error("The user did not confirm the transfer. Nothing was sent.");
    }
  }

  /** One transfer of any currency: all checks, the confirmation, then the transaction. */
  async function transfer(a: { to: string; amount: string; currency: string; memo?: string; wallet: string }) {
    if (!isAddress(a.to)) throw new Error(`"${a.to}" is not a valid Solana address.`);
    const recipient = address(a.to);
    const asset = await resolveAsset(rpc, a.currency);
    const units = parseAmount(a.amount, asset.decimals);
    checkLimit(asset, units);
    const sender = await loadWallet(a.wallet);
    const what = `${formatAmount(units, asset.decimals)} ${asset.symbol}`;
    const common = { status: "confirmed", cluster: cfg.cluster, from: sender.address };
    const sent = { amount: formatAmount(units, asset.decimals), currency: asset.symbol, memo: a.memo };

    if (asset.kind === "sol") {
      if (recipient === sender.address) throw new Error("Recipient and sender are the same wallet.");
      checkAllowed(recipient);
      await confirm(what, a.wallet, recipient, a.memo);
      const signature = await sendSol(rpc, sender, recipient, units, a.memo);
      const after = await getBalances(rpc, sender.address);
      return ok({
        ...common,
        signature,
        to: recipient,
        ...sent,
        remaining: { sol: formatSol(after.lamports), eurc: eurc(after.eurc) },
        explorer: explorerUrl(cfg.cluster, "tx", signature),
      });
    }

    const dest = await resolveTokenDestination(rpc, recipient, asset);
    if (dest.owner === sender.address) throw new Error("Recipient and sender are the same wallet.");
    checkAllowed(dest.owner, recipient);
    await confirm(asset.mint === EURC_MINT ? what : `${what} (token mint ${asset.mint})`, a.wallet, recipient, a.memo);
    const signature = await sendToken(rpc, sender, asset, dest, units, a.memo);
    const [after, token] = await Promise.all([
      getBalances(rpc, sender.address),
      getTokenBalance(rpc, sender.address, asset),
    ]);
    return ok({
      ...common,
      signature,
      to: dest.owner,
      toTokenAccount: dest.tokenAccount,
      ...sent,
      mint: asset.mint,
      recipientAccountCreated: dest.needsCreation,
      remaining: {
        [asset.symbol === "EURC" ? "eurc" : asset.mint]: formatAmount(token.amount, asset.decimals),
        sol: formatSol(after.lamports),
      },
      explorer: explorerUrl(cfg.cluster, "tx", signature),
    });
  }

  async function balanceInfo(name: string, owner: Address) {
    const b = await getBalances(rpc, owner);
    return {
      wallet: name,
      cluster: cfg.cluster,
      address: owner,
      eurc: eurc(b.eurc),
      sol: formatSol(b.lamports),
      eurcTokenAccount: b.ata,
      explorer: explorerUrl(cfg.cluster, "address", owner),
    };
  }

  server.registerTool(
    "create_wallet",
    {
      title: "Create wallet",
      description:
        "Creates a new Solana wallet and stores the private key in the operating system keyring " +
        "(Linux Secret Service, macOS Keychain, Windows Credential Manager). Returns only the public address. " +
        "An existing wallet with the same name is not overwritten.",
      inputSchema: { wallet: walletArg },
    },
    guard(async ({ wallet }) => {
      const signer = await createWallet(wallet);
      return ok({
        wallet,
        cluster: cfg.cluster,
        address: signer.address,
        note:
          "The key exists only in this machine's keyring. The user creates a backup themselves " +
          `in the terminal with "wallet-mcp export-key ${wallet}".`,
      });
    }),
  );

  server.registerTool(
    "list_wallets",
    {
      title: "List wallets",
      description: "Lists the wallets stored in the keyring with their public address.",
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    guard(async () => {
      const wallets = await Promise.all(
        listWalletNames().map(async (name) => ({ wallet: name, address: (await loadWallet(name)).address })),
      );
      return ok({ cluster: cfg.cluster, wallets });
    }),
  );

  server.registerTool(
    "get_balance",
    {
      title: "Get balance",
      description: "Shows the address, EURC balance and SOL balance (for transaction fees) of a wallet.",
      inputSchema: { wallet: walletArg },
      annotations: { readOnlyHint: true },
    },
    guard(async ({ wallet }) => ok(await balanceInfo(wallet, (await loadWallet(wallet)).address))),
  );

  server.registerTool(
    "fund_wallet",
    {
      title: "Fund wallet with EURC",
      description:
        "Funds the wallet. On devnet: requests test SOL for fees via airdrop and test EURC through the " +
        "Circle faucet (automatically if CIRCLE_API_KEY is set, otherwise with a link to the faucet website). " +
        "On mainnet: returns the deposit address and a Solana Pay link for depositing real EURC. " +
        "The optional amount is only used in the Solana Pay link.",
      inputSchema: {
        wallet: walletArg,
        amount: z.string().optional().describe('Desired amount in EURC for the Solana Pay link, e.g. "25.00".'),
      },
    },
    guard(async ({ wallet, amount }) => {
      const owner = (await loadWallet(wallet)).address;
      const payAmount = amount ? eurc(parseAmount(amount, EURC_DECIMALS)) : undefined;
      const solanaPay = `solana:${owner}?spl-token=${EURC_MINT}${payAmount ? `&amount=${payAmount}` : ""}`;
      const steps: string[] = [];

      if (cfg.cluster === "devnet") {
        const before = await getBalances(rpc, owner);
        if (before.lamports < 50_000_000n) {
          try {
            const sig = await airdropSol(rpc, owner);
            steps.push(`Received 1 test SOL via airdrop (${sig}).`);
          } catch (e) {
            steps.push(
              `SOL airdrop failed (${e instanceof Error ? e.message : e}). ` +
                `Alternative: https://faucet.solana.com with the address ${owner}.`,
            );
          }
        } else {
          steps.push("Enough SOL for fees available, no airdrop needed.");
        }
        if (cfg.circleApiKey) {
          await circleFaucetDrip(cfg.circleApiKey, owner);
          steps.push("Requested test EURC from the Circle faucet. The credit takes a few seconds.");
        } else {
          steps.push(
            `Request test EURC manually: open https://faucet.circle.com, select "EURC" and "Solana Devnet" ` +
              `and enter the address ${owner}. With CIRCLE_API_KEY set this happens automatically.`,
          );
        }
      } else {
        steps.push(
          `Send EURC (Solana) from an exchange or another wallet to ${owner}, or use the Solana Pay link.`,
          "For transfers the wallet also needs some SOL for fees (about 0.01 SOL lasts a long time).",
        );
      }
      return ok({ ...(await balanceInfo(wallet, owner)), eurcMint: EURC_MINT, solanaPay, steps });
    }),
  );

  server.registerTool(
    "send_eurc",
    {
      title: "Send EURC",
      description:
        "Transfers EURC from the wallet to another Solana address and waits for confirmation. " +
        "The recipient's EURC account is created if needed. The transfer is final and irreversible. " +
        `Limit per transaction: ${eurc(cfg.maxPerTx)} EURC.`,
      inputSchema: {
        to: z.string().describe("Solana address of the recipient (wallet address, Base58)."),
        amount: z.string().describe('Amount in EURC as a decimal number, e.g. "12.50".'),
        memo: z.string().max(200).optional().describe("Optional memo. It is publicly visible on-chain."),
        wallet: walletArg,
      },
      annotations: { destructiveHint: true, idempotentHint: false, openWorldHint: true },
    },
    guard(async ({ to, amount, memo, wallet }) => transfer({ to, amount, currency: "EURC", memo, wallet })),
  );

  server.registerTool(
    "send_money",
    {
      title: "Send money",
      description:
        "Transfers SOL, EURC or any other SPL token from the wallet to another Solana address and waits for " +
        "confirmation. The transfer is final and irreversible. For a token the recipient's token account is " +
        "created if needed, which costs the sender about 0.002 SOL. SOL goes to wallet addresses only; a new " +
        "address must receive at least the network's minimum balance (about 0.00065 SOL). " +
        `Limits per transaction: ${limitsText()}. A currency without a limit cannot be sent.`,
      inputSchema: {
        to: z.string().describe("Solana address of the recipient (wallet address, Base58)."),
        amount: z.string().describe('Amount as a decimal number in units of the currency, e.g. "0.005" or "12.50".'),
        currency: z
          .string()
          .describe(
            '"SOL", "EURC", or the mint address (Base58) of any other SPL token. Other symbols are not ' +
              "accepted, because a symbol does not identify a token.",
          ),
        memo: z.string().max(200).optional().describe("Optional memo. It is publicly visible on-chain."),
        wallet: walletArg,
      },
      annotations: { destructiveHint: true, idempotentHint: false, openWorldHint: true },
    },
    guard(transfer),
  );

  return server;
}
