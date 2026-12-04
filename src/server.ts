import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { address, isAddress, type Address } from "@solana/kit";
import { z } from "zod";
import { formatAmount, parseAmount } from "./amount.js";
import { EURC_DECIMALS, EURC_MINT, explorerUrl, type Config } from "./config.js";
import { createWallet, listWalletNames, loadWallet } from "./keystore.js";
import {
  airdropSol,
  circleFaucetDrip,
  formatSol,
  getBalances,
  makeRpc,
  resolveDestination,
  sendEurc,
} from "./solana.js";

const walletArg = z
  .string()
  .default("default")
  .describe('Name der Wallet im Keyring. Standard: "default".');

const eurc = (v: bigint) => formatAmount(v, EURC_DECIMALS);

function ok(data: Record<string, unknown>) {
  return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] };
}

function fail(e: unknown) {
  const text = e instanceof Error ? e.message : String(e);
  return { content: [{ type: "text" as const, text }], isError: true };
}

/** Kapselt die Fehlerbehandlung, damit Tool-Fehler als lesbare Meldung beim Modell ankommen. */
const guard =
  <A>(fn: (args: A) => Promise<ReturnType<typeof ok>>) =>
  async (args: A) => {
    try {
      return await fn(args);
    } catch (e) {
      return fail(e);
    }
  };

