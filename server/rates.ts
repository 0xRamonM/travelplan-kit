import type { Rates } from "../shared/budget.js";

const cache = new Map<string, { at: number; rates: Rates }>();
const TTL_MS = 6 * 3600 * 1000;

/** ECB reference rates via frankfurter (free, no key). rates[X] = X per 1 base. */
export async function getRates(base: string): Promise<Rates | null> {
  const hit = cache.get(base);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.rates;
  try {
    const res = await fetch(`https://api.frankfurter.dev/v1/latest?base=${encodeURIComponent(base)}`, {
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) throw new Error(`rates ${res.status}`);
    const body = (await res.json()) as { rates: Rates };
    const rates = { ...body.rates, [base]: 1 };
    cache.set(base, { at: Date.now(), rates });
    return rates;
  } catch (err) {
    console.error("rates fetch failed", err);
    return hit?.rates ?? null;
  }
}
