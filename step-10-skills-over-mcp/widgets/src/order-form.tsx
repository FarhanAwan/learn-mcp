// The order form. Filling it in saves nothing; "Save this order" asks the host to call
// create_order, and the server checks it like any other call.
//
// Two rules keep one order from becoming two: the button is off while a save runs,
// and when nobody knows whether a save went through, the form says so and stops.
//
// There is no <form> element on purpose. Hosts run screens in a locked frame, and
// without "allow-forms" the browser drops a form's submit event without a word.

import type { App } from "@modelcontextprotocol/ext-apps";
import { useViewState } from "@modelcontextprotocol/ext-apps/react";
import { useId, useState } from "react";
import type { z } from "zod";
import { OrderFormData, SavedOrder } from "../../src/outputs";
import { day, money, number, plural } from "./format";
import { callTool, useToolResult } from "./host";
import { Notice, WhenReady } from "./screen";

type FormData = z.infer<typeof OrderFormData>;
type Saved = z.infer<typeof SavedOrder>;
type Line = { key: number; product: string; quantity: string };

export function OrderForm({ app }: { app: App }) {
  const received = useToolResult(app, OrderFormData);
  return (
    <WhenReady received={received} waiting="Opening the order form…">
      {(data) => <Form app={app} data={data} />}
    </WhenReady>
  );
}

/** What is still wrong with the order, by field. The server checks it all again. */
export function check(customer: string, date: string, lines: Line[], today: string) {
  const problems: Record<string, string> = {};
  if (!customer.trim()) problems.customer = "Choose a customer.";
  if (!date) problems.date = "Choose a date.";
  else if (date > today) problems.date = "The date can't be in the future.";
  const seen = new Set<string>();
  for (const line of lines) {
    const product = line.product.trim().toLowerCase();
    if (!product) problems[`product-${line.key}`] = "Choose a product.";
    else if (seen.has(product)) problems[`product-${line.key}`] = "This product is already on the order. Change its quantity instead.";
    seen.add(product);
    if (!/^\d{1,5}$/.test(line.quantity.trim()) || Number(line.quantity) < 1 || Number(line.quantity) > 10_000) problems[`quantity-${line.key}`] = "1 to 10,000.";
  }
  return problems;
}

function Form({ app, data }: { app: App; data: FormData }) {
  const { currency, today, products, prefill } = data;
  // The host may keep this for us, so a chat opened again shows the saved order and
  // not an empty form that invites a second one. Hosts without it lose nothing else.
  const [kept, keep] = useViewState<{ version: 1; saved: Saved | null }>(app, { version: 1, saved: null });
  const saved = kept.version === 1 && SavedOrder.safeParse(kept.saved).success ? kept.saved : null;

  const [customer, setCustomer] = useState(prefill.customer ?? "");
  const [date, setDate] = useState(today);
  const [lines, setLines] = useState<Line[]>(() =>
    prefill.items.length ? prefill.items.map((i, key) => ({ key, product: i.product, quantity: String(i.quantity) })) : [{ key: 0, product: "", quantity: "1" }],
  );
  const [step, setStep] = useState<"edit" | "check" | "saving" | "stopped">("edit");
  const [showProblems, setShowProblems] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);

  const problems = check(customer, date, lines, today);
  const problemOf = (field: string) => (showProblems ? problems[field] : undefined);
  const priceOf = (product: string) => products.find((p) => p.name.toLowerCase() === product.trim().toLowerCase())?.price;
  const amounts = lines.map((l) => (priceOf(l.product) ?? Number.NaN) * Number(l.quantity || Number.NaN));
  const total = amounts.reduce((sum, a) => sum + (Number.isNaN(a) ? 0 : a), 0);
  const change = (key: number, patch: Partial<Line>) => setLines((all) => all.map((l) => (l.key === key ? { ...l, ...patch } : l)));

  function review() {
    setRefusal(null);
    if (Object.keys(problems).length) return setShowProblems(true);
    setShowProblems(false);
    setStep("check");
  }

  async function save() {
    setStep("saving");
    const order = { customer: customer.trim(), items: lines.map((l) => ({ product: l.product.trim(), quantity: Number(l.quantity) })), orderDate: date };
    const answer = await callTool(app, SavedOrder, "create_order", order);
    if (answer.ok) {
      keep({ version: 1, saved: answer.data });
      tellModel(app, answer.data);
      return;
    }
    setRefusal(answer.message);
    setStep(answer.why === "unknown" ? "stopped" : "edit");
  }

  if (saved) return <SavedNote order={saved} />;
  if (step === "stopped") {
    return (
      <div className="stack">
        <h1>Was the order saved?</h1>
        <Notice kind="error">
          {refusal} The order for {customer} may or may not be saved. Before you save it again, ask in the chat to see today's orders for this customer.
        </Notice>
        <div>
          <button type="button" onClick={() => setStep("edit")}>
            I checked, it isn't saved
          </button>
        </div>
      </div>
    );
  }
  if (step === "check" || step === "saving") {
    return (
      <div className="stack">
        <header>
          <h1>Check the order</h1>
          <p className="muted">
            {customer}, {day(date)}
          </p>
        </header>
        <ul className="lines">
          {lines.map((l, i) => (
            <li key={l.key}>
              {number(Number(l.quantity))} x {l.product}
              {!Number.isNaN(amounts[i] ?? Number.NaN) && <span className="muted"> = {money(currency, amounts[i] ?? 0)}</span>}
            </li>
          ))}
        </ul>
        <Total currency={currency} total={total} complete={amounts.every((a) => !Number.isNaN(a))} />
        <p className="muted">This saves a real order, and it can't be undone here.</p>
        <div className="row">
          <button type="button" className="main" onClick={save} disabled={step === "saving"}>
            {step === "saving" ? "Saving…" : "Save this order"}
          </button>
          <button type="button" onClick={() => setStep("edit")} disabled={step === "saving"}>
            Go back
          </button>
        </div>
      </div>
    );
  }

  const nextKey = Math.max(...lines.map((l) => l.key)) + 1;
  return (
    <div className="stack">
      <h1>New order</h1>
      {data.notFound.length > 0 && <Notice>Not in your lists, so please choose: {data.notFound.map((n) => `"${n}"`).join(", ")}.</Notice>}
      {refusal && <Notice kind="error">{refusal}</Notice>}
      <div className="fields">
        <Pick
          label="Customer"
          value={customer}
          onChange={setCustomer}
          problem={problemOf("customer")}
          options={data.customers.map((c) => ({ value: c.value, label: c.value === c.name ? `${c.name}, ${c.city}` : `${c.name}, ${c.city} (${c.value})` }))}
          notListed={data.notListed.customers}
        />
        <Field label="Date" problem={problemOf("date")}>
          {(props) => <input {...props} type="date" value={date} max={today} onChange={(e) => setDate(e.target.value)} />}
        </Field>
      </div>
      {lines.map((line, i) => (
        <div key={line.key} className="line" role="group" aria-label={`Line ${i + 1}`}>
          <Pick
            label="Product"
            value={line.product}
            onChange={(product) => change(line.key, { product })}
            problem={problemOf(`product-${line.key}`)}
            options={products.map((p) => ({ value: p.name, label: `${p.name}, ${money(currency, p.price)}` }))}
            notListed={data.notListed.products}
          />
          <Field label="Quantity" problem={problemOf(`quantity-${line.key}`)}>
            {(props) => <input {...props} type="text" inputMode="numeric" value={line.quantity} onChange={(e) => change(line.key, { quantity: e.target.value })} />}
          </Field>
          <div className="row spread">
            <span className="muted">{Number.isNaN(amounts[i] ?? Number.NaN) ? "" : money(currency, amounts[i] ?? 0)}</span>
            {lines.length > 1 && (
              <button type="button" className="link" aria-label={`Remove line ${i + 1}`} onClick={() => setLines((all) => all.filter((l) => l.key !== line.key))}>
                Remove
              </button>
            )}
          </div>
        </div>
      ))}
      <div className="row spread">
        <button type="button" disabled={lines.length >= 50} onClick={() => setLines((all) => [...all, { key: nextKey, product: "", quantity: "1" }])}>
          Add a product
        </button>
        <Total currency={currency} total={total} complete={amounts.every((a) => !Number.isNaN(a))} />
      </div>
      <div>
        <button type="button" className="main" onClick={review}>
          Check the order
        </button>
      </div>
    </div>
  );
}

