// The two skills this server offers (MCP extension io.modelcontextprotocol/skills).
//
//   monthly-sales-review   the same for every company: src/skills/monthly-sales-review/
//   company-playbook       built for the caller's company from its own settings
//
// The SDK's extension does the protocol work: skills/list, skills/get, the skill://
// files behind resources/read, the capability, and the cache fields. What is left
// for us is below: which skills this caller may see, and how they may be cached.
//
// A skill's address names no company, so there is nothing to guess: which playbook
// is meant comes from the token, as for every tool.

import type { McpServer } from "@modelcontextprotocol/server";
import { type Skill, skillEntry, SkillsExtension } from "@modelcontextprotocol/server/ext/skills";
import { companyPlaybook, renderPlaybook } from "./playbook";
import reviewSkill from "./skills/monthly-sales-review/SKILL.md?raw";
import reviewTemplate from "./skills/monthly-sales-review/references/summary-template.md?raw";
import type { TenantContext } from "./tenant";
import { logged, type Note } from "./tool-result";

type Files = Record<string, string>;

// Windows may check these files out with other line endings, which would change
// their fingerprints and ask every user to approve the same skill again.
const plain = (text: string) => text.replaceAll("\r\n", "\n");
const REVIEW: Files = { "SKILL.md": plain(reviewSkill), "references/summary-template.md": plain(reviewTemplate) };

export function registerSkills(server: McpServer, tenant: TenantContext, app: string) {
  const skills: Record<string, (note: Note) => Promise<Files>> = {
    "company-playbook": async (note) => ({ "SKILL.md": renderPlaybook(await companyPlaybook(tenant, note)) }),
    "monthly-sales-review": async () => REVIEW,
  };
  // The entry holds a SHA-256 fingerprint of every file. The extension has no version
  // number: when a setting changes, the text and so the fingerprint change, and that
  // is what makes an app load the skill again and ask for approval again.
  const entry = async (name: string, note: Note): Promise<Skill> => skillEntry(name, await (skills[name] as NonNullable<(typeof skills)[string]>)(note));

  // skill://<name>/<file>. Anything that isn't exactly one of ours is "not found".
  const find = (uri: string) => {
    const [, name = "", file = ""] = /^skill:\/\/([a-z0-9-]+)\/([A-Za-z0-9./_-]+)$/.exec(uri) ?? [];
    return Object.hasOwn(skills, name) ? { name, file } : undefined;
  };
  // One log line per request, with the skill's name but never an address the caller made up.
  const run = <R>(what: string, work: (note: Note) => Promise<R>): Promise<R> =>
    logged(what, tenant, app, work).catch(() => {
      throw new Error("The company's skills could not be read just now. Try again in a few seconds.");
    });

  new SkillsExtension({
    // The answer depends on who asks, so no shared cache may keep it. One rule covers
    // both skills, because they travel in the same list.
    cacheHint: { ttlMs: 0, cacheScope: "private" },
    strict: true,
    source: {
      list: () => run("skills/list", async (note) => ({ skills: await Promise.all(Object.keys(skills).map((name) => entry(name, note))) })),
      get: async (uri) => {
        const found = find(uri);
        if (found?.file !== "SKILL.md") return undefined;
        return run(`skills/get ${found.name}`, (note) => entry(found.name, note));
      },
      read: async (uri) => {
        const found = find(uri);
        if (!found) return undefined;
        return run(`skill file ${found.name}`, async (note) => {
          const files = await skills[found.name]?.(note);
          const text = files && Object.hasOwn(files, found.file) ? files[found.file] : undefined;
          return text === undefined ? undefined : { text, mimeType: "text/markdown" };
        });
      },
    },
  }).attach(server);
}