export function buildServer(cfg: Config): McpServer {
  const rpc = makeRpc(cfg.rpcUrl);
  const server = new McpServer(
    { name: "wallet-mcp", version: "0.1.0" },
    {
      instructions:
        `Solana-Wallet für EURC auf ${cfg.cluster}. Private Schlüssel liegen im Keyring des Betriebssystems ` +
        `und werden von keinem Tool ausgegeben. Überweisungen sind auf ${eurc(cfg.maxPerTx)} EURC je Transaktion begrenzt.`,
    },
  );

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
      title: "Wallet anlegen",
      description:
        "Erzeugt eine neue Solana-Wallet und speichert den privaten Schlüssel im Keyring des Betriebssystems " +
        "(Linux Secret Service, macOS Keychain, Windows Credential Manager). Gibt nur die öffentliche Adresse zurück. " +
        "Eine vorhandene Wallet mit demselben Namen wird nicht überschrieben.",
      inputSchema: { wallet: walletArg },
    },
    guard(async ({ wallet }) => {
      const signer = await createWallet(wallet);
      return ok({
        wallet,
        cluster: cfg.cluster,
        address: signer.address,
        hinweis:
          "Der Schlüssel liegt ausschließlich im Keyring dieses Rechners. Ein Backup erstellt der Nutzer selbst " +
          `im Terminal mit "wallet-mcp export-key ${wallet}".`,
      });
    }),
  );

  server.registerTool(
    "list_wallets",
    {
      title: "Wallets auflisten",
      description: "Listet die im Keyring gespeicherten Wallets mit ihrer öffentlichen Adresse auf.",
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
      title: "Guthaben abfragen",
      description: "Zeigt Adresse, EURC-Guthaben und SOL-Guthaben (für Transaktionsgebühren) einer Wallet.",
      inputSchema: { wallet: walletArg },
      annotations: { readOnlyHint: true },
    },
    guard(async ({ wallet }) => ok(await balanceInfo(wallet, (await loadWallet(wallet)).address))),
  );

  server.registerTool(
    "fund_wallet",
    {
      title: "Wallet mit EURC auffüllen",
      description:
        "Füllt die Wallet auf. Auf Devnet: fordert Test-SOL für Gebühren per Airdrop an und Test-EURC über die " +
        "Circle-Faucet (automatisch, wenn CIRCLE_API_KEY gesetzt ist, sonst mit Link zur Faucet-Webseite). " +
        "Auf Mainnet: liefert Einzahlungsadresse und Solana-Pay-Link, über die echtes EURC eingezahlt wird. " +
        "Der optionale Betrag wird nur in den Solana-Pay-Link übernommen.",
      inputSchema: {
        wallet: walletArg,
        amount: z.string().optional().describe('Gewünschter Betrag in EURC für den Solana-Pay-Link, z. B. "25.00".'),
      },
    },
    guard(async ({ wallet, amount }) => {
      const owner = (await loadWallet(wallet)).address;
      const payAmount = amount ? eurc(parseAmount(amount, EURC_DECIMALS)) : undefined;
      const solanaPay = `solana:${owner}?spl-token=${EURC_MINT}${payAmount ? `&amount=${payAmount}` : ""}`;
      const schritte: string[] = [];

      if (cfg.cluster === "devnet") {
        const before = await getBalances(rpc, owner);
        if (before.lamports < 50_000_000n) {
          try {
            const sig = await airdropSol(rpc, owner);
            schritte.push(`1 Test-SOL per Airdrop erhalten (${sig}).`);
          } catch (e) {
            schritte.push(
              `SOL-Airdrop fehlgeschlagen (${e instanceof Error ? e.message : e}). ` +
                `Alternative: https://faucet.solana.com mit der Adresse ${owner}.`,
            );
          }
        } else {
          schritte.push("Genug SOL für Gebühren vorhanden, kein Airdrop nötig.");
        }
        if (cfg.circleApiKey) {
          await circleFaucetDrip(cfg.circleApiKey, owner);
          schritte.push("Test-EURC bei der Circle-Faucet angefordert. Die Gutschrift dauert einige Sekunden.");
        } else {
          schritte.push(
            `Test-EURC manuell anfordern: https://faucet.circle.com öffnen, "EURC" und "Solana Devnet" wählen ` +
              `und die Adresse ${owner} eintragen. Mit gesetztem CIRCLE_API_KEY geschieht das automatisch.`,
          );
        }
      } else {
        schritte.push(
          `EURC (Solana) von einer Börse oder einer anderen Wallet an ${owner} senden oder den Solana-Pay-Link verwenden.`,
          "Für Überweisungen braucht die Wallet zusätzlich etwas SOL für Gebühren (etwa 0,01 SOL reichen lange).",
        );
      }
      return ok({ ...(await balanceInfo(wallet, owner)), eurcMint: EURC_MINT, solanaPay, schritte });
    }),
  );

  server.registerTool(
    "send_eurc",
    {
      title: "EURC senden",
      description:
        "Überweist EURC von der Wallet an eine andere Solana-Adresse und wartet auf die Bestätigung. " +
        "Das EURC-Konto des Empfängers wird bei Bedarf angelegt. Die Überweisung ist endgültig und nicht umkehrbar. " +
        `Obergrenze je Transaktion: ${eurc(cfg.maxPerTx)} EURC.`,
      inputSchema: {
        to: z.string().describe("Solana-Adresse des Empfängers (Wallet-Adresse, Base58)."),
        amount: z.string().describe('Betrag in EURC als Dezimalzahl, z. B. "12.50".'),
        memo: z.string().max(200).optional().describe("Optionaler Verwendungszweck. Er ist on-chain öffentlich sichtbar."),
        wallet: walletArg,
      },
      annotations: { destructiveHint: true, idempotentHint: false, openWorldHint: true },
    },
    guard(async ({ to, amount, memo, wallet }) => {
      if (!isAddress(to)) throw new Error(`"${to}" ist keine gültige Solana-Adresse.`);
      const recipient = address(to);
      const units = parseAmount(amount, EURC_DECIMALS);
      if (units > cfg.maxPerTx) {
        throw new Error(
          `Der Betrag ${eurc(units)} EURC liegt über der Obergrenze von ${eurc(cfg.maxPerTx)} EURC je Transaktion ` +
            "(EURC_MAX_PER_TX). Die Grenze kann nur der Nutzer in der Server-Konfiguration ändern.",
        );
      }
      const sender = await loadWallet(wallet);
      const dest = await resolveDestination(rpc, recipient);
      if (dest.owner === sender.address) throw new Error("Empfänger und Absender sind dieselbe Wallet.");
      if (cfg.allowedRecipients && !cfg.allowedRecipients.has(dest.owner) && !cfg.allowedRecipients.has(recipient)) {
        throw new Error(
          `Der Empfänger ${recipient} steht nicht auf der Liste erlaubter Empfänger (EURC_ALLOWED_RECIPIENTS).`,
        );
      }

      // Rückfrage direkt beim Menschen, sofern der Client das unterstützt. So kann eine
      // eingeschleuste Anweisung (Prompt Injection) allein keine Zahlung auslösen.
      if (server.server.getClientCapabilities()?.elicitation) {
        const answer = await server.server.elicitInput({
          message:
            `${eurc(units)} EURC von Wallet "${wallet}" an ${recipient} senden (${cfg.cluster})?` +
            (memo ? `\nVerwendungszweck: ${memo}` : "") +
            "\nDie Überweisung lässt sich nicht rückgängig machen.",
          requestedSchema: {
            type: "object",
            properties: { bestaetigen: { type: "boolean", title: "Überweisung ausführen", default: false } },
            required: ["bestaetigen"],
          },
        });
        if (answer.action !== "accept" || answer.content?.bestaetigen !== true) {
          throw new Error("Der Nutzer hat die Überweisung nicht bestätigt. Es wurde nichts gesendet.");
        }
      }

      const signature = await sendEurc(rpc, sender, dest, units, memo);
      const after = await getBalances(rpc, sender.address);
      return ok({
        status: "bestätigt",
        signature,
        cluster: cfg.cluster,
        from: sender.address,
        to: dest.owner,
        toTokenAccount: dest.tokenAccount,
        amount: eurc(units),
        memo,
        empfaengerkontoAngelegt: dest.needsCreation,
        verbleibend: { eurc: eurc(after.eurc), sol: formatSol(after.lamports) },
        explorer: explorerUrl(cfg.cluster, "tx", signature),
      });
    }),
  );

  return server;
}
