import { Entry, findCredentials, type EntryOptions } from "@napi-rs/keyring";
import {
  createKeyPairSignerFromPrivateKeyBytes,
  getAddressEncoder,
  type KeyPairSigner,
} from "@solana/kit";
import { randomBytes } from "node:crypto";

/**
 * Key storage in the operating system:
 *  - Linux:   Secret Service (GNOME Keyring / KWallet)
 *  - macOS:   Keychain
 *  - Windows: Credential Manager (DPAPI-protected)
 *
 * On Linux the Secret Service is enforced. Without this setting the library would
 * silently fall back to the kernel keyring when no Secret Service is available. That one
 * does not survive a reboot, and the wallet key would be gone.
 */
const SERVICE = "wallet-mcp";
const OPTIONS: EntryOptions = { linux: { store: "secret-service" } };
const NAME_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;

function entry(name: string): Entry {
  if (!NAME_RE.test(name)) {
    throw new Error(
      `Invalid wallet name "${name}". Allowed: lowercase letters, digits, "-" and "_", at most 32 characters.`,
    );
  }
  return new Entry(SERVICE, name, OPTIONS);
}

async function signerFromSeed(seedB64: string): Promise<KeyPairSigner> {
  const seed = Buffer.from(seedB64, "base64");
  if (seed.length !== 32) throw new Error("The keyring entry does not contain a valid 32-byte key.");
  try {
    // Non-extractable CryptoKey: within the process the key can only be used for signing.
    return await createKeyPairSignerFromPrivateKeyBytes(seed);
  } finally {
    seed.fill(0);
  }
}

/** Generates a new key pair and stores it in the keyring. Never overwrites an existing wallet. */
export async function createWallet(name: string): Promise<KeyPairSigner> {
  const e = entry(name);
  if (e.getPassword() !== null) {
    throw new Error(`The wallet "${name}" already exists. It will not be overwritten.`);
  }
  const seedB64 = randomBytes(32).toString("base64");
  e.setPassword(seedB64);
  if (e.getPassword() !== seedB64) {
    throw new Error("The key could not be stored in the keyring.");
  }
  return signerFromSeed(seedB64);
}

export async function loadWallet(name: string): Promise<KeyPairSigner> {
  const seedB64 = entry(name).getPassword();
  if (seedB64 === null) {
    throw new Error(`The wallet "${name}" does not exist. Create it first with create_wallet.`);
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
 * Secret key in Solana CLI format (64 bytes: seed + public key).
 * Only for backups via the command line; not called by any MCP tool.
 */
export async function exportSecretKey(name: string): Promise<number[]> {
  const seedB64 = entry(name).getPassword();
  if (seedB64 === null) throw new Error(`The wallet "${name}" does not exist.`);
  const signer = await signerFromSeed(seedB64);
  const pub = getAddressEncoder().encode(signer.address);
  return [...Buffer.from(seedB64, "base64"), ...pub];
}
