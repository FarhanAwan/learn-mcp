// Build each widget into ONE self-contained HTML file in widgets/dist/, which the
// Worker imports as text and serves as a ui:// resource (src/widgets.ts).
//
// Self-contained, because the host shows the page in a locked frame that may load
// nothing from outside: a <script src> to a CDN would leave an empty box in the chat.
//
//   npm run build:widgets
import react from "@vitejs/plugin-react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { build } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

const root = join(import.meta.dirname, "../widgets");
export const WIDGET_FILES = ["orders-table", "sales-chart", "order-form"] as const;
const MAX_KB = 900;

await Promise.all(
  WIDGET_FILES.map((name) =>
    build({
      root,
      configFile: false,
      logLevel: "warn",
      plugins: [react(), viteSingleFile()],
      // cssTarget: browsers that know light-dark(). For older ones the build rewrites it
      // to follow the computer's setting, and the screen then ignores the chat's theme.
      build: { outDir: "dist", emptyOutDir: false, target: "es2022", cssTarget: ["chrome123", "edge123", "firefox120", "safari17.5"], rolldownOptions: { input: `${root}/${name}.html` } },
    }),
  ),
);

for (const name of WIDGET_FILES) {
  const html = readFileSync(`${root}/dist/${name}.html`, "utf8");
  const kb = Math.round(Buffer.byteLength(html) / 1024);
  if (/<script[^>]+\bsrc=|<link[^>]+\bhref=/i.test(html)) throw new Error(`${name}.html still loads a file from outside itself.`);
  if (!html.includes("light-dark(")) throw new Error(`${name}.html lost its light-dark() colours, so it would not follow the chat's theme.`);
  if (kb > MAX_KB) throw new Error(`${name}.html is ${kb} KB, over the ${MAX_KB} KB we allow. What got into the bundle?`);
  console.log(`widgets/dist/${name}.html  ${kb} KB, self-contained`);
}
