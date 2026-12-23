// Runs once in Node before any test file: rebuild the test branch's two databases from the
// migrations, then let the connector role log in, as scripts/connector-login.ts does.
import { setConnectorPassword } from "../scripts/connector-login.ts";
import { resetTestDatabases, testConnectorPassword, testDatabaseUrl } from "./test-database.ts";

export default async function setup() {
  const url = testDatabaseUrl();
  if (!url) {
    console.warn("\n.env.test has no TEST_DATABASE_URL: the database tests will be skipped.\n");
    return;
  }
  await resetTestDatabases(url);
  await setConnectorPassword(url, testConnectorPassword(url));
}
