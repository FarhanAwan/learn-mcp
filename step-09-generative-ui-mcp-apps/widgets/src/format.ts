// Numbers and dates as people read them. The figures themselves come from the server.
export const number = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });
export const money = (currency: string, n: number) => `${currency} ${n.toLocaleString("en-US", { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 })}`;
export const compact = (n: number) => n.toLocaleString("en-US", { notation: "compact", maximumFractionDigits: 1 });
export const plural = (n: number, one: string, many = `${one}s`) => `${number(n)} ${n === 1 ? one : many}`;

// A plain date has no time zone. Reading and writing it in UTC keeps the day the same everywhere.
const inUtc = (iso: string, options: Intl.DateTimeFormatOptions) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", { ...options, timeZone: "UTC" });
export const day = (iso: string) => inUtc(iso, { day: "numeric", month: "short", year: "numeric" });
/** "2026-11" as "Nov 2026". */
export const month = (yyyyMm: string) => inUtc(`${yyyyMm}-01`, { month: "short", year: "numeric" });
