// The shapes of the results that also fill a screen. The server uses these schemas
// as output schemas, and the widgets (widgets/src/) check what they receive with
// the same ones, so the two sides can't drift apart.
//
// Only Zod here: this file is bundled into the widgets too, so it must not import
// anything from the Worker.

import { z } from "zod";

// Each branch has its own description, so the published JSON Schema lists them
// under anyOf. Without one, Zod writes "type": ["string", "null"], which some
// clients can't read (the MCP Inspector's --strict check warns about it).
export const None = z.null().describe("No value");
export const Money = z.number().describe("An amount in the company's currency");
export const Value = z.union([z.string().describe("Text, or a date as YYYY-MM-DD"), z.number().describe("A number; money is in the company's currency"), None]);
export const DateOrNone = z.union([z.string().describe("A date as YYYY-MM-DD"), None]);
export const Rows = z.array(z.record(z.string(), Value));

// ---------------------------------------------------------------------------
// list_orders and the orders table
// ---------------------------------------------------------------------------

export const OrderOutput = z.object({
  orderId: z.number(),
  date: z.string(),
  customer: z.string(),
  city: z.string(),
  items: z.array(z.object({ product: z.string(), quantity: z.number(), unitPrice: Money })),
  total: Money,
  large: z.boolean().describe("Worth more than the company's large-order amount"),
});

export const OrdersPage = z.object({
  currency: z.string(),
  orders: z.array(OrderOutput),
  matchingOrders: z.number().describe("How many orders match the filters, on all pages together"),
  matchingValue: z.number().describe("What all matching orders are worth together, in the company's currency"),
  nextCursor: z.union([z.string().describe("Pass this as cursor to get the next page"), z.null().describe("This is the last page")]),
  // Repeated in the answer because the table's Next button must send the same
  // filters again, and not every app tells a screen what the model asked for.
  filters: z
    .object({ from: z.string().optional(), to: z.string().optional(), customer: z.string().optional(), product: z.string().optional(), limit: z.number() })
    .describe("The filters and page size used. Repeat them to get the next page"),
});

// ---------------------------------------------------------------------------
// get_sales_summary and the sales chart
// ---------------------------------------------------------------------------

export const SalesSummary = z.object({
  groupBy: z.string(),
  currency: z.string(),
  period: z.object({ label: z.string(), from: DateOrNone, toExclusive: DateOrNone }),
  rows: Rows,
  totals: z.object({ orders: z.number(), units: z.number(), revenue: Money }),
  notShown: z.object({ groups: z.number(), revenue: Money }),
  // For the chart's month / product / customer buttons, which ask again for the same period.
  request: z.object({ period: z.string(), from: z.string().optional(), to: z.string().optional(), limit: z.number() }).describe("The period and limit used"),
});

// ---------------------------------------------------------------------------
// open_order_form, create_order and the order form
// ---------------------------------------------------------------------------

export const OrderFormData = z.object({
  currency: z.string(),
  today: z.string().describe("Today's date where the company works"),
  customers: z.array(
    z.object({
      value: z.string().describe("What create_order takes as customer: the name, or the email when two customers share a name"),
      name: z.string(),
      city: z.string(),
    }),
  ),
  products: z.array(z.object({ name: z.string(), price: z.number().describe("Today's catalog price") })),
  notListed: z.object({ customers: z.number(), products: z.number() }).describe("How many are left out of the two lists"),
  prefill: z.object({
    customer: z.union([z.string().describe("The customer the form starts with"), z.null().describe("None chosen yet")]),
    items: z.array(z.object({ product: z.string(), quantity: z.number() })),
  }),
  notFound: z.array(z.string()).describe("Names that were asked for but aren't in this company's lists"),
});

export const SavedOrder = z.object({
  orderId: z.number(),
  date: z.string(),
  customer: z.string(),
  currency: z.string(),
  items: z.array(z.object({ product: z.string(), quantity: z.number(), unitPrice: Money, amount: Money })),
  total: Money,
});

/**
 * Set on an error result when a save may or may not have gone through. The form
 * then stops offering Save, because a second click could mean a second order.
 */
export const OUTCOME_KEY = "learn-mcp/outcome";
