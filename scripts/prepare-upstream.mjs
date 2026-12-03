import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const upstreamDir = path.join(rootDir, "upstream");
const workDir = path.join(rootDir, ".work", "upstream");
const patchesDir = path.join(rootDir, "patches");

const EXCLUDED_TOP_LEVEL = new Set([
  ".git",
  ".github",
  ".husky",
  "node_modules",
  "dist",
  "electron",
  "Casks",
  "docker",
]);

function copyFiltered(src, dst, isRoot = false) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (isRoot && EXCLUDED_TOP_LEVEL.has(entry.name)) continue;
    const srcPath = path.join(src, entry.name);
    const dstPath = path.join(dst, entry.name);
    if (entry.isDirectory()) {
      copyFiltered(srcPath, dstPath, false);
    } else if (entry.isSymbolicLink()) {
      const target = fs.readlinkSync(srcPath);
      fs.symlinkSync(target, dstPath);
    } else {
      fs.copyFileSync(srcPath, dstPath);
    }
  }
}

function main() {
  if (!fs.existsSync(path.join(upstreamDir, "package.json"))) {
    throw new Error(
      `Upstream submodule is missing at ${upstreamDir}. Run: git submodule update --init --recursive`,
    );
  }

  fs.rmSync(workDir, { recursive: true, force: true });
  copyFiltered(upstreamDir, workDir, true);

  // Link project root node_modules so Vite and Bun resolve dependencies from root
  const rootNodeModules = path.join(rootDir, "node_modules");
  const workNodeModules = path.join(workDir, "node_modules");
  if (fs.existsSync(rootNodeModules) && !fs.existsSync(workNodeModules)) {
    fs.symlinkSync(rootNodeModules, workNodeModules, "dir");
  }

  // Apply patches in sorted order
  if (fs.existsSync(patchesDir)) {
    const patchFiles = fs
      .readdirSync(patchesDir)
      .filter((f) => f.endsWith(".patch"))
      .sort();

    for (const patchFile of patchFiles) {
      const patchPath = path.join(patchesDir, patchFile);
      console.log(`[prepare-upstream] applying ${patchFile}`);
      execFileSync(
        "git",
        ["apply", "--unsafe-paths", `--directory=${path.relative(rootDir, workDir)}`, patchPath],
        { cwd: rootDir, stdio: "inherit" },
      );
    }
  }

  // Ensure vite.config.ts marks acde:* imports as external
  const viteConfigPath = path.join(workDir, "vite.config.ts");
  if (fs.existsSync(viteConfigPath)) {
    let viteCfg = fs.readFileSync(viteConfigPath, "utf8");
    if (!viteCfg.includes("acde:")) {
      viteCfg = viteCfg.replace(
        "rollupOptions: {",
        'rollupOptions: {\n      external: [/^acde:/],',
      );
      fs.writeFileSync(viteConfigPath, viteCfg, "utf8");
    }
  }

  console.log("[prepare-upstream] ready at .work/upstream");
}

main();
