# wallet-mcp

MCP server for a Solana wallet holding EURC (Circle's euro stablecoin). The private key is stored in the
operating system's key store and never leaves it through any MCP tool.

## Tools

| Tool | Purpose |
| --- | --- |
| `create_wallet` | Generate a new key pair and store it in the keyring. Returns only the address. |
| `list_wallets` | List the wallets in the keyring with their address. |
| `get_balance` | Show the EURC and SOL balance. |
| `fund_wallet` | Fund the wallet (see below). |
| `send_eurc` | Send EURC to another address and wait for confirmation. |

All tools optionally accept `wallet` (name in the keyring, default `default`).

## Installation

```bash
npm install
npm run build
claude mcp add wallet -- node /absolute/path/to/wallet-mcp/dist/index.js
```

In this directory the server is already registered for Claude Code via `.mcp.json`.

## Configuration (environment variables)

| Variable | Default | Meaning |
| --- | --- | --- |
| `SOLANA_CLUSTER` | `devnet` | `devnet` or `mainnet`. |
| `SOLANA_RPC_URL` | public endpoint | Your own RPC provider. Recommended for mainnet, as the public endpoints throttle heavily. |
| `EURC_MAX_PER_TX` | `100` | Upper limit per transfer in EURC. |
| `EURC_ALLOWED_RECIPIENTS` | empty | Comma-separated list of allowed recipient addresses. Empty means: all allowed. |
| `CIRCLE_API_KEY` | empty | Circle API key so that `fund_wallet` automatically requests test EURC on devnet. |

## Funding

- **Devnet:** `fund_wallet` attempts a SOL airdrop for fees and requests test EURC through the Circle
  faucet. Without `CIRCLE_API_KEY` the tool returns the link to <https://faucet.circle.com> along with the
  address. The public devnet RPC currently rejects airdrops; in that case <https://faucet.solana.com> helps.
- **Mainnet:** `fund_wallet` returns the deposit address and a Solana Pay link. Real EURC comes from an
  exchange or another wallet. The wallet also needs some SOL for fees.

## Security

- **Key storage:** Linux Secret Service (GNOME Keyring, KWallet), macOS Keychain, Windows Credential
  Manager (DPAPI). On Linux the Secret Service is enforced; there is no fallback to the volatile kernel
  keyring. On servers without a Secret Service the wallet therefore does not start.
- **No key in the model context:** No tool exposes the private key. Within the process it is used as a
  non-extractable `CryptoKey` for signing only.
- **Protection against unwanted payments:** A limit per transaction, an optional recipient allowlist and,
  if the MCP client supports elicitation, a confirmation prompt shown directly to the user before every
  transfer.
- **Limitations:** Any process of the logged-in user can read an unlocked keyring. The limit applies per
  transaction; there is no daily limit. For larger amounts a hardware wallet is the better choice.

## Backup

The key exists only in this machine's keyring. You create a backup yourself in the terminal:

```bash
node dist/index.js export-key default
```

The command prints the key in Solana CLI format and only works in an interactive terminal, not with
redirected output.

## Development

```bash
npm test        # unit tests
npm run build   # compile TypeScript
```
