# Check of step-08-semantic-search-pgvector before commit

Checked on 22 December 2026 with the work-checker skill. Pass and fail come from the code's report, [`step-check.md`](step-check.md) (no AI in it, saved unedited). The leads in part 2 are Claude's reading: check each quote yourself before you act on it.

**Where it ran:** the Code tab, with `--live` but without `--run`. On this Windows laptop the checker's own self-test passed 35 of 38, the same three as in step 07: `--run` can't start `npm` (Windows needs `npm.cmd`), and the seal on a saved report may not verify because Windows writes other line endings. The typecheck and the tests were run separately (see part 3). The files, secrets, rules and live checks don't depend on either problem.

## 1. What the code found

13 exceptions, in the code's own words, then the likely cause:

- [ ] **"no YouTube, Loom, Google Drive or Vimeo link: this step ends a milestone and needs its defence"**. A real gap: the video isn't recorded yet. `NOTES.md` says "to be recorded" (line 9).
- [ ] **"no package-lock.json committed: pin versions"**. Likely because nothing in step 08 is committed yet: the file is in the folder and not ignored. Check it is in the GitHub Desktop list.
- [ ] **"looks like a secret assigned in code or config"** (`.dev.vars` line 1, `.dev.vars.production` line 2) and **"looks like a Postgres connection string with a password"** (`.env`, `.env.dev`, `.env.step-08`, `.env.test`, six lines). These are real secrets, and they are where they belong: all are git-ignored and were never committed. Check that none of them appears in GitHub Desktop's list of changes.
- [ ] **"looks like a secret assigned in code or config"** (`src/auth.cli.ts` line 13). Looks like a false alarm: the line above it says "Not a secret: the CLI only reads the schema and never signs anything."
- [ ] **"it answered HTTP 403, not 401"** and **"no `resource_metadata=…` in the WWW-Authenticate header"**. Looks like a false alarm: Cloudflare blocks Python's default browser signature before the request reaches the Worker, as in step 07. The same call with curl gets `401` and `WWW-Authenticate: Bearer resource_metadata="https://learn-mcp-step-08.farhankhanawan.workers.dev/.well-known/oauth-protected-resource/mcp"`, and claude.ai and ChatGPT both signed in.

## 2. Claude's review: leads to check yourself

One line per Submission checklist item, in the README's order:

- [ ] **Fork synced with the bootcamp repo.** Evidence missing: the bootcamp repo has newer commits. Use **Sync fork** on github.com.
- [ ] **All code in the step folder and pushed.** Not committed yet.
- [ ] **No secrets committed.** Evidence found: the secret files are git-ignored (part 1).
- [ ] **Deployed and the `/mcp` URL works.** Evidence found: it answers 401 with the resource metadata, and both apps used it on 22 December.
- [ ] **The question set runs in CI, and NOTES.md records the numbers and the threshold.** Evidence found: "**I chose 0.5**, the middle of the range that gets both right." (`NOTES.md`, line 46), under a table with 9 of 10 and 2 of 2. `test/retrieval.test.ts` fails below `evals/baseline.json`. There is no hosted CI: `NOTES.md` says "CI" means `npm test`.
- [ ] **Tenant isolation: forced row-level security on passages, and a test that one company's search never returns another's.** Evidence found: `CREATE POLICY company_rows_only ON sales.policy_passages FOR ALL TO PUBLIC` with `USING` and `WITH CHECK` on the company (`db/migrations/0011_search_by_meaning.sql`, lines 70 to 72), and `expect(JSON.stringify(answer)).not.toContain(other.mark);` (`test/tenancy/search.test.ts`, line 73), run in both directions.
- [ ] **Works in claude.ai.** Evidence found: `claude.png`, `claude-2.png`, and the log rows in `NOTES.md` ("Connected clients").
- [ ] **Works in ChatGPT.** Evidence found: `chatgpt.png`, `chatgpt-2.png`, and the same table.
- [ ] **Project defence recorded and linked.** Evidence missing: see part 1.
- [ ] **Screenshots show a cited policy answer and an abstention in both apps.** Evidence found: `claude.png` ("The most they can get is 5% (discounts.md, line 6)", "Your company's sales policies don't cover annual leave") and `chatgpt.png` ("(discounts.md, line 6)", "annual leave entitlement is not covered").
- [ ] **NOTES.md starts with the live URL.** Evidence found: line 3.
- [ ] **Reflection, three lines in your own words.** Evidence found, but drafted by Claude from what happened: read it and change anything that isn't how you would say it.
- [ ] **Tagged `step-08-done` and pushed.** Not yet.
- [ ] **Form updated.** Can't tell from the files.

Other leads:

- [ ] **Where the company comes from.** `const tenant = await resolveTenant(workerEnv.AUTH_DB, claims);` (`src/index.ts`, line 431), and the search filters on it again: `WHERE p.org_id = $1 AND p.embedding_model = $3` (`src/policies.ts`, line 37).
- [ ] **One real question still gets the wrong rules.** The sunflower oil question returns two general discount rules, not "cooking oil and ghee are never discounted". `NOTES.md` says so. Be ready to explain it in the defence.
- [ ] **Replacing a document has no confirmation.** `add_policy_document` is marked `destructiveHint: true` (`src/policy-tools.ts`, line 145) and replaces the old version at once, with no way back. Confirmations are step 16's topic: decide whether that is soon enough.

## 3. Not checked by the code

- The typecheck and tests: run separately in the Code tab. `npm run typecheck` is clean; `npm test` passed 170 of 170 in three full runs in a row on the Neon test branch. The checker itself did not run them.
- The deployed secret's value.

## 4. Your decisions

- [ ] Whether the NOTES.md, TENANCY.md and reflection wording is yours.
- [ ] What to show in the defence video, and which decision to defend.
