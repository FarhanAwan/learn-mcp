// Made-up results in the shape the server sends. The type check fails here if the shape changes.
import type { z } from "zod";
import type { OrderFormData, OrdersPage, SalesSummary, SavedOrder } from "../../src/outputs";

const PRODUCTS = ["Basmati Rice 5kg", "Saffron 1g", "Green Tea 250g", "Cooking Oil 5L", "Lentils 1kg"];
const CUSTOMERS = [
  ["Fresh Basket", "Karachi"],
  ["Corner Store", "Lahore"],
  ["Daily Mart", "Multan"],
  ["Green Valley Traders", "Islamabad"],
] as const;

/** `count` orders in pages of `limit`, newest first. */
export function ordersPage(page = 0, limit = 5, count = 12): z.infer<typeof OrdersPage> {
  const all = Array.from({ length: count }, (_, i) => {
    const [customer, city] = CUSTOMERS[i % CUSTOMERS.length] ?? CUSTOMERS[0];
    const items = PRODUCTS.slice(0, (i % 3) + 1).map((product, k) => ({ product, quantity: k + i + 1, unitPrice: 450 * (k + 1) }));
    const total = items.reduce((sum, l) => sum + l.quantity * l.unitPrice, 0);
    return { orderId: 1257 - i, date: `2026-11-${String(28 - i).padStart(2, "0")}`, customer, city, items, total, large: total > 10_000 };
  });
  const orders = all.slice(page * limit, (page + 1) * limit);
  return {
    currency: "PKR",
    orders,
    matchingOrders: count,
    matchingValue: all.reduce((sum, o) => sum + o.total, 0),
    nextCursor: (page + 1) * limit < count ? `cursor-${page + 1}` : null,
    filters: { from: "2026-11-01", to: "2026-11-30", limit },
  };
}

export function summary(groupBy: "month" | "product" | "customer"): z.infer<typeof SalesSummary> {
  const rows = {
    // No row for February: nothing was sold then.
    month: [
      { month: "2026-01", orders: 21, revenue: 412_300 },
      { month: "2026-03", orders: 34, revenue: 731_850.5 },
      { month: "2026-04", orders: 28, revenue: 598_000 },
      { month: "2026-05", orders: 39, revenue: 905_400 },
    ],
    product: PRODUCTS.map((product, i) => ({ product, category: "Grocery", units: 900 - i * 150, revenue: 905_400 / (i + 1) })),
    customer: CUSTOMERS.map(([customer, city], i) => ({ customer, city, orders: 40 - i * 6, revenue: 700_000 / (i + 1) })),
  }[groupBy];
  return {
    groupBy,
    currency: "PKR",
    period: { label: "2026 so far", from: "2026-01-01", toExclusive: "2026-12-23" },
    rows,
    totals: { orders: 122, units: 2410, revenue: 2_647_550.5 },
    notShown: groupBy === "month" ? { groups: 0, revenue: 0 } : { groups: 3, revenue: 91_200 },
    request: { period: "this_year", limit: 10 },
  };
}

export const formData = (patch: Partial<z.infer<typeof OrderFormData>> = {}): z.infer<typeof OrderFormData> => ({
  currency: "PKR",
  today: "2026-12-22",
  customers: CUSTOMERS.map(([name, city]) => ({ value: name, name, city })),
  products: PRODUCTS.map((name, i) => ({ name, price: 450 * (i + 1) })),
  notListed: { customers: 0, products: 0 },
  prefill: { customer: null, items: [] },
  notFound: [],
  ...patch,
});

export const savedOrder = (orderId = 1258): z.infer<typeof SavedOrder> => ({
  orderId,
  date: "2026-12-22",
  customer: "Fresh Basket",
  currency: "PKR",
  items: [{ product: "Saffron 1g", quantity: 3, unitPrice: 900, amount: 2700 }],
  total: 2700,
});

/** Text from a customer record that is really page code (book lesson 20.7). */
export const NASTY = `<img src=x onerror="window.hacked=1"><script>window.hacked=1</script>`;
