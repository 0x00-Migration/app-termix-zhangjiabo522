import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const workDir = path.join(rootDir, ".work", "upstream");
const outDir = path.join(rootDir, "dist");

// 1. Prepare patched upstream copy
execFileSync(process.execPath, [path.join(__dirname, "prepare-upstream.mjs")], {
  cwd: rootDir,
  stdio: "inherit",
});

// 2. Build frontend with Vite into root dist/
fs.rmSync(outDir, { recursive: true, force: true });

const viteBin = path.join(rootDir, "node_modules", ".bin", "vite");
execFileSync(viteBin, ["build", "--outDir", outDir, "--emptyOutDir"], {
  cwd: workDir,
  stdio: "inherit",
  env: {
    ...process.env,
    NODE_ENV: "production",
    VITE_BASE_PATH: "./",
  },
});

console.log("[build] Frontend built to dist/");
