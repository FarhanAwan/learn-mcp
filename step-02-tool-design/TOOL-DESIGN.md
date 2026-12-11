# Bad tool vs good tools

`src/bad-notes-tool.ts` is one deliberately bad tool, `notes`. It is not registered on the server. The live server has four tools instead: `list_notes`, `get_note`, `create_note` and `delete_note` (`src/index.ts`).

| | Bad: `notes` | Good: four tools |
| --- | --- | --- |
| Name | One vague noun. A client that searches tool names for the user's words ("save", "delete") may never pick it. | A verb and an object in the user's words: `create_note`, `delete_note`. |
| Description | None, so the model guesses. | Says what the tool does, when to use it, and what to call first (for example "call list_notes first if you don't have the ID"). |
| Input schema | `op` is free text and `data` is anything. "save", "remove" or a number all reach the handler. | Required fields, length limits, an ID pattern, a tag pattern, a `limit` of 1 to 50 with a default. A bad call is refused before the handler runs, with a message saying what is allowed. |
| Granularity | One tool for four jobs, so a read and a delete look the same to the host. | One tool per job, each with its own schema and annotations. |
| Annotations | None. The host can't ask the user before a delete. | `readOnlyHint` on the two read tools, `destructiveHint` on `delete_note`, `idempotentHint` where calling twice is safe. |
| Output | "ok", raw JSON or the word "null". | Structured content that matches an output schema, plus a short text summary. |
| Errors | "ok" even when nothing was deleted, and a thrown `ERR_OP`. | An error result that says what happened and what to do next ("No note has the ID … Call list_notes …"). |
| Untrusted text | Note text returned as if it were the server speaking. | Note text labelled as user-written data, not instructions. |
| Size | No listing, so the model can't find a note without its key. | `list_notes` returns pages of short summaries with a cursor; only `get_note` returns full text. |

Why the good version gets called correctly more often: the model never reads the code. It chooses a tool, and fills in its arguments, only from the name, the description and the schema. The good tools put the user's words in the name, tell the model when to use each tool and what to call first, and make wrong arguments impossible or clearly refused. The bad tool leaves all of that to a guess.
