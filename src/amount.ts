/**
 * Wandelt einen Dezimalbetrag ("12.5") exakt in Basiseinheiten um – ohne Gleitkomma.
 * Akzeptiert auch ein Komma als Dezimaltrenner ("12,50").
 */
export function parseAmount(input: string, decimals: number): bigint {
  const s = input.trim().replace(",", ".");
  const m = /^(\d+)(?:\.(\d+))?$/.exec(s);
  if (!m) throw new Error(`Ungültiger Betrag "${input}". Erwartet wird z. B. "12.50".`);
  const frac = m[2] ?? "";
  if (frac.length > decimals) {
    throw new Error(`Betrag "${input}" hat mehr als ${decimals} Nachkommastellen.`);
  }
  const value = BigInt(m[1] + frac.padEnd(decimals, "0"));
  if (value <= 0n) throw new Error("Der Betrag muss größer als 0 sein.");
  return value;
}

export function formatAmount(value: bigint, decimals: number): string {
  const s = value.toString().padStart(decimals + 1, "0");
  const whole = s.slice(0, s.length - decimals);
  const frac = s.slice(s.length - decimals).replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole;
}
