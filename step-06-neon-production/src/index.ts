import { requireMcpAuth } from "@better-auth/mcp";
import { McpServer, type McpRequestContext } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { ADMIN_ROLES, createAuth, MCP_PATH, mcpResource } from "./auth";
import { DatabaseUnavailable, errorCode, forTenant, OutcomeUnknown } from "./db";
import { createOrder, GROUPS, InvalidRequest, listOrders, salesSummary } from "./orders";
import { consentPage, messagePage, selectCompanyPage, signInPage } from "./pages";
import {
  answerQuestion,
  businessToday,
  compareDesigns,
  type DateRange,
  dataRange,
  describeSchema,
  isRealDate,
  PERIODS,
  QUESTION_NAMES,
  QUESTIONS,
  type ResultRow,
  resolvePeriod,
  TABLES,
  TOPIC_NAMES,
  TOPICS,
} from "./sales";
import { type Caller, companyName, listMembers, resolveCaller } from "./tenant";

// A tool result the model can recover from: say what went wrong and what to
// do next, instead of throwing an error the model can't act on.
function toolError(text: string) {
  return { isError: true, content: [{ type: "text" as const, text }] };
}

/**
 * Run one tool's database work, log one line about it, and turn a failure into an
 * answer the model can act on.
 *
 * The log holds the tool, the company's id, the outcome and the time taken. Never
 * rows, SQL, names or a database message: logs are read by people who may not see
 * a customer's data, and row-level security doesn't reach them.
 */
