// Runs once in Node before any test file: rebuild the test branch from the migrations.
import { resetTestDatabase, testDatabaseUrl } from "./test-database.ts";

export default async function setup() {
  const url = testDatabaseUrl();
  if (!url) {
    console.warn("\n.env.test has no TEST_DATABASE_URL: the database tests will be skipped.\n");
    return;
  }
  await resetTestDatabase(url);
}
