import { describe, expect, it } from "vitest";
import { normalizeSql, planMigrations } from "../scripts/migration-plan";

const file = (name: string, checksum = `sum-${name}`) => ({ name, sql: "SELECT 1;", checksum });

describe("migration runner rules", () => {
  it("applies new files in number order", () => {
    const plan = planMigrations([file("0002_b.sql"), file("0001_a.sql"), file("0003_c.sql")], [{ name: "0001_a.sql", checksum: "sum-0001_a.sql" }]);
    expect(plan.problems).toEqual([]);
    expect(plan.toApply.map((f) => f.name)).toEqual(["0002_b.sql", "0003_c.sql"]);
  });

  it("does nothing when everything already ran", () => {
    const plan = planMigrations([file("0001_a.sql")], [{ name: "0001_a.sql", checksum: "sum-0001_a.sql" }]);
    expect(plan).toEqual({ toApply: [], problems: [] });
  });

  it("refuses when a file that already ran was edited", () => {
    const plan = planMigrations([file("0001_a.sql", "new-sum")], [{ name: "0001_a.sql", checksum: "old-sum" }]);
    expect(plan.toApply).toEqual([]);
    expect(plan.problems.join()).toContain("has changed since it ran");
  });

  it("refuses when a file that already ran is missing", () => {
    const plan = planMigrations([file("0002_b.sql")], [{ name: "0001_a.sql", checksum: "x" }]);
    expect(plan.problems.join()).toContain("its file is missing");
  });

  it("refuses a new file numbered below one that already ran, a duplicate number and a bad name", () => {
    const applied = [{ name: "0003_c.sql", checksum: "sum-0003_c.sql" }];
    expect(planMigrations([file("0002_late.sql"), file("0003_c.sql")], applied).problems.join()).toContain("numbered below 0003_c.sql");
    expect(planMigrations([file("0001_a.sql"), file("0001_b.sql")], []).problems.join()).toContain("share the number 0001");
    expect(planMigrations([file("1_Create Tables.sql")], []).problems.join()).toContain("not a migration name");
  });

  it("gives the same text for Windows and Unix line endings", () => {
    expect(normalizeSql("SELECT 1;\r\nSELECT 2;\r\n")).toBe("SELECT 1;\nSELECT 2;\n");
  });
});
