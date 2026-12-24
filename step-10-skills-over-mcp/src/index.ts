import { requireMcpAuth } from "@better-auth/mcp";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { McpServer, type McpRequestContext } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { createAuth, MCP_PATH, mcpResource } from "./auth";
import { registerCompanyTools } from "./company-tools";
import { forTenant } from "./db";
import { companyName, listCompaniesOf, listInvitationsFor } from "./members";
import { orderFormLists } from "./order-form";
import { createOrder, getOrder, GROUPS, InvalidRequest, type ListedOrder, listOrders, salesSummary } from "./orders";
import { DateOrNone, OrderFormData, OrderOutput, OrdersPage, Rows, SalesSummary, SavedOrder } from "./outputs";
import { consentPage, invitationsPage, messagePage, selectCompanyPage, signInPage } from "./pages";
import { registerPlaybookTools } from "./playbook-tools";
import { registerPolicyTools } from "./policy-tools";
import {
  answerQuestion,
  businessToday,
  compareDesigns,
  dataRange,
  describeSchema,
  isRealDate,
  type Period,
  PERIODS,
  QUESTION_NAMES,
  QUESTIONS,
  type ResultRow,
  resolvePeriod,
  TABLES,
  TOPIC_NAMES,
  TOPICS,
} from "./sales";
import { companySettings } from "./settings";
import { registerSkills } from "./skills";
import { resolveTenant, type TenantContext } from "./tenant";
import { type Note, runTool, toolError } from "./tool-result";
import { registerWidgets, showsWidget, WIDGET_CAPABILITY, WIDGETS } from "./widgets";

/** A named period as dates. The financial year comes from the company's settings. */
async function rangeFor(tenant: TenantContext, note: Note, period: Period, from?: string, to?: string) {
  const fiscalStart = period === "this_fiscal_year" ? (await companySettings(tenant, note)).fiscalYearStartMonth : undefined;
  try {
    return resolvePeriod(period, new Date(`${businessToday()}T00:00:00Z`), from, to, fiscalStart);
  } catch (err) {
    throw new InvalidRequest((err as Error).message);
  }
}

// Results are shown to the model as short "column: value" lines; the full rows
// also go in structuredContent for clients that read it.
function showRows(rows: ResultRow[], max = 50): string {
  if (!rows.length) return "(no rows)";
  return rows
    .slice(0, max)
    .map((row) => "- " + Object.entries(row).map(([k, v]) => `${k}: ${v === null ? "none" : v}`).join(" | "))
    .join("\n");
}

const DateText = z
  .string()
  .refine(isRealDate, "Use a real date written YYYY-MM-DD, for example 2026-11-30.")
  .describe("A date written YYYY-MM-DD.");

const orderLine = (o: ListedOrder & { large: boolean }, currency: string) =>
  `- #${o.orderId} | ${o.date} | ${o.customer}, ${o.city} | ${o.items.map((i) => `${i.quantity} x ${i.product} at ${i.unitPrice}`).join("; ")} | total ${currency} ${o.total}${o.large ? " (large order)" : ""}`;

// In an app that shows screens the person already sees the rows, so repeating them
// is noise. In an app that doesn't, the text is all they get. The model knows
// which kind it is in, so the same sentence serves both.
const SCREEN_SHOWN = "If this app shows the screen, the user can already see it: add only a short comment and don't repeat its rows. If it doesn't, give the user the rows from the text answer. ";

