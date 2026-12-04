/**
 * Converts a decimal amount ("12.5") exactly into base units, without floating point.
 * Also accepts a comma as the decimal separator ("12,50").
 */
export function parseAmount(input: string, decimals: number): bigint {
  const s = input.trim().replace(",", ".");
  const m = /^(\d+)(?:\.(\d+))?$/.exec(s);
  if (!m) throw new Error(`Invalid amount "${input}". Expected e.g. "12.50".`);
  const frac = m[2] ?? "";
  if (frac.length > decimals) {
    throw new Error(`Amount "${input}" has more than ${decimals} decimal places.`);
  }
  const value = BigInt(m[1] + frac.padEnd(decimals, "0"));
  if (value <= 0n) throw new Error("The amount must be greater than 0.");
  return value;
}

export function formatAmount(value: bigint, decimals: number): string {
  const s = value.toString().padStart(decimals + 1, "0");
  const whole = s.slice(0, s.length - decimals);
  const frac = s.slice(s.length - decimals).replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole;
}
