# Check of step-07-multi-tenancy before commit

Checked on 19 December 2026 with the work-checker skill. Pass and fail come from the code's report, [`step-check.md`](step-check.md) (no AI in it, saved unedited). The leads in part 2 are Claude's reading: check each quote yourself before you act on it.

**Where it ran:** the Code tab, with `--live` but without `--run`. On this Windows laptop the checker's own self-test passed 35 of 38: `--run` can't start `npm` (Windows needs `npm.cmd`), and the seal on a saved report may not verify because Windows writes other line endings. The typecheck and the tests were run separately (see part 3). The files, secrets, rules and live checks don't depend on either problem.

## 1. What the code found

The exceptions, in the code's own words, then the likely cause:

- [ ] **"no package-lock.json committed: pin versions"**. Likely because nothing in step 07 is committed yet: `package-lock.json` is in the folder and not ignored, so it goes in with the first commit. Check it is in the GitHub Desktop list.
- [ ] **"looks like a secret assigned in code or config"** (`.dev.vars` line 1, `.dev.vars.production` line 2) and **"looks like a Postgres connection string with a password"** (`.env`, `.env.dev`, `.env.step-07` lines 2 and 4, `.env.test`). These are real secrets, and they are where they belong: all six files are git-ignored and were never committed. Check that none of them appears in GitHub Desktop's list of changes.
- [ ] **"looks like a secret assigned in code or config"** (`src/auth.cli.ts` line 13). Looks like a false alarm: the line sits under the comment "Not a secret: the CLI only reads the schema and never signs anything." The same line was in step 06.
- [ ] **"looks like a secret assigned in code or config"** (`step-check-review.md`). An earlier version of this review quoted that same dummy line. This version doesn't.
- [ ] **"it answered HTTP 403, not 401"** and **"no `resource_metadata=…` in the WWW-Authenticate header"**. Looks like a false alarm: the 403 body is Cloudflare's "Error code: 1010", which blocks Python's default browser signature before the request reaches the Worker. The same call with curl gets `401` and `WWW-Authenticate: Bearer resource_metadata="https://learn-mcp-step-07.farhankhanawan.workers.dev/.well-known/oauth-protected-resource/mcp"`, and claude.ai and ChatGPT both signed in. Step 06's server gets the same 403 from Python.

## 2. Claude's review: leads to check yourself

One line per Submission checklist item, in the README's order:

- [ ] **Fork synced with the bootcamp repo.** Can't tell from the files: check in GitHub Desktop (or on github.com, **Sync fork**).
- [ ] **All code in `step-07-multi-tenancy/` and pushed.** Not pushed yet.
- [ ] **No secrets committed.** Evidence found: the secret files are git-ignored (part 1).
- [ ] **Deployed and the `/mcp` URL works.** Evidence found: version a41690df answers 401 with the resource metadata, and both apps used it on 18 December.
- [ ] **TENANCY.md: comparison, decision and test results.** Evidence found: "## The three models", "## The decision", "## Isolation test results", "### Live results" (`TENANCY.md`).
- [ ] **Tenant isolation: the suite passes for a shared and a dedicated company, no tool takes a company or user ID.** Evidence found: `test/tenancy/isolation.test.ts`, line 77: `const guess = await call("get_order", { orderId: theirs }, token);`, and line 80 compares it with the answer for a number nobody has. The code report says "No tool input takes a company or user ID: yes".
- [ ] **Works in claude.ai.** Evidence found: `claude.png`, `claude-2.png`, and the log rows in `NOTES.md` ("Connected clients").
- [ ] **Works in ChatGPT.** Evidence found: `chatgpt.png` to `chatgpt-6.png`, and the same table.
- [ ] **Screenshots of two users in different companies, and a refused cross-company request.** Evidence found: `chatgpt-3.png` ("Order #1258 was not found in your current company, bilal company") and `chatgpt-6.png` (the 403).
- [ ] **NOTES.md starts with the live URL.** Evidence found: "**Live MCP URL:** https://learn-mcp-step-07.farhankhanawan.workers.dev/mcp" (line 3).
- [ ] **Reflection, three lines in your own words.** Evidence found, but drafted by Claude from what happened: read it and change anything that isn't how you would say it.
- [ ] **Tagged `step-07-done` and pushed.** Not yet.
- [ ] **Form updated.** Can't tell from the files.

Other leads:

- [ ] **Where the company comes from.** `const tenant = await resolveTenant(workerEnv.AUTH_DB, claims);` (`src/index.ts`, line 429). Membership, role and status are read again each time: `WHERE m.userId = ?1 AND m.organizationId = ?2 AND t.status = 'active' LIMIT 1` (`src/tenant.ts`, line 38).
- [ ] **The new table's policy.** `USING (org_id = current_setting('app.tenant_id', true))` and `WITH CHECK (org_id = current_setting('app.tenant_id', true));` (`db/migrations/0010_company_settings.sql`, lines 20 and 21).
- [ ] **NOTES.md and TENANCY.md in your own words.** Both were drafted by Claude. Be ready to explain each part yourself in the milestone 8 defence video.

## 3. Not checked by the code

- The typecheck and tests: run separately in the Code tab. `npm run typecheck` is clean; `npm test` passed 144 of 144 in five runs in a row on the Neon test branch. The checker itself did not run them.
- The deployed secret's value.

## 4. Your decisions

- [ ] Whether the NOTES.md, TENANCY.md and reflection wording is yours.
- [ ] Whether to commit `step-check.md` and this review (earlier steps didn't), or delete them first.
