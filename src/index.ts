#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { loadConfig } from "./config.js";
import { exportSecretKey } from "./keystore.js";
import { buildServer } from "./server.js";

async function main() {
  const [cmd, arg] = process.argv.slice(2);

  if (cmd === "export-key") {
    // Backup nur für einen Menschen am Terminal. Bei umgeleiteter Ausgabe (z. B. durch einen
    // Agenten, der den Befehl in einer Shell ausführt) wird der Schlüssel nicht ausgegeben.
    if (!process.stdout.isTTY || !process.stdin.isTTY) {
      throw new Error("export-key gibt den Schlüssel nur in einem interaktiven Terminal aus.");
    }
    const key = await exportSecretKey(arg ?? "default");
    process.stderr.write("Geheimer Schlüssel im Format der Solana-CLI. Wer ihn kennt, kann über die Wallet verfügen:\n");
    process.stdout.write(JSON.stringify(key) + "\n");
    return;
  }
  if (cmd) throw new Error(`Unbekannter Befehl "${cmd}". Ohne Argumente startet der MCP-Server (stdio).`);

  const server = buildServer(loadConfig());
  await server.connect(new StdioServerTransport());
}

main().catch((e) => {
  process.stderr.write(`wallet-mcp: ${e instanceof Error ? e.message : e}\n`);
  process.exit(1);
});