async function runTool<R>(tool: string, caller: Caller, work: () => Promise<R>): Promise<R | ReturnType<typeof toolError>> {
  const started = Date.now();
  const log = (outcome: string) => console.log(JSON.stringify({ tool, company: caller.orgId, outcome, ms: Date.now() - started }));
  try {
    const result = await work();
    log("ok");
    return result;
  } catch (err) {
    if (err instanceof InvalidRequest) {
      log("invalid_request");
      return toolError(err.message);
    }
    console.error(JSON.stringify({ tool, company: caller.orgId, outcome: "failed", code: errorCode(err), ms: Date.now() - started }));
    if (err instanceof DatabaseUnavailable) {
      return toolError("The sales database didn't answer just now (it may be waking up). Nothing was changed. Wait a few seconds and try the same call again.");
    }
    if (err instanceof OutcomeUnknown) {
      return toolError("The connection dropped while saving, so the order may or may not have been saved. Don't send it again yet: look for it with list_orders first.");
    }
    return toolError("The sales database could not answer this. It is a problem on the server, not in the arguments: tell the user, and don't retry more than once.");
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

// Each branch has its own description, so the published JSON Schema lists them
// under anyOf. Without one, Zod writes "type": ["string", "null"], which some
// clients can't read (the MCP Inspector's --strict check warns about it).
const None = z.null().describe("No value");
const Money = z.number().describe("An amount in PKR");
const Value = z.union([z.string().describe("Text, or a date as YYYY-MM-DD"), z.number().describe("A number; money is in PKR"), None]);
const DateOrNone = z.union([z.string().describe("A date as YYYY-MM-DD"), None]);
const Rows = z.array(z.record(z.string(), Value));
const DateText = z
  .string()
  .refine(isRealDate, "Use a real date written YYYY-MM-DD, for example 2026-11-30.")
  .describe("A date written YYYY-MM-DD.");

// Build a brand-new MCP server for one request, so no request shares a server
// with another. The sales data lives in Neon, never in memory.
//
// The caller (person, company, role) arrives in ctx.authInfo, put there by the
// token check below, and every tool closes over it. No tool takes a company or
// user ID as input. Two guards keep companies apart: every query filters on
// caller.orgId, and forTenant() sets that company for the transaction, so the
// database's row-level security filters again even if a query forgets.
function createServer(ctx: McpRequestContext): McpServer {
  const caller = ctx.authInfo?.extra?.caller as Caller | undefined;
  // The /mcp route always checks the token first, so this can only mean a wiring bug: fail closed.
  if (!caller) throw new Error("No verified caller for this MCP request.");
  const server = new McpServer({ name: "learn-mcp-step-06", version: "0.6.0" });

  server.registerTool(
    "describe_schema",
    {
      title: "Describe the sales database",
      description:
        "Describe how the sales database is designed: its tables, columns, primary keys, foreign keys and other rules, " +
        "and how many rows of each table belong to your company. " +
        "Use this when the user asks how the data is organised, what a table holds, how tables link, or why the design is normalized. " +
        "It returns the design only, never the sales themselves (use answer_business_question for those).",
      inputSchema: z.object({
        table: z
          .enum(TABLES)
          .optional()
          .describe("Describe only this table. Leave it out to describe all six tables (five normalized tables in sales, plus the original flat sheet staging.flat_sales)."),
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
      runTool("describe_schema", caller, async () => {
        const result = await forTenant(caller, (query) => describeSchema(query, caller.orgId, table));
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
        "Choose the period too: all_time, last_month, last_3_months, last_12_months, this_year (counted from today), or custom with from and to dates. " +
        "The answer says which dates the company's data covers; if the period has no sales, say so rather than guessing. " +
        "You can't send SQL: if no question fits, tell the user which questions are available.",
      inputSchema: z.object({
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
      let range: DateRange;
      try {
        range = resolvePeriod(period, new Date(`${businessToday()}T00:00:00Z`), from, to);
      } catch (err) {
        return toolError((err as Error).message);
      }
      return runTool("answer_business_question", caller, async () => {
        const result = await forTenant(caller, async (query) => {
          const covers = await dataRange(query, caller.orgId);
          const answer = await answerQuestion(query, caller.orgId, question, range, limit);
          return { covers, answer };
        });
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
      inputSchema: z.object({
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
      runTool("compare_designs", caller, async () => {
        const result = await forTenant(caller, (query) => compareDesigns(query, caller.orgId, topic));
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

  server.registerTool(
    "list_orders",
    {
      title: "List orders",
      description:
        "List your company's orders, newest first, one page at a time, with each order's customer, lines and total. " +
        "Use this when the user wants to see, find or check orders. For totals and rankings use get_sales_summary: don't page through orders to add them up. " +
        "Filter by date, customer and product to narrow the list. Each page also says how many orders match in all and what they are worth. " +
        "If nextCursor is not null there are more: to get the next page, call again with the same filters and cursor set to nextCursor. " +
        "Fetch another page only if the user asks for more or the answer needs it.",
      inputSchema: z.object({
        from: DateText.optional().describe("Only orders on or after this day (YYYY-MM-DD)."),
        to: DateText.optional().describe("Only orders on or before this day (YYYY-MM-DD)."),
        customer: z.string().trim().min(2).max(100).optional().describe("Only this customer: any part of the name, or the full email address."),
        product: z.string().trim().min(2).max(100).optional().describe("Only orders that include a product with this text in its name."),
        limit: z.number().int().min(1).max(50).default(20).describe("Orders per page, 1 to 50. Default 20."),
        cursor: z.string().min(1).max(200).optional().describe("nextCursor from the page before. Leave it out for the first page."),
      }),
      outputSchema: z.object({
        orders: z.array(
          z.object({
            orderId: z.number(),
            date: z.string(),
            customer: z.string(),
            city: z.string(),
            items: z.array(z.object({ product: z.string(), quantity: z.number(), unitPrice: Money })),
            total: Money,
          }),
        ),
        matchingOrders: z.number().describe("How many orders match the filters, on all pages together"),
        matchingValue: z.number().describe("What all matching orders are worth together, in PKR"),
        nextCursor: z.union([z.string().describe("Pass this as cursor to get the next page"), z.null().describe("This is the last page")]),
      }),
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ from, to, customer, product, limit, cursor }) => {
      if (from && to && from > to) return toolError(`"from" (${from}) is after "to" (${to}). Swap them and try again.`);
      return runTool("list_orders", caller, async () => {
        const result = await forTenant(caller, (query) => listOrders(query, caller.orgId, { from, to, customer, product }, limit, cursor));
        const lines = result.orders.map(
          (o) => `- #${o.orderId} | ${o.date} | ${o.customer}, ${o.city} | ${o.items.map((i) => `${i.quantity} x ${i.product} at ${i.unitPrice}`).join("; ")} | total PKR ${o.total}`,
        );
        const text = [
          `${result.orders.length} of ${result.matchingOrders} matching orders (worth PKR ${result.matchingValue} together), newest first:`,
          lines.join("\n") || "(no orders match: try fewer filters, or check the spelling of the customer or product)",
          result.nextCursor ? `More orders follow. Next page: same filters, cursor "${result.nextCursor}".` : "This is the last page.",
        ].join("\n");
        return { content: [{ type: "text" as const, text }], structuredContent: result };
      });
    },
  );

  server.registerTool(
    "get_sales_summary",
    {
      title: "Summarize sales",
      description:
        "Total your company's sales by month, by product or by customer, for a period. Returns a short table and the overall orders, units and revenue. " +
        "Use this for how much was sold, how sales changed over time, or who and what sells most. For single orders use list_orders. " +
        "Products and customers come ranked by revenue and cut at limit; notShown says how many groups and how much revenue were left out, so never present a cut list as complete.",
      inputSchema: z.object({
        groupBy: z.enum(GROUPS).describe("What to total by."),
        period: z.enum(PERIODS).default("all_time").describe("Which dates to look at, counted from today. Default all_time."),
        from: DateText.optional().describe("First day (YYYY-MM-DD), only when period is custom."),
        to: DateText.optional().describe("Last day, included (YYYY-MM-DD), only when period is custom."),
        limit: z.number().int().min(1).max(50).default(10).describe("How many products or customers to show, 1 to 50. Default 10. Months are always all shown."),
      }),
      outputSchema: z.object({
        groupBy: z.string(),
        period: z.object({ label: z.string(), from: DateOrNone, toExclusive: DateOrNone }),
        rows: Rows,
        totals: z.object({ orders: z.number(), units: z.number(), revenue: Money }),
        notShown: z.object({ groups: z.number(), revenue: Money }),
      }),
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ groupBy, period, from, to, limit }) => {
      let range: DateRange;
      try {
        range = resolvePeriod(period, new Date(`${businessToday()}T00:00:00Z`), from, to);
      } catch (err) {
        return toolError((err as Error).message);
      }
      return runTool("get_sales_summary", caller, async () => {
        const result = await forTenant(caller, (query) => salesSummary(query, caller.orgId, groupBy, range, limit));
        const { totals, notShown } = result;
        const text = [
          `Sales by ${groupBy}, ${range.label}: ${totals.orders} orders, ${totals.units} units, PKR ${totals.revenue} in total.`,
          showRows(result.rows, result.rows.length),
          ...(notShown.groups > 0 ? [`Not shown: ${notShown.groups} more ${groupBy}s worth PKR ${notShown.revenue}.`] : []),
        ].join("\n");
        return {
          content: [{ type: "text" as const, text }],
          structuredContent: { groupBy, period: { label: range.label, from: range.from, toExclusive: range.to }, ...result },
        };
      });
    },
  );

  server.registerTool(
    "create_order",
    {
      title: "Create an order",
      description:
        "Record a new order for one of your company's existing customers. This saves real data and there is no tool to undo it, " +
        "so before you call it, tell the user the customer, the products, the quantities and the date, and get their yes. " +
        "Prices are not an input: each line gets the product's current catalog price, and the answer shows the prices and total that were saved. " +
        "Call it once per order. If a call says the order may already be saved, check with list_orders instead of calling again. " +
        "It can't add customers or products, and it can't change an existing order.",
      // strictObject: an input we don't know (a price, a company id) is refused, not quietly ignored.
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
      outputSchema: z.object({
        orderId: z.number(),
        date: z.string(),
        customer: z.string(),
        items: z.array(z.object({ product: z.string(), quantity: z.number(), unitPrice: Money, amount: Money })),
        total: Money,
      }),
      // It adds and never overwrites (not destructive), but twice means two orders (not idempotent).
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (order) =>
      runTool("create_order", caller, async () => {
        const saved = await forTenant(caller, (query) => createOrder(query, caller.orgId, order), { write: true });
        const text = [
          `Saved order #${saved.orderId} for ${saved.customer}, dated ${saved.date}:`,
          ...saved.items.map((i) => `- ${i.quantity} x ${i.product} at PKR ${i.unitPrice} = PKR ${i.amount}`),
          `Total PKR ${saved.total}.`,
        ].join("\n");
        return { content: [{ type: "text" as const, text }], structuredContent: saved };
      }),
  );

  server.registerTool(
    "list_company_members",
    {
      title: "List company members",
      description:
        "List the people in the company you connected for, with each person's name, email and role (admin or member). " +
        "Only company admins may use it; for anyone else it returns an error saying so. " +
        "Use this when an admin asks who is in their company or team.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        company: z.string(),
        members: z.array(z.object({ name: z.string(), email: z.string(), role: z.string(), joinedAt: z.string() })),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      // The role check runs on every call, on the server. Listing the tool to
      // everyone is fine: hiding a tool's name never stops a direct call.
      if (!ADMIN_ROLES.has(caller.role)) {
        return toolError(
          `Forbidden (403): only a company admin can list the members. Your role in this company is "${caller.role}". Ask an admin of your company if you need the list.`,
        );
      }
      const [company, members] = await Promise.all([companyName(env.AUTH_DB, caller.orgId), listMembers(env.AUTH_DB, caller.orgId)]);
      const result = { company: company ?? "your company", members };
      const lines = members.map((m) => `- ${m.name} <${m.email}>: ${m.role}`);
      return { content: [{ type: "text", text: `${members.length} member(s) of ${result.company}:\n${lines.join("\n")}` }], structuredContent: result };
    },
  );

  return server;
}

// The handler holds no request data, so it is created once when the Worker
// starts. It serves Streamable HTTP at /mcp and calls createServer() per request.
//
// No change notices: this server has no resources, and step 04 explained why a
// broadcast notifier would leak one company's activity to another.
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
      const caller = await resolveCaller(workerEnv.AUTH_DB, claims);
      if (!caller) return signInAgain(resource, "You are not a member of the company this connection is for. Connect again and pick a company.");
      const token = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
      const clientId = typeof claims.azp === "string" ? claims.azp : typeof claims.client_id === "string" ? claims.client_id : "unknown";
      const scopes = typeof claims.scope === "string" ? claims.scope.split(" ").filter(Boolean) : [];
      return handler.fetch(req, {
        authInfo: { token, clientId, scopes, expiresAt: typeof claims.exp === "number" ? claims.exp : undefined, resource: new URL(resource), extra: { caller } },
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
  const { results } = await workerEnv.AUTH_DB.prepare(
    `SELECT o.id AS id, o.name AS name, m.role AS role
     FROM member m JOIN organization o ON o.id = m.organizationId
     WHERE m.userId = ?1 ORDER BY o.name`,
  )
    .bind(session.user.id)
    .all<{ id: string; name: string; role: string }>();
  return selectCompanyPage(results);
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
    if (request.method === "GET" && path === "/sign-in") return signInPage();
    if (request.method === "GET" && path === "/select-company") return serveSelectCompany(request, workerEnv);
    if (request.method === "GET" && path === "/consent") return serveConsent(request, workerEnv);
    if (request.method === "GET" && path === "/") {
      return messagePage("learn-mcp step 06", "This is a remote MCP server for sales data. Add " + new URL(MCP_PATH, workerEnv.BETTER_AUTH_URL).href + " as a connector in Claude or ChatGPT.");
    }
    return new Response("Not Found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
