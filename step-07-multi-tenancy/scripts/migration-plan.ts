// The rules of the migration runner, with no database and no files, so they
// can be tested on their own (test/migration-plan.test.ts).
//
//   - Migrations are files named NNNN_some_name.sql, applied in number order.
//   - Each one runs once. The database remembers its name and a checksum of its text.
//   - A file that already ran must never change: if its checksum differs, stop.
//     (Change the design with a NEW numbered file instead.)
//   - A file that already ran must not disappear, and a new file may not be
//     numbered below one that already ran: both mean the databases would drift.

export type MigrationFile = { name: string; sql: string; checksum: string };
export type AppliedMigration = { name: string; checksum: string };
export type MigrationPlan = { toApply: MigrationFile[]; problems: string[] };

export const MIGRATION_NAME = /^(\d{4})_[a-z0-9_]+\.sql$/;

/** Line endings are made the same first, so a Windows checkout gives the same checksum. */
export function normalizeSql(text: string): string {
  return text.replace(/\r\n/g, "\n");
}

export function planMigrations(files: MigrationFile[], applied: AppliedMigration[]): MigrationPlan {
  const problems: string[] = [];
  for (const file of files) {
    if (!MIGRATION_NAME.test(file.name)) problems.push(`${file.name}: not a migration name (use NNNN_lower_case_words.sql).`);
  }
  const sorted = [...files].sort((a, b) => a.name.localeCompare(b.name));
  const numbers = sorted.map((f) => f.name.slice(0, 4));
  for (let i = 1; i < numbers.length; i++) {
    if (numbers[i] === numbers[i - 1]) problems.push(`Two migrations share the number ${numbers[i]}.`);
  }

  const byName = new Map(sorted.map((f) => [f.name, f]));
  for (const done of applied) {
    const file = byName.get(done.name);
    if (!file) problems.push(`${done.name} has already run on this database but its file is missing.`);
    else if (file.checksum !== done.checksum) {
      problems.push(`${done.name} has changed since it ran. Never edit a migration that ran: undo your edit and add a new numbered migration.`);
    }
  }

  const appliedNames = new Set(applied.map((a) => a.name));
  const lastApplied = [...appliedNames].sort().at(-1);
  const toApply = sorted.filter((f) => !appliedNames.has(f.name));
  for (const file of toApply) {
    if (lastApplied && file.name < lastApplied) {
      problems.push(`${file.name} is numbered below ${lastApplied}, which already ran. Give it the next free number.`);
    }
  }
  return { toApply: problems.length ? [] : toApply, problems };
}
