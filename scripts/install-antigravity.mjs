import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const targetDir = path.join(os.homedir(), ".gemini", "config", "plugins", "agent-blackbox");

const requiredArtifacts = ["dist/server.js", "dist/app.html", "plugin.json", "mcp_config.json"];
for (const rel of requiredArtifacts) {
  if (!fs.existsSync(path.join(repoRoot, rel))) {
    console.error(`Missing built artifact: ${rel}. Run 'npm run build' first.`);
    process.exit(1);
  }
}

function copyRecursive(src, dest) {
  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    fs.mkdirSync(dest, { recursive: true });
    for (const entry of fs.readdirSync(src)) {
      copyRecursive(path.join(src, entry), path.join(dest, entry));
    }
  } else {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
    fs.chmodSync(dest, stat.mode);
  }
}

fs.rmSync(targetDir, { recursive: true, force: true });
fs.mkdirSync(targetDir, { recursive: true });

const bundleItems = [
  "plugin.json",
  "mcp_config.json",
  "README.md",
  "LICENSE",
  "assets",
  "bin",
  "dist",
  "skills",
];

for (const item of bundleItems) {
  const src = path.join(repoRoot, item);
  if (fs.existsSync(src)) {
    copyRecursive(src, path.join(targetDir, item));
  }
}

fs.chmodSync(path.join(targetDir, "bin", "agent-blackbox"), 0o755);
fs.chmodSync(path.join(targetDir, "dist", "server.js"), 0o755);

console.log(`✓ Installed Agent Blackbox Antigravity plugin to: ${targetDir}`);
