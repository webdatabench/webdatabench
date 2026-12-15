/** Number, date and list formatting. Every figure on the site goes through these, so a page and its JSON agree. */

export const pct = (rate: number): string => `${Math.round(rate * 100)}%`;

/** "66% to 92%", or null when a run gave no interval. */
export const ciText = (ci: readonly [number, number] | null): string | null => (ci === null ? null : `${pct(ci[0])} to ${pct(ci[1])}`);

/** Costs here run from hundredths of a cent to tens of cents, so cents read better than dollars. */
export const cents = (usd: number): string => {
  if (usd === 0) return "$0";
  const c = usd * 100;
  return `${c >= 10 ? c.toFixed(1) : c.toFixed(2)}¢`;
};

/** "$2.20" for prices quoted per 1,000 pages. */
export const dollars = (usd: number): string => `$${usd.toFixed(2)}`;

export const seconds = (ms: number): string => `${(ms / 1000).toFixed(ms >= 10_000 ? 0 : 1)} s`;

const utc = (iso: string): Date => new Date(`${iso.slice(0, 10)}T00:00:00Z`);

/** "November 25, 2026" */
export const day = (iso: string): string => utc(iso).toLocaleDateString("en-US", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

/** "Nov 25, 2026" */
export const shortDay = (iso: string): string => utc(iso).toLocaleDateString("en-US", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/** "November 25 to December 2, 2026", or one day when both ends match. */
export const daySpan = (from: string, to: string): string => {
  if (from.slice(0, 10) === to.slice(0, 10)) return day(from);
  const [a, b] = [utc(from), utc(to)];
  const sameYear = a.getUTCFullYear() === b.getUTCFullYear();
  const start = a.toLocaleDateString("en-US", { day: "numeric", month: "long", ...(sameYear ? {} : { year: "numeric" }), timeZone: "UTC" });
  return `${start} to ${day(to)}`;
};

/** "a, b and c" */
export const listText = (items: readonly string[]): string =>
  items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;

export const count = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
