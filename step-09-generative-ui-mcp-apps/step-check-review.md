# Check of step-09-generative-ui-mcp-apps before commit

Checked on 23 December 2026 with the work-checker skill. Pass and fail come from the code's report, [`step-check.md`](step-check.md) (no AI in it, saved unedited). The leads in part 2 are Claude's reading: check each quote yourself before you act on it.

**Where it ran:** the Code tab, with `--live` but without `--run`. On this Windows laptop the checker's own self-test passed 35 of 38, as in steps 07 and 08, and it says not to trust it until that is fixed. I tried `--run`: it stopped with "[WinError 2] The system cannot find the file specified", because it can't start `npm` (Windows needs `npm.cmd`), so it tested nothing. The seal on a saved report may not verify either. The typecheck and the tests were run separately (see part 3).

## 1. What the code found

12 exceptions, in the code's own words, then the likely cause:

- [ ] **"no package-lock.json committed: pin versions"**. Likely because nothing in step 09 is committed yet: the file is in the folder and not ignored. Check it is in the GitHub Desktop list.
- [ ] **"looks like a secret assigned in code or config"** (`.dev.vars` line 1, `.dev.vars.production` line 1) and **"looks like a Postgres connection string with a password"** (`.env`, `.env.dev`, `.env.step-09`, `.env.test`, six lines). These are real secrets, and they are where they belong: all are git-ignored and were never committed. Check that none of them appears in GitHub Desktop's list of changes.
- [ ] **"looks like a secret assigned in code or config"** (`src/auth.cli.ts` line 13). Looks like a false alarm: the line above it says "Not a secret: the CLI only reads the schema and never signs anything."
- [ ] **"it answered HTTP 403, not 401"** and **"no `resource_metadata="…"` in the WWW-Authenticate header"**. Looks like a false alarm: Cloudflare blocks Python's default browser signature before the request reaches the Worker, as in steps 07 and 08. The same call with curl gets `401` and `WWW-Authenticate: Bearer resource_metadata="https://learn-mcp-step-09.farhankhanawan.workers.dev/.well-known/oauth-protected-resource/mcp"`, and claude.ai and ChatGPT both signed in.

## 2. Claude's review: leads to check yourself

One line per Submission checklist item, in the README's order:

- [ ] **Fork synced with the bootcamp repo.** Evidence missing: the bootcamp repo has 2 newer commits. Use **Sync fork** on github.com.
- [ ] **All code in the step folder and pushed.** Not committed yet.
- [ ] **No secrets committed.** Evidence found: the secret files are git-ignored (part 1).
- [ ] **Deployed and the `/mcp` URL works.** Evidence found: it answers 401 with the resource metadata, and both apps used it on 23 December.
- [ ] **Tenant isolation: only the signed-in company's data, and every tool a widget calls re-checks the company.** Evidence found: "`const tenant = await resolveTenant(workerEnv.AUTH_DB, claims);`" on every request (`src/index.ts`, line 458). Tests: "takes no company or user ID in any tool a screen calls, and refuses one that is sent" (`test/widgets.test.ts`, line 69), "gives every company the same page, with no company, person or token in it" (`test/widgets.test.ts`, line 45), and "fills in what it can match, and names what it can't, another company's customer included" (`test/order-form.test.ts`, line 71). Live: AliCompany's order #1259 was "not found" for bilal company (`chatgpt-3.png`).
- [ ] **Works in claude.ai.** Evidence found: `claude.png` to `claude-5.png`, and the log rows in `NOTES.md` ("Connected clients").
- [ ] **Works in ChatGPT.** Evidence found: `chatgpt.png` to `chatgpt-3.png`, and the same table.
- [ ] **Screenshots show a React widget in both apps.** Evidence found: the orders table in `claude.png` and `chatgpt.png`, the chart in `claude-2.png` and `chatgpt-2.png`, the form in `claude-4.png`.
- [ ] **NOTES.md starts with the live URL.** Evidence found: line 3.
- [ ] **Reflection, three lines in your own words.** Evidence found, but drafted by Claude from what happened: read it and change anything that isn't how you would say it.
- [ ] **Tagged `step-09-done` and pushed.** Not yet.
- [ ] **Form updated.** Can't tell from the files.

Other leads:

- [ ] **Error states were tested only on the laptop.** `NOTES.md` says so: "Not tried live" (line 80). A refused call or a lost connection may look different inside Claude or ChatGPT.
- [ ] **Saving has no server-side confirmation.** `create_order` is marked `destructiveHint: false` (`src/index.ts`, line 410). The form asks for two clicks, but the model can also call the tool directly from the chat, as in step 08. Confirmations are step 16's topic: decide whether that is soon enough.
- [ ] **Dark mode in the two apps has no screenshot.** The "Yes" in `NOTES.md` is what you saw yourself.

## 3. Not checked by the code

- The typecheck and tests: run separately in the Code tab. `npm run typecheck` is clean; the 25 screen tests pass; the server tests passed 186 of 186 in three full runs in a row on the Neon test branch. The checker itself did not run them.
- Claude Desktop and the phone apps.
- The deployed secret's value.

## 4. Your decisions

- [ ] Whether the NOTES.md, TENANCY.md and reflection wording is yours.
- [ ] Whether to show a dark-mode screenshot as extra evidence.