/** The prices are today's catalog prices as the form opened; the server uses the price at the moment of saving. */
function Total({ currency, total, complete }: { currency: string; total: number; complete: boolean }) {
  return (
    <p>
      <span className="muted">{complete ? "Total at today's prices" : "Total so far"}</span> <strong>{money(currency, total)}</strong>
    </p>
  );
}

function SavedNote({ order }: { order: Saved }) {
  return (
    <div className="stack">
      <h1>Order #{order.orderId} is saved</h1>
      <Notice kind="success">
        {order.customer}, {day(order.date)}, {plural(order.items.length, "line")}, total {money(order.currency, order.total)}
      </Notice>
      <ul className="lines">
        {order.items.map((i) => (
          <li key={i.product}>
            {number(i.quantity)} x {i.product} at {money(order.currency, i.unitPrice)} = {money(order.currency, i.amount)}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The model didn't make this call, so it doesn't know. Tell it, or it might offer to save the order again. */
function tellModel(app: App, order: Saved) {
  if (!app.getHostCapabilities()?.updateModelContext) return;
  const text = `The user saved order #${order.orderId} with the order form: ${order.customer}, ${order.date}, ${order.items.map((i) => `${i.quantity} x ${i.product}`).join("; ")}, total ${order.currency} ${order.total}. It is done: don't create it again.`;
  app.updateModelContext({ content: [{ type: "text", text }] }).catch(() => undefined);
}

type FieldProps = { id: string; "aria-invalid": boolean; "aria-describedby"?: string };

function Field({ label, problem, children }: { label: string; problem?: string; children: (props: FieldProps) => React.ReactNode }) {
  const id = useId();
  return (
    <div className="label">
      <label htmlFor={id}>{label}</label>
      {children({ id, "aria-invalid": Boolean(problem), ...(problem ? { "aria-describedby": `${id}-problem` } : {}) })}
      {problem && (
        <span id={`${id}-problem`} className="problem">
          {problem}
        </span>
      )}
    </div>
  );
}

/** A list to choose from, or, when the company has more names than we send, a box to type in with suggestions. */
function Pick(props: { label: string; value: string; onChange: (value: string) => void; problem?: string; options: { value: string; label: string }[]; notListed: number }) {
  const { label, value, onChange, problem, options, notListed } = props;
  const listId = useId();
  if (notListed > 0) {
    return (
      <Field label={`${label} (type the full name)`} problem={problem}>
        {(field) => (
          <>
            <input {...field} type="text" list={listId} value={value} onChange={(e) => onChange(e.target.value)} />
            <datalist id={listId}>
              {options.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </datalist>
          </>
        )}
      </Field>
    );
  }
  return (
    <Field label={label} problem={problem}>
      {(field) => (
        <select {...field} value={value} onChange={(e) => onChange(e.target.value)}>
          <option value="">Choose…</option>
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      )}
    </Field>
  );
}
