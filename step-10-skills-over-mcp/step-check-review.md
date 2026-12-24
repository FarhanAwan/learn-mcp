# Check of step-10-skills-over-mcp before commit

Checked on 24 December 2026 with the work-checker skill. Pass and fail come from the code's report, [`step-check.md`](step-check.md) (no AI in it, saved unedited). The leads in part 2 are Claude's reading: check each quote yourself before you act on it.

**Where it ran:** the Code tab, with `--live` but without `--run`. On this Windows laptop the checker's own self-test passed 35 of 38, as in steps 07 to 09, and it says not to trust it until that is fixed. In step 09 `--run` couldn't start `npm` on Windows, so I ran the typecheck and the tests separately (see part 3).

## 1. What the code found

13 exceptions, in the code's own words, then the likely cause:

- [ ] **"no YouTube, Loom, Google Drive or Vimeo link: this step ends a milestone and needs its defence"**. True: I will record the videos after I finish the course. The link goes in `NOTES.md`, line 9.
- [ ] **"no package-lock.json committed: pin versions"**. Likely because nothing in step 10 is committed yet: the file is in the folder and not ignored. Check it is in the GitHub Desktop list.
- [ ] **"looks like a secret assigned in code or config"** (`.dev.vars` line 1, `.dev.vars.production` line 1) and **"looks like a Postgres connection string with a password"** (`.env`, `.env.dev`, `.env.step-10`, `.env.test`, six lines). These are real secrets, and they are where they belong: all are git-ignored and were never committed. Check that none of them appears in GitHub Desktop's list of changes.
- [ ] **"looks like a secret assigned in code or config"** (`src/auth.cli.ts` line 13). Looks like a false alarm: the line above it says "Not a secret: the CLI only reads the schema and never signs anything."
- [ ] **"it answered HTTP 403, not 401"** and **"no `resource_metadata="…"` in the WWW-Authenticate header"**. Looks like a false alarm: Cloudflare blocks Python's default browser signature before the request reaches the Worker, as in steps 07 to 09. The same call with curl gets `401` and `WWW-Authenticate: Bearer resource_metadata="https://learn-mcp-step-10.farhankhanawan.workers.dev/.well-known/oauth-protected-resource/mcp"`, and claude.ai and ChatGPT both signed in.

## 2. Claude's review: leads to check yourself

One line per Submission checklist item, in the README's order:

- [ ] **Fork synced with the bootcamp repo.** Evidence found: the bootcamp's newest commit (`ad0c03c`) is in the fork's history. Look once more right before you commit.
- [ ] **All code in the step folder and pushed.** Not committed yet.
- [ ] **No secrets committed.** Evidence found: the secret files are git-ignored (part 1).
- [ ] **Deployed and the `/mcp` URL works.** Evidence found: it answers 401 with the resource metadata, and both apps used it on 23 and 24 December.
- [ ] **Tenant isolation.** Evidence found, all in `test/tenancy/skills.test.ts`: `skills/list` and `skills/get`: "gives each company a playbook with its own fingerprint, in skills/list and skills/get alike" (line 66). `resources/read`: "resources/read gives each company its own playbook, and nothing of the others" (line 80). Shared skill: "the shared skill is the same for every company and names none" (line 108). Caching: "`cacheHint: { ttlMs: 0, cacheScope: "private" }`" (`src/skills.ts`, line 52). Live: each person asked for the other company's playbook and got only their own company's (`chatgpt-other-company.png`, `claude-other-company.png`).
- [ ] **Works in claude.ai, or the support status is recorded.** Evidence found: `claude.png` shows the review against the company's targets, and `NOTES.md` ("Which apps support skills") records that no skill was loaded.
- [ ] **Works in ChatGPT, with the same exception.** Evidence found: `chatgpt.png` and the same section.
- [ ] **Project defence.** Evidence missing: the link in `NOTES.md`, line 9.
- [ ] **Screenshots show the skill and a playbook in use, or a note on client support.** Evidence found for the playbook (`claude.png`, `chatgpt.png`). For the skill there is the note, with `claude-skills.png` and `chatgpt-skills.png` as proof.
- [ ] **NOTES.md starts with the live URL.** Evidence found: line 3.
- [ ] **Reflection, three lines in your own words.** Evidence found, but drafted by Claude from what happened: read it and change anything that isn't how you would say it.
- [ ] **Tagged `step-10-done` and pushed.** Not yet.
- [ ] **Form updated.** Can't tell from the files.

Other leads:

- [ ] **No chat app has loaded these skills yet.** The proof for `skills/list` and `skills/get` is the tests and the Inspector. How an app shows the approval question is untested.
- [ ] **The missing skill requests are a search result, not a guess.** The server logs each one (`src/skills.ts`, "`run("skills/list"`"). A search of the live logs on 24 December found none, while the same search found the playbook tool calls.
- [ ] **The first ChatGPT sign-in didn't finish.** `NOTES.md` says "I don't know the cause for certain". The Allow page sends its answer again on a second click (`src/pages.ts`, "`addEventListener("click", () => answer(true))`"). It may have nothing to do with it.
- [ ] **Saving the playbook has no server-side confirmation.** The tool asks the model to "get their yes first" (`src/playbook-tools.ts`, line 56), and both apps did. Confirmations are step 16's topic.

## 3. Not checked by the code

- The typecheck and tests: run separately in the Code tab. `npm run typecheck` is clean and the 25 screen tests pass (24 December). The server tests passed 211 of 211 in three full runs in a row on the Neon test branch (23 December), and the source hasn't changed since. The checker itself did not run them.
- Claude Desktop and the phone apps.
- The deployed secret's value.

## 4. Your decisions

- [ ] Whether the NOTES.md, TENANCY.md and reflection wording is yours.
- [ ] Which change you made yourself to talk about in the defence video.