// Build a brand-new MCP server for one request, so no request shares a server
// with another. The sales data lives in Neon, never in memory.
//
// The tenant context (company, person, role, tier) arrives in ctx.authInfo, put
// there by the token check below, and every tool and resource closes over it. No
// tool takes a company or user ID as input. Two guards keep companies apart: every
// query filters on tenant.orgId, and forTenant() sets that company for the
// transaction, so the database's row-level security filters again even if a query
// forgets. forTenant() also picks the company's database: nothing here knows
// whether that is the shared one or the company's own.
function createServer(ctx: McpRequestContext): McpServer {
  const tenant = ctx.authInfo?.extra?.tenant as TenantContext | undefined;
  // The /mcp route always checks the token first, so this can only mean a wiring bug: fail closed.
  if (!tenant) throw new Error("No tenant context for this MCP request.");
  const app = ctx.authInfo?.clientId ?? "unknown";
  const server = new McpServer({ name: "learn-mcp-step-10", version: "0.10.0" }, { capabilities: WIDGET_CAPABILITY });
  registerWidgets(server);
  registerSkills(server, tenant, app);

  server.registerTool(
    "describe_schema",
    {
      title: "Describe the sales database",
      description:
        "Describe how the sales database is designed: its tables, columns, primary keys, foreign keys and other rules, " +
        "and how many rows of each table belong to your company. " +
        "Use this when the user asks how the data is organised, what a table holds, how tables link, or why the design is normalized. " +
        "It returns the design only, never the sales themselves (use answer_business_question for those).",
      inputSchema: z.strictObject({
        table: z
          .enum(TABLES)
          .optional()
          .describe("Describe only this table. Leave it out to describe all eight tables (five normalized sales tables, the two policy tables searched by meaning, and the original flat sheet staging.flat_sales)."),
      }),
      outputSchema: z.object({
        tables: z.array(
          z.object({
            table: z.string(),
            description: z.string(),
            rowsInYourCompany: z.number(),
            columns: z.array(z.object({ name: z.string(), type: z.string(), nullable: z.boolean() })),
            primaryKey: z.string(),
            foreignKeys: z.array(z.string()),
            unique: z.array(z.string()),
            checks: z.array(z.string()),
          }),
        ),
      }),
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ table }) =>
      runTool("describe_schema", tenant, app, async (note) => {
        const result = await forTenant(tenant, (query) => describeSchema(query, tenant.orgId, table), note);
        const text = result.tables
          .map((t) =>
            [
              `${t.table} (${t.rowsInYourCompany} rows in your company): ${t.description}`,
              `  columns: ${t.columns.map((c) => `${c.name} ${c.type}${c.nullable ? "" : " not null"}`).join(", ")}`,
              `  ${t.primaryKey}`,
              ...t.foreignKeys.map((f) => `  ${f}`),
              ...t.unique.map((u) => `  ${u}`),
              ...(t.checks.length ? [`  checks: ${t.checks.join("; ")}`] : []),
            ].join("\n"),
          )
          .join("\n\n");
        return { content: [{ type: "text" as const, text }], structuredContent: result };
      }),
  );

  const questionList = QUESTION_NAMES.map((name) => `${name} (${QUESTIONS[name].description})`).join("; ");
  server.registerTool(
    "answer_business_question",
    {
      title: "Answer a sales question",
      description:
        "Answer a question about your company's sales from the database, by running one of ten fixed, reviewed queries. " +
        "For plain totals by month, product or customer use get_sales_summary instead, and for the orders themselves use list_orders. " +
        `Pick the question that matches what the user asks: ${questionList}. ` +
        "Choose the period too: all_time, last_month, last_3_months, last_12_months, this_year, this_fiscal_year (from the month the company's financial year starts), all counted from today, or custom with from and to dates. " +
        "The answer says which dates the company's data covers; if the period has no sales, say so rather than guessing. " +
        "You can't send SQL: if no question fits, tell the user which questions are available.",
      inputSchema: z.strictObject({
        question: z.enum(QUESTION_NAMES).describe("Which question to answer."),
        period: z.enum(PERIODS).default("all_time").describe("Which dates to look at. Default all_time."),
        from: DateText.optional().describe("First day (YYYY-MM-DD), only when period is custom."),
        to: DateText.optional().describe("Last day, included (YYYY-MM-DD), only when period is custom."),
        limit: z.number().int().min(1).max(50).default(10).describe("For ranked lists (top_products, best_customers and similar): how many rows, 1 to 50. Default 10."),
      }),
      outputSchema: z.object({
        question: z.string(),
        title: z.string(),
        period: z.object({ label: z.string(), from: DateOrNone, toExclusive: DateOrNone }),
        dataCovers: z.object({ first: DateOrNone, last: DateOrNone, orders: z.number() }),
        rows: Rows,
      }),
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ question, period, from, to, limit }) => {
      return runTool("answer_business_question", tenant, app, async (note) => {
        const range = await rangeFor(tenant, note, period, from, to);
        const result = await forTenant(tenant, async (query) => {
          const covers = await dataRange(query, tenant.orgId);
          const answer = await answerQuestion(query, tenant.orgId, question, range, limit);
          return { covers, answer };
        }, note);
        const structured = {
          question,
          title: result.answer.title,
          period: { label: range.label, from: range.from, toExclusive: range.to },
          dataCovers: result.covers,
          rows: result.answer.rows,
        };
        const covers = result.covers.orders
          ? `Your company's data covers ${result.covers.first} to ${result.covers.last} (${result.covers.orders} orders).`
          : "Your company has no sales data yet.";
        const text = `${result.answer.title}, ${range.label}. ${covers}\n${showRows(result.answer.rows)}`;
        return { content: [{ type: "text" as const, text }], structuredContent: structured };
      });
    },
  );

  const topicList = TOPIC_NAMES.map((name) => `${name} (${TOPICS[name].title.toLowerCase()}, ${TOPICS[name].anomaly})`).join("; ");
  server.registerTool(
    "compare_designs",
    {
      title: "Compare the flat sheet with the normalized design",
      description:
        "Run the same question on the original flat sales spreadsheet (staging.flat_sales) and on the normalized tables, and report where the answers differ and why. " +
        `Topics: ${topicList}. ` +
        "Use this when the user asks why the old spreadsheet gave wrong or contradictory answers (for example a customer with two cities, or totals that don't add up), or why normalization matters.",
      inputSchema: z.strictObject({
        topic: z.enum(TOPIC_NAMES).describe("Which comparison to run."),
      }),
      outputSchema: z.object({
        topic: z.string(),
        title: z.string(),
        anomaly: z.string(),
        explanation: z.string(),
        differences: z.array(z.string()),
        flat: Rows,
        normalized: Rows,
      }),
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ topic }) =>
      runTool("compare_designs", tenant, app, async (note) => {
        const { currency } = await companySettings(tenant, note);
        const result = await forTenant(tenant, (query) => compareDesigns(query, tenant.orgId, topic, currency), note);
        const text = [
          `${result.title} (${result.anomaly}). ${result.explanation}`,
          "What differs in your company's data:",
          ...result.differences.map((d) => `- ${d}`),
          `Flat sheet answer (${result.flat.length} rows):`,
          showRows(result.flat, 25),
          `Normalized answer (${result.normalized.length} rows):`,
          showRows(result.normalized, 25),
        ].join("\n");
        return { content: [{ type: "text" as const, text }], structuredContent: result };
      }),
  );

  registerAppTool(
    server,
    "list_orders",
    {
      title: "Show orders in a table",
      description:
        "Shows the orders table: your company's individual orders, newest first, one page at a time, with each order's customer, lines and total. " +
        "large is true when an order is worth more than the company's own large-order amount (get_company_settings shows it). " +
        "Use this when the user wants to see, find or check orders themselves (\"show me last month's orders\", \"what did Fresh Basket buy?\"). For one order whose number you know, use get_order. " +
        "For totals, rankings or how sales changed use get_sales_summary, which shows a chart: don't page through orders to add them up. To enter a new order use open_order_form. " +
        SCREEN_SHOWN +
        "Filter by date, customer and product to narrow the list. Each page also says how many orders match in all and what they are worth. " +
        "If nextCursor is not null there are more: to get the next page, call again with the same filters and cursor set to nextCursor. " +
        "Fetch another page only if the user asks for more or the answer needs it. The table has its own buttons for that.",
      inputSchema: z.strictObject({
        from: DateText.optional().describe("Only orders on or after this day (YYYY-MM-DD)."),
        to: DateText.optional().describe("Only orders on or before this day (YYYY-MM-DD)."),
        customer: z.string().trim().min(2).max(100).optional().describe("Only this customer: any part of the name, or the full email address."),
        product: z.string().trim().min(2).max(100).optional().describe("Only orders that include a product with this text in its name."),
        limit: z.number().int().min(1).max(50).default(20).describe("Orders per page, 1 to 50. Default 20."),
        cursor: z.string().min(1).max(200).optional().describe("nextCursor from the page before. Leave it out for the first page."),
      }),
      outputSchema: OrdersPage,
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
      _meta: showsWidget(WIDGETS.ordersTable),
    },
    async ({ from, to, customer, product, limit, cursor }) => {
      if (from && to && from > to) return toolError(`"from" (${from}) is after "to" (${to}). Swap them and try again.`);
      return runTool("list_orders", tenant, app, async (note) => {
        const settings = await companySettings(tenant, note);
        const page = await forTenant(tenant, (query) => listOrders(query, tenant.orgId, { from, to, customer, product }, limit, cursor), note);
        const result = { currency: settings.currency, ...page, orders: page.orders.map((o) => ({ ...o, large: o.total > settings.salesThreshold })), filters: { from, to, customer, product, limit } };
        const lines = result.orders.map((o) => orderLine(o, settings.currency));
        const text = [
          `${result.orders.length} of ${result.matchingOrders} matching orders (worth ${result.currency} ${result.matchingValue} together), newest first:`,
          lines.join("\n") || "(no orders match: try fewer filters, or check the spelling of the customer or product)",
          result.nextCursor ? `More orders follow. Next page: same filters, cursor "${result.nextCursor}".` : "This is the last page.",
        ].join("\n");
        return { content: [{ type: "text" as const, text }], structuredContent: result };
      });
    },
  );

  server.registerTool(
    "get_order",
    {
      title: "Get one order",
      description:
        "Show one of your company's orders by its number, with its customer, lines and total. " +
        "Use this when the user gives an order number. To find an order by customer, product or date use list_orders. " +
        "If the number isn't one of your company's orders, the answer says so and nothing more: don't guess other numbers.",
      inputSchema: z.strictObject({
        orderId: z.number().int().min(1).max(2_147_483_647).describe("The order number, for example 1042."),
      }),
      outputSchema: OrderOutput.extend({ currency: z.string() }),
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ orderId }) =>
      runTool("get_order", tenant, app, async (note) => {
        const { currency, salesThreshold } = await companySettings(tenant, note);
        const order = await forTenant(tenant, (query) => getOrder(query, tenant.orgId, orderId), note);
        const result = { ...order, large: order.total > salesThreshold, currency };
        return { content: [{ type: "text" as const, text: orderLine(result, currency) }], structuredContent: result };
      }),
  );

  registerAppTool(
    server,
    "get_sales_summary",
    {
      title: "Show sales in a chart",
      description:
        "Shows the sales chart: your company's sales totalled by month, by product or by customer, for a period, with the overall orders, units and revenue. " +
        "Use this for how much was sold, how sales changed over time (groupBy month), or what and who sells most (groupBy product or customer), and whenever the user asks for a chart or graph. For the orders themselves use list_orders. " +
        SCREEN_SHOWN +
        "Products and customers come ranked by revenue and cut at limit; notShown says how many groups and how much revenue were left out, so never present a cut list as complete.",
      inputSchema: z.strictObject({
        groupBy: z.enum(GROUPS).describe("What to total by."),
        period: z.enum(PERIODS).default("all_time").describe("Which dates to look at, counted from today. Default all_time."),
        from: DateText.optional().describe("First day (YYYY-MM-DD), only when period is custom."),
        to: DateText.optional().describe("Last day, included (YYYY-MM-DD), only when period is custom."),
        limit: z.number().int().min(1).max(50).default(10).describe("How many products or customers to show, 1 to 50. Default 10. Months are always all shown."),
      }),
      outputSchema: SalesSummary,
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
      _meta: showsWidget(WIDGETS.salesChart),
    },
    async ({ groupBy, period, from, to, limit }) => {
      return runTool("get_sales_summary", tenant, app, async (note) => {
        const range = await rangeFor(tenant, note, period, from, to);
        const { currency } = await companySettings(tenant, note);
        const result = await forTenant(tenant, (query) => salesSummary(query, tenant.orgId, groupBy, range, limit), note);
        const { totals, notShown } = result;
        const text = [
          `Sales by ${groupBy}, ${range.label}: ${totals.orders} orders, ${totals.units} units, ${currency} ${totals.revenue} in total.`,
          showRows(result.rows, result.rows.length),
          ...(notShown.groups > 0 ? [`Not shown: ${notShown.groups} more ${groupBy}s worth ${currency} ${notShown.revenue}.`] : []),
        ].join("\n");
        return {
          content: [{ type: "text" as const, text }],
          structuredContent: { groupBy, currency, period: { label: range.label, from: range.from, toExclusive: range.to }, ...result, request: { period, from, to, limit } },
        };
      });
    },
  );

  registerAppTool(
    server,
    "open_order_form",
    {
      title: "Open the order form",
      description:
        "Shows the order form, where the user picks a customer, products and quantities, checks the total and saves the order with a button. " +
        "Use this when the user wants to enter, add or place a new order (\"new order for Fresh Basket\"), or asks for a form. Pass along what they already told you and the form starts with it. " +
        "Opening the form saves nothing: the user saves it there, so don't also call create_order for the same order, and don't say an order was saved until you are told so. " +
        "If this app doesn't show the form, use the lists in the answer to ask for what is missing, then use create_order.",
      inputSchema: z.strictObject({
        customer: z.string().trim().min(1).max(200).optional().describe("The customer's full name or email address, if the user named one."),
        items: z
          .array(
            z.strictObject({
              product: z.string().trim().min(1).max(200).describe("The product's full name as it is in the catalog, for example Basmati Rice 5kg."),
              quantity: z.number().int().min(1).max(10_000).default(1).describe("How many units, 1 to 10,000. Default 1."),
            }),
          )
          .max(50)
          .optional()
          .describe("The products the user named, if any."),
      }),
      outputSchema: OrderFormData,
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
      _meta: showsWidget(WIDGETS.orderForm),
    },
    async (wanted) =>
      runTool("open_order_form", tenant, app, async (note) => {
        const { currency } = await companySettings(tenant, note);
        const lists = await forTenant(tenant, (query) => orderFormLists(query, tenant.orgId, wanted), note);
        const more = (n: number) => (n > 0 ? ` (and ${n} more)` : "");
        const text = [
          "The order form is ready. Nothing is saved yet.",
          `Customer: ${lists.prefill.customer ?? "not chosen"}. Lines: ${lists.prefill.items.map((i) => `${i.quantity} x ${i.product}`).join("; ") || "none"}.`,
          ...(lists.notFound.length ? [`Not in this company's lists: ${lists.notFound.map((n) => `"${n}"`).join(", ")}.`] : []),
          `Customers: ${lists.customers.map((c) => c.value).join(", ") || "none"}${more(lists.notListed.customers)}.`,
          `Products and today's prices (${currency}): ${lists.products.map((p) => `${p.name} ${p.price}`).join(", ") || "none"}${more(lists.notListed.products)}.`,
        ].join("\n");
        return { content: [{ type: "text" as const, text }], structuredContent: { currency, today: businessToday(), ...lists } };
      }),
  );

  // No screen of its own: calling it saves the order at once. The order form calls it
  // through the host when the user presses Save, and such a call gets every check a
  // call from the model gets: the token, the company, the membership, the schema.
  server.registerTool(
    "create_order",
    {
      title: "Create an order",
      description:
        "Record a new order for one of your company's existing customers. This saves real data and there is no tool to undo it, " +
        "so before you call it, tell the user the customer, the products, the quantities and the date, and get their yes. " +
        "Prices are not an input: each line gets the product's current catalog price, and the answer shows the prices and total that were saved. " +
        "Use it only when the user gave every detail in the chat. If something is missing, or they want to fill in or check a form, use open_order_form instead. " +
        "Call it once per order. If a call says the order may already be saved, check with list_orders instead of calling again. " +
        "It can't add customers or products, and it can't change an existing order.",
      inputSchema: z.strictObject({
        customer: z.string().trim().min(1).max(200).describe("The customer's full name, or their email address."),
        items: z
          .array(
            z.strictObject({
              product: z.string().trim().min(1).max(200).describe("The product's full name as it is in the catalog, for example Basmati Rice 5kg."),
              quantity: z.number().int().min(1).max(10_000).describe("How many units, a whole number from 1 to 10,000."),
            }),
          )
          .min(1)
          .max(50)
          .describe("The order's lines, 1 to 50, each product once."),
        orderDate: DateText.optional().describe("The day of the order (YYYY-MM-DD). Leave it out for today. Not in the future, and not more than a year ago."),
      }),
      outputSchema: SavedOrder,
      // It adds and never overwrites (not destructive), but twice means two orders (not idempotent).
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (order) =>
      runTool("create_order", tenant, app, async (note) => {
        // Read first: a failure here must not hide an order that was already saved.
        const { currency } = await companySettings(tenant, note);
        const saved = await forTenant(tenant, (query) => createOrder(query, tenant.orgId, order), { ...note, write: true });
        const text = [
          `Saved order #${saved.orderId} for ${saved.customer}, dated ${saved.date}:`,
          ...saved.items.map((i) => `- ${i.quantity} x ${i.product} at ${currency} ${i.unitPrice} = ${currency} ${i.amount}`),
          `Total ${currency} ${saved.total}.`,
        ].join("\n");
        return { content: [{ type: "text" as const, text }], structuredContent: { ...saved, currency } };
      }),
  );

  registerCompanyTools(server, tenant, app);
  registerPolicyTools(server, tenant, app);
  registerPlaybookTools(server, tenant, app);
  return server;
}

