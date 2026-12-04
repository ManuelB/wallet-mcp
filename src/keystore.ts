import { Entry, findCredentials, type EntryOptions } from "@napi-rs/keyring";
import {
  createKeyPairSignerFromPrivateKeyBytes,
  getAddressEncoder,
  type KeyPairSigner,
} from "@solana/kit";
import { randomBytes } from "node:crypto";

/**
 * Schlüsselablage im Betriebssystem:
 *  - Linux:   Secret Service (GNOME Keyring / KWallet)
 *  - macOS:   Keychain
 *  - Windows: Credential Manager (DPAPI-geschützt)
 *
 * Auf Linux wird der Secret Service erzwungen. Ohne diese Vorgabe würde die Bibliothek
 * bei fehlendem Secret Service still auf den Kernel-Keyring ausweichen – der überlebt
 * keinen Neustart, und der Wallet-Schlüssel wäre weg.
 */
const SERVICE = "wallet-mcp";
const OPTIONS: EntryOptions = { linux: { store: "secret-service" } };
const NAME_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;

function entry(name: string): Entry {
  if (!NAME_RE.test(name)) {
    throw new Error(
      `Ungültiger Wallet-Name "${name}". Erlaubt: Kleinbuchstaben, Ziffern, "-" und "_", höchstens 32 Zeichen.`,
    );
  }
  return new Entry(SERVICE, name, OPTIONS);
}

async function signerFromSeed(seedB64: string): Promise<KeyPairSigner> {
  const seed = Buffer.from(seedB64, "base64");
  if (seed.length !== 32) throw new Error("Der Keyring-Eintrag enthält keinen gültigen 32-Byte-Schlüssel.");
  try {
    // Nicht extrahierbarer CryptoKey: Der Schlüssel lässt sich im Prozess nur zum Signieren verwenden.
    return await createKeyPairSignerFromPrivateKeyBytes(seed);
  } finally {
    seed.fill(0);
  }
}

/** Erzeugt ein neues Schlüsselpaar und legt es im Keyring ab. Überschreibt nie eine vorhandene Wallet. */
export async function createWallet(name: string): Promise<KeyPairSigner> {
  const e = entry(name);
  if (e.getPassword() !== null) {
    throw new Error(`Die Wallet "${name}" existiert bereits. Sie wird nicht überschrieben.`);
  }
  const seedB64 = randomBytes(32).toString("base64");
  e.setPassword(seedB64);
  if (e.getPassword() !== seedB64) {
    throw new Error("Der Schlüssel konnte nicht im Keyring gespeichert werden.");
  }
  return signerFromSeed(seedB64);
}

export async function loadWallet(name: string): Promise<KeyPairSigner> {
  const seedB64 = entry(name).getPassword();
  if (seedB64 === null) {
    throw new Error(`Die Wallet "${name}" gibt es nicht. Lege sie zuerst mit create_wallet an.`);
  }
  return signerFromSeed(seedB64);
}

export function listWalletNames(): string[] {
  return findCredentials(SERVICE)
    .map((c) => c.account)
    .filter((n) => NAME_RE.test(n))
    .sort();
}

/**
 * Geheimer Schlüssel im Format der Solana-CLI (64 Byte: Seed + öffentlicher Schlüssel).
 * Nur für das Backup über die Kommandozeile – wird von keinem MCP-Tool aufgerufen.
 */
export async function exportSecretKey(name: string): Promise<number[]> {
  const seedB64 = entry(name).getPassword();
  if (seedB64 === null) throw new Error(`Die Wallet "${name}" gibt es nicht.`);
  const signer = await signerFromSeed(seedB64);
  const pub = getAddressEncoder().encode(signer.address);
  return [...Buffer.from(seedB64, "base64"), ...pub];
}
