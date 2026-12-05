import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");

await build({
  entryPoints: [path.join(root, "src/server/index.ts")],
  bundle: true,
  platform: "node",
  target: "node20",
  format: "esm",
  outfile: path.join(root, "dist/server.js"),
  banner: {
    js: [
      "#!/usr/bin/env node",
      "import { createRequire as __abxCreateRequire } from 'node:module';",
      "const require = __abxCreateRequire(import.meta.url);",
    ].join("\n"),
  },
  minifySyntax: true,
  logLevel: "info",
});

fs.chmodSync(path.join(root, "dist/server.js"), 0o755);
