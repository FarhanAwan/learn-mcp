# Step 00: Readiness check

## Tool versions

| Tool | Version |
| --- | --- |
| Node.js | v24.24.0 (meets 24.22.1 or later) |
| npm | 11.21.3 |
| git | 2.51.1 |
| Wrangler (`npx wrangler --version`) | 4.172.1 |

## The seven checks

| Check | Passed? | What I read |
| --- | --- | --- |
| 1. Git and GitHub | Yes, if this commit and the `step-00-done` tag show on my fork | Nothing (used GitHub Desktop before) |
| 2. The terminal | Yes | Nothing |
| 3. Reading TypeScript | Yes | Revised Zod rules (`.int()`, `.positive()`) and how `res.ok` handles 4xx / 5xx answers |
| 4. HTTP, JSON and APIs | Yes | Revised status codes: 4xx means the request is wrong, 5xx means the server failed |
| 5. SQL basics | Yes | Revised the order of `WHERE` and `GROUP BY` |
| 6. Keeping secrets safe | Yes | Revised where local secrets live: `.dev.vars`, ignored by git |
| 7. Working with Claude in a Claude project | Yes | Worked in the Code tab of Claude Desktop with a "never commit or push" rule; `build-mcp-server` (in the repo's `.claude/skills/`) recommends a remote streamable-HTTP server for Claude and ChatGPT; no commits by Claude in my fork |

## Reflection

- What I learned: a Zod schema refuses bad input before any request is sent (`.int()` rejects 2.5, it does not round it), and in SQL `WHERE` removes rows before `GROUP BY` adds them up.
- What was hard and how I got past it: my laptop already had an old Node 10, so the tools kept picking the wrong version. I installed Node 24 beside it and put it first on the PATH in each terminal.
- What I will learn next on my own: reading TypeScript faster, starting with Zod schemas and `async` / `await` (book sections 14.4 and 14.8), before step 01.