// The handler holds no request data, so it is created once when the Worker
// starts. It serves Streamable HTTP at /mcp and calls createServer() per request.
//
// No change notices: step 04 explained why a broadcast notifier would leak one
// company's activity to another.
const handler = createMcpHandler(createServer, { route: MCP_PATH });

/** A 401 that sends the AI app back to sign in, naming where to find the sign-in server. */
function signInAgain(resource: string, description: string): Response {
  const metadata = new URL("/.well-known/oauth-protected-resource" + new URL(resource).pathname, resource).href;
  return Response.json(
    { jsonrpc: "2.0", error: { code: -32001, message: description }, id: null },
    { status: 401, headers: { "WWW-Authenticate": `Bearer error="invalid_token", error_description="${description}", resource_metadata="${metadata}"` } },
  );
}

// /mcp: no token, a bad token, or a token for another server gets a 401 whose
// WWW-Authenticate header points at the protected-resource metadata, which is how
// Claude and ChatGPT discover where to sign in. A good token goes on to the MCP handler.
async function serveMcp(request: Request, workerEnv: Env): Promise<Response> {
  const auth = createAuth(workerEnv);
  const resource = mcpResource(workerEnv);
  const guarded = requireMcpAuth(
    auth,
    async (req, claims) => {
      // Signature, issuer, audience (this /mcp address only) and expiry are already checked.
      // Who is this, for which company, and is that still true? One query, on every request.
      const tenant = await resolveTenant(workerEnv.AUTH_DB, claims);
      if (!tenant) return signInAgain(resource, "You have no access to the company this connection is for. Connect again and pick a company.");
      const token = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
      const clientId = typeof claims.azp === "string" ? claims.azp : typeof claims.client_id === "string" ? claims.client_id : "unknown";
      const scopes = typeof claims.scope === "string" ? claims.scope.split(" ").filter(Boolean) : [];
      return handler.fetch(req, {
        authInfo: { token, clientId, scopes, expiresAt: typeof claims.exp === "number" ? claims.exp : undefined, resource: new URL(resource), extra: { tenant } },
      });
    },
    { resource },
  );
  return guarded(request);
}

