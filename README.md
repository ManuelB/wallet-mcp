# wallet-mcp

MCP-Server für eine Solana-Wallet mit EURC (Euro-Stablecoin von Circle). Der private Schlüssel liegt im
Schlüsselspeicher des Betriebssystems und verlässt ihn über kein MCP-Tool.

## Tools

| Tool | Zweck |
| --- | --- |
| `create_wallet` | Neues Schlüsselpaar erzeugen und im Keyring ablegen. Gibt nur die Adresse zurück. |
| `list_wallets` | Wallets im Keyring mit Adresse auflisten. |
| `get_balance` | EURC- und SOL-Guthaben anzeigen. |
| `fund_wallet` | Wallet auffüllen (siehe unten). |
| `send_eurc` | EURC an eine andere Adresse senden und auf die Bestätigung warten. |

Alle Tools nehmen optional `wallet` (Name im Keyring, Standard `default`) entgegen.

## Installation

```bash
npm install
npm run build
claude mcp add wallet -- node /absoluter/pfad/zu/wallet-mcp/dist/index.js
```

In diesem Verzeichnis ist der Server über `.mcp.json` bereits für Claude Code eingetragen.

## Konfiguration (Umgebungsvariablen)

| Variable | Standard | Bedeutung |
| --- | --- | --- |
| `SOLANA_CLUSTER` | `devnet` | `devnet` oder `mainnet`. |
| `SOLANA_RPC_URL` | öffentlicher Endpunkt | Eigener RPC-Anbieter. Für Mainnet empfohlen, die öffentlichen Endpunkte drosseln stark. |
| `EURC_MAX_PER_TX` | `100` | Obergrenze je Überweisung in EURC. |
| `EURC_ALLOWED_RECIPIENTS` | leer | Kommagetrennte Liste erlaubter Empfängeradressen. Leer bedeutet: alle erlaubt. |
| `CIRCLE_API_KEY` | leer | Circle-API-Schlüssel, damit `fund_wallet` auf Devnet automatisch Test-EURC anfordert. |

## Auffüllen

- **Devnet:** `fund_wallet` versucht einen SOL-Airdrop für die Gebühren und fordert Test-EURC über die
  Circle-Faucet an. Ohne `CIRCLE_API_KEY` nennt das Tool den Link zu <https://faucet.circle.com> samt Adresse.
  Der öffentliche Devnet-RPC lehnt Airdrops derzeit ab; dann hilft <https://faucet.solana.com>.
- **Mainnet:** `fund_wallet` liefert Einzahlungsadresse und Solana-Pay-Link. Echtes EURC kommt von einer
  Börse oder einer anderen Wallet. Für Gebühren braucht die Wallet zusätzlich etwas SOL.

## Sicherheit

- **Schlüsselablage:** Linux Secret Service (GNOME Keyring, KWallet), macOS Keychain, Windows Credential
  Manager (DPAPI). Auf Linux wird der Secret Service erzwungen; ein Ausweichen auf den flüchtigen
  Kernel-Keyring findet nicht statt. Auf Servern ohne Secret Service startet die Wallet deshalb nicht.
- **Kein Schlüssel im Modellkontext:** Kein Tool gibt den privaten Schlüssel aus. Im Prozess wird er als
  nicht extrahierbarer `CryptoKey` nur zum Signieren verwendet.
- **Schutz vor ungewollten Zahlungen:** Obergrenze je Transaktion, optionale Empfängerliste und, sofern
  der MCP-Client Elicitation unterstützt, eine Rückfrage direkt beim Nutzer vor jeder Überweisung.
- **Grenzen:** Jeder Prozess des angemeldeten Nutzers kann einen entsperrten Keyring lesen. Die Obergrenze
  gilt je Transaktion, ein Tageslimit gibt es nicht. Für größere Beträge ist eine Hardware-Wallet die
  bessere Wahl.

## Backup

Der Schlüssel existiert nur im Keyring dieses Rechners. Ein Backup erstellt man selbst im Terminal:

```bash
node dist/index.js export-key default
```

Der Befehl gibt den Schlüssel im Format der Solana-CLI aus und funktioniert nur in einem interaktiven
Terminal, nicht bei umgeleiteter Ausgabe.

## Entwicklung

```bash
npm test        # Unit-Tests
npm run build   # TypeScript übersetzen
```
