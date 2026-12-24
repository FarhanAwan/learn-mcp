// How every tool runs and answers: one log line per call, and errors the model can act on.

import { DatabaseUnavailable, errorCode, OutcomeUnknown } from "./db";
import { EmbeddingFailed } from "./embed.ts";
import { InvalidRequest } from "./orders";
import { OUTCOME_KEY } from "./outputs";
import { DocumentRejected } from "./passages.ts";
import { isAdmin, type TenantContext } from "./tenant";

/** The person's role doesn't allow this. */
export class Forbidden extends Error {}

/** The role decides what a person may do. Checked on every call, on the server: hiding a tool's name never stops a direct call. */
export function requireAdmin(ctx: TenantContext, what: string) {
  if (!isAdmin(ctx)) {
    throw new Forbidden(`Forbidden (403): only a company admin can ${what}. Your role in this company is "${ctx.role}". Ask an admin of your company.`);
  }
}

// A tool result the model can recover from: say what went wrong and what to
// do next, instead of throwing an error the model can't act on.
export function toolError(text: string, meta?: Record<string, unknown>) {
  return { isError: true, content: [{ type: "text" as const, text }], ...(meta ? { _meta: meta } : {}) };
}

/** What one call's work gets: pass `note` to forTenant() so the log can say which database was really used. */
export type Note = { onDatabase: (name: string) => void };

/**
 * Run one call's work, log one line about it, and turn a failure into an answer.
 *
 * The line holds the tool, the company, the person and the AI app (IDs only), the
 * database the call reached, the outcome and the time. Never rows, SQL, names,
 * emails or a database message: logs are read by people who may not see a
 * customer's data, and row-level security doesn't reach them.
 */
export async function logged<R>(what: string, ctx: TenantContext, app: string, work: (note: Note) => Promise<R>): Promise<R> {
  const started = Date.now();
  let database = "none";
  const line = (outcome: string, code?: string) =>
    JSON.stringify({ tool: what, company: ctx.orgId, user: ctx.userId, app, database, outcome, ...(code ? { code } : {}), ms: Date.now() - started });
  try {
    const result = await work({ onDatabase: (name) => (database = name) });
    console.log(line("ok"));
    return result;
  } catch (err) {
    if (err instanceof InvalidRequest || err instanceof DocumentRejected) console.log(line("invalid_request"));
    else if (err instanceof Forbidden) console.log(line("forbidden"));
    // The model's own reason (unreachable, wrong size). It never holds the question or a rule.
    else if (err instanceof EmbeddingFailed) console.error(line("failed", `embedding_failed: ${err.message}`));
    else console.error(line("failed", errorCode(err)));
    throw err;
  }
}

export async function runTool<R>(tool: string, ctx: TenantContext, app: string, work: (note: Note) => Promise<R>): Promise<R | ReturnType<typeof toolError>> {
  try {
    return await logged(tool, ctx, app, work);
  } catch (err) {
    if (err instanceof InvalidRequest || err instanceof DocumentRejected || err instanceof Forbidden) return toolError(err.message);
    if (err instanceof EmbeddingFailed) {
      return toolError("The embeddings model didn't give a usable answer just now, so nothing was searched or saved. Wait a few seconds and try the same call once more.");
    }
    if (err instanceof DatabaseUnavailable) {
      return toolError("The company's database didn't answer just now (it may be waking up). Nothing was changed. Wait a few seconds and try the same call again.");
    }
    if (err instanceof OutcomeUnknown) {
      return toolError(
        "The connection dropped while saving, so the change may or may not have been saved. Don't send it again yet: look first, with list_orders for an order or get_company_settings for settings.",
        // For the order form: a person reads the sentence, the form reads this.
        { [OUTCOME_KEY]: "unknown" },
      );
    }
    return toolError("The server could not answer this. It is a problem on the server, not in the arguments: tell the user, and don't retry more than once.");
  }
}
