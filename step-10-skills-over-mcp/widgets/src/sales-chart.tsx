// The sales chart: revenue as columns by month (time runs left to right), or as
// ranked bars by product or customer (names need room). One colour, because there is
// one measure. Plain HTML boxes: no chart library in the bundle.

import type { App } from "@modelcontextprotocol/ext-apps";
import { type KeyboardEvent, useState } from "react";
import type { z } from "zod";
import { SalesSummary } from "../../src/outputs";
import { compact, money, month, number, plural } from "./format";
import { callTool, useToolResult } from "./host";
import { Notice, WhenReady } from "./screen";

type Summary = z.infer<typeof SalesSummary>;
const GROUPS = ["month", "product", "customer"] as const;

export function SalesChart({ app }: { app: App }) {
  const received = useToolResult(app, SalesSummary);
  return (
    <WhenReady received={received} waiting="Adding up the sales…">
      {(first) => <Chart key={JSON.stringify([first.groupBy, first.request])} app={app} first={first} />}
    </WhenReady>
  );
}

function Chart({ app, first }: { app: App; first: Summary }) {
  const [summary, setSummary] = useState(first);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const { currency, totals, groupBy } = summary;

  async function show(group: (typeof GROUPS)[number]) {
    if (group === groupBy) return;
    setBusy(true);
    setProblem(null);
    const answer = await callTool(app, SalesSummary, "get_sales_summary", { groupBy: group, ...summary.request });
    setBusy(false);
    if (answer.ok) setSummary(answer.data);
    else setProblem(answer.message);
  }

  return (
    <div className="stack">
      <header>
        <h1>
          Revenue by {groupBy}, {summary.period.label}
        </h1>
        <p className="muted">
          {money(currency, totals.revenue)} from {plural(totals.orders, "order")} and {plural(totals.units, "unit")}
        </p>
      </header>
      <div className="row" role="group" aria-label="Group sales by">
        {GROUPS.map((group) => (
          <button key={group} type="button" aria-pressed={group === groupBy} disabled={busy} onClick={() => show(group)}>
            By {group}
          </button>
        ))}
      </div>
      {problem && <Notice kind="error">{problem}</Notice>}
      <div className={busy ? "stack busy" : "stack"} aria-busy={busy}>
        {summary.rows.length === 0 ? <Notice>No sales in this period.</Notice> : groupBy === "month" ? <Months summary={summary} /> : <Bars summary={summary} />}
        {summary.notShown.groups > 0 && (
          <p className="muted">
            Not shown: {plural(summary.notShown.groups, `more ${groupBy}`)} worth {money(currency, summary.notShown.revenue)}.
          </p>
        )}
        {summary.rows.length > 0 && <Numbers summary={summary} />}
      </div>
    </div>
  );
}

const revenueOf = (row: Summary["rows"][number]) => Number(row.revenue ?? 0);

/** Every month from the first to the last. A month without sales has no row, and leaving it out would bend the time axis. */
export function fillMonths(rows: Summary["rows"]): { month: string; revenue: number; orders: number }[] {
  const byMonth = new Map(rows.map((r) => [String(r.month), r]));
  const keys = [...byMonth.keys()].sort();
  const [start, end] = [keys[0], keys.at(-1)];
  if (!start || !end) return [];
  const filled = [];
  const at = new Date(`${start}-01T00:00:00Z`);
  for (let key = start; key <= end; key = at.toISOString().slice(0, 7)) {
    const row = byMonth.get(key);
    filled.push({ month: key, revenue: row ? revenueOf(row) : 0, orders: Number(row?.orders ?? 0) });
    at.setUTCMonth(at.getUTCMonth() + 1);
  }
  return filled;
}

/** Round axis steps: 0, 200K, 400K. At most five. */
export function ticksFor(max: number): number[] {
  if (max <= 0) return [0];
  const rough = max / 4;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((n) => n * power).find((n) => n >= rough) ?? rough;
  return Array.from({ length: Math.ceil(max / step - 1e-9) + 1 }, (_, i) => i * step);
}