// The sign-in pages need the signed-in browser session, which Better Auth reads from its cookie.
async function serveSelectCompany(request: Request, workerEnv: Env): Promise<Response> {
  const auth = createAuth(workerEnv);
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) return messagePage("Signed out", "Your sign-in has ended. Go back to the AI app and connect again.", 401);
  return selectCompanyPage(await listCompaniesOf(workerEnv.AUTH_DB, session.user.id), session.user.email);
}

// Where an invited person accepts. Without a verified email the page shows nothing
// about any invitation, because the address might belong to somebody else.
async function serveInvitations(request: Request, workerEnv: Env): Promise<Response> {
  const session = await createAuth(workerEnv).api.getSession({ headers: request.headers });
  if (!session) return Response.redirect(new URL("/sign-in", workerEnv.BETTER_AUTH_URL).href, 302);
  const { email, emailVerified } = session.user;
  return invitationsPage(email, emailVerified ? await listInvitationsFor(workerEnv.AUTH_DB, email) : null);
}

async function serveConsent(request: Request, workerEnv: Env): Promise<Response> {
  const auth = createAuth(workerEnv);
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) return messagePage("Signed out", "Your sign-in has ended. Go back to the AI app and connect again.", 401);
  const url = new URL(request.url);
  const clientId = url.searchParams.get("client_id") ?? "";
  const client = await workerEnv.AUTH_DB.prepare("SELECT name FROM oauthClient WHERE clientId = ?1").bind(clientId).first<{ name: string | null }>();
  const orgId = (session.session as Record<string, unknown>).activeOrganizationId;
  const company = typeof orgId === "string" ? await companyName(workerEnv.AUTH_DB, orgId) : null;
  return consentPage({
    clientName: client?.name || "An AI app",
    companyName: company ?? "(none chosen)",
    email: session.user.email,
    scopes: (url.searchParams.get("scope") ?? "").split(" ").filter(Boolean),
  });
}

export default {
  async fetch(request, workerEnv) {
    const url = new URL(request.url);
    const path = url.pathname;
    if (path === MCP_PATH) return serveMcp(request, workerEnv);
    // Better Auth answers its own routes: sign-in, OAuth (authorize, token,
    // register, consent), the signing keys and the /.well-known/ discovery documents.
    if (path.startsWith("/api/auth/") || path.startsWith("/.well-known/")) return createAuth(workerEnv).handler(request);
    if (request.method === "GET" && path === "/sign-in") return signInPage(url.searchParams.has("sig"));
    if (request.method === "GET" && path === "/invitations") return serveInvitations(request, workerEnv);
    if (request.method === "GET" && path === "/select-company") return serveSelectCompany(request, workerEnv);
    if (request.method === "GET" && path === "/consent") return serveConsent(request, workerEnv);
    if (request.method === "GET" && path === "/") {
      return messagePage("learn-mcp step 10", "This is a remote MCP server for sales data, sales policies and sales skills. Add " + new URL(MCP_PATH, workerEnv.BETTER_AUTH_URL).href + " as a connector in Claude or ChatGPT.");
    }
    return new Response("Not Found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
