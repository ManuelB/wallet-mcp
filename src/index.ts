#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { loadConfig } from "./config.js";
import { exportSecretKey } from "./keystore.js";
import { buildServer } from "./server.js";

async function main() {
  const [cmd, arg] = process.argv.slice(2);

  if (cmd === "export-key") {
    // Backup only for a human at the terminal. With redirected output (e.g. by an
    // agent running the command in a shell) the key is not printed.
    if (!process.stdout.isTTY || !process.stdin.isTTY) {
      throw new Error("export-key only prints the key in an interactive terminal.");
    }
    const key = await exportSecretKey(arg ?? "default");
    process.stderr.write("Secret key in Solana CLI format. Anyone who knows it controls the wallet:\n");
    process.stdout.write(JSON.stringify(key) + "\n");
    return;
  }
  if (cmd) throw new Error(`Unknown command "${cmd}". Without arguments the MCP server starts (stdio).`);

  const server = buildServer(loadConfig());
  await server.connect(new StdioServerTransport());
}

main().catch((e) => {
  process.stderr.write(`wallet-mcp: ${e instanceof Error ? e.message : e}\n`);
  process.exit(1);
});