function Months({ summary }: { summary: Summary }) {
  const months = fillMonths(summary.rows);
  const best = months.reduce((top, m, i) => (m.revenue > (months[top]?.revenue ?? 0) ? i : top), 0);
  const [active, setActive] = useState<number | null>(null);
  const ticks = ticksFor(months[best]?.revenue ?? 0);
  const top = ticks.at(-1) || 1;
  const shown = months[active ?? best];
  // Labels need about 60 pixels each: at most seven, evenly spread.
  const every = Math.ceil(months.length / 7);

  function onKey(event: KeyboardEvent) {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (!step) return;
    event.preventDefault();
    setActive(Math.min(months.length - 1, Math.max(0, (active ?? best) + step)));
  }
  return (
    <div>
      <p role="status" style={{ marginBottom: 14 }}>
        {shown && (
          <>
            <strong>{money(summary.currency, shown.revenue)}</strong>{" "}
            <span className="muted">
              {active === null ? "best month, " : ""}
              {month(shown.month)}, {plural(shown.orders, "order")}
            </span>
          </>
        )}
      </p>
      <div
        className="plot"
        role="group"
        tabIndex={0}
        aria-label={`Columns of revenue for ${plural(months.length, "month")}. Use the left and right arrow keys to read each month.`}
        onKeyDown={onKey}
        onPointerLeave={() => setActive(null)}
        onBlur={() => setActive(null)}
      >
        {ticks.map((t) => (
          <div key={t} className="tick" style={{ bottom: `${(100 * t) / top}%` }} aria-hidden="true">
            <span>{compact(t)}</span>
          </div>
        ))}
        <div className="columns" aria-hidden="true">
          {months.map((m, i) => (
            <div key={m.month} className={i === active ? "slot active" : "slot"} style={{ height: "100%" }} onPointerEnter={() => setActive(i)} onPointerDown={() => setActive(i)}>
              <div className="column" style={{ height: `${(100 * m.revenue) / top}%` }} />
            </div>
          ))}
        </div>
      </div>
      <div className="months" aria-hidden="true">
        {months.map((m, i) => (
          <span key={m.month}>{i % every === 0 ? month(m.month) : ""}</span>
        ))}
      </div>
    </div>
  );
}

function Bars({ summary }: { summary: Summary }) {
  const top = Math.max(...summary.rows.map(revenueOf), 1);
  return (
    <ol className="bars">
      {summary.rows.map((row, i) => (
        <li key={i}>
          <div>{String(row[summary.groupBy] ?? "")}</div>
          <div className="bar">
            {/* The longest bar takes 70%, so its number always fits beside it. */}
            <i style={{ width: `${(70 * revenueOf(row)) / top}%` }} aria-hidden="true" />
            <span className="num">{money(summary.currency, revenueOf(row))}</span>
          </div>
        </li>
      ))}
    </ol>
  );
}

function Numbers({ summary }: { summary: Summary }) {
  const columns = Object.keys(summary.rows[0] ?? {});
  return (
    <details>
      <summary>Show the numbers</summary>
      <div className="scroll">
        <table>
          <thead>
            <tr>
              {columns.map((c) => (
                <th key={c} scope="col" className={typeof summary.rows[0]?.[c] === "number" ? "num" : undefined}>
                  {c.charAt(0).toUpperCase() + c.slice(1)}
                  {c === "revenue" ? ` (${summary.currency})` : ""}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {summary.rows.map((row, i) => (
              <tr key={i}>
                {columns.map((c) => {
                  const v = row[c];
                  return (
                    <td key={c} className={typeof v === "number" ? "num" : undefined}>
                      {typeof v === "number" ? number(v) : c === "month" ? month(String(v)) : (v ?? "")}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}
