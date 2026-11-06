/** Approximate USD rates for budgets the AI extracts from free text. Values
 *  converted with these are flagged `approx` in the UI. Source-provided rates
 *  (Freelancer) are always preferred. */
const USD_PER_UNIT: Record<string, number> = {
  USD: 1,
  EUR: 1.08,
  GBP: 1.27,
  CAD: 0.73,
  AUD: 0.66,
  NZD: 0.6,
  SGD: 0.74,
  INR: 0.012,
  AED: 0.27,
  CHF: 1.12,
};

export function toUsd(amount: number | null, currency: string | null): number | null {
  if (amount == null || !Number.isFinite(amount)) return null;
  const rate = USD_PER_UNIT[(currency ?? "USD").toUpperCase()];
  return rate ? Math.round(amount * rate) : null;
}
