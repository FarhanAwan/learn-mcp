// Splitting a policy document into passages: ONE RULE PER PASSAGE (book lesson 19.13).
//
// A passage is what the search returns and what an answer cites. If a passage
// held three rules, a match would bring all three, and the model could blend them
// ("10% without approval" from one rule, "for new customers" from another). One
// rule per passage makes the match, the citation and the answer all about the
// same thing.
//
// The format is plain Markdown, one rule per line:
//
//   # Discounts                     <- the title (the first "# " line)
//   1. A sales rep may give ...     <- a rule: line 3 of the document
//
// Blank lines and headings are not rules. Every other line is one, and its line
// number in the document is its citation, so a person can open the file and find
// it. A rule that wraps onto a second line would become two passages: keep each
// rule on one line.
//
// Shared by the add_policy_document tool and `npm run embed`, so both split the
// same way. It imports nothing, so the scripts can use it too.

export const MAX_DOCUMENT_CHARS = 20_000;
export const MAX_PASSAGES = 100;
export const MAX_PASSAGE_CHARS = 1_000;
export const DOCUMENT_ID = /^[a-z0-9][a-z0-9-]{0,40}\.md$/;

/** The document can't be stored as it is. The message says what to change. Nothing was saved. */
export class DocumentRejected extends Error {}

export type Passage = Readonly<{ line: number; content: string }>;
export type SplitDocument = Readonly<{ documentId: string; title: string; passages: Passage[] }>;

export function splitDocument(documentId: string, text: string): SplitDocument {
  if (!DOCUMENT_ID.test(documentId)) {
    throw new DocumentRejected("The document name must be lower-case letters, digits and dashes, ending in .md, for example returns.md.");
  }
  if (text.length > MAX_DOCUMENT_CHARS) {
    throw new DocumentRejected(`The document is too large: ${text.length} characters, and the limit is ${MAX_DOCUMENT_CHARS}. Split it into smaller documents, for example one per topic.`);
  }
  let title = "";
  const passages: Passage[] = [];
  for (const [i, raw] of text.replace(/\r\n?/g, "\n").split("\n").entries()) {
    const line = raw.trim();
    if (line === "") continue;
    if (line.startsWith("#")) {
      if (!title && line.startsWith("# ")) title = line.slice(2).trim();
      continue;
    }
    if (line.length > MAX_PASSAGE_CHARS) {
      throw new DocumentRejected(`Line ${i + 1} is ${line.length} characters long; the limit for one rule is ${MAX_PASSAGE_CHARS}. Split it into shorter rules, one per line.`);
    }
    passages.push({ line: i + 1, content: line });
  }
  if (!title) throw new DocumentRejected('The document needs a title on a line of its own that starts with "# ", for example "# Returns".');
  if (title.length > 120) throw new DocumentRejected("The title is longer than 120 characters. Shorten it.");
  if (passages.length === 0) throw new DocumentRejected("The document has no rules. Write each rule on its own line under the title.");
  if (passages.length > MAX_PASSAGES) {
    throw new DocumentRejected(`The document has ${passages.length} rules; the limit is ${MAX_PASSAGES}. Split it into smaller documents.`);
  }
  return { documentId, title, passages };
}

/** What is embedded for a rule: the title gives it context ("Returns: 3. Opened items ..."), the stored text stays the rule itself. */
export const textToEmbed = (title: string, passage: Passage) => `${title}: ${passage.content}`;
