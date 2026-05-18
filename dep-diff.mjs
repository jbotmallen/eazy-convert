import asar from "@electron/asar";
import { readFileSync, existsSync } from "node:fs";

// --- 1. Production dependency closure (what electron-builder must pack) ---
// BFS from root `dependencies`, following each installed package's
// `dependencies` + `optionalDependencies`. Hoisted linker => resolve at
// top-level node_modules.
const readPkg = (name) => {
  const p = `node_modules/${name}/package.json`;
  return existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : null;
};

const root = JSON.parse(readFileSync("package.json", "utf8"));
const needed = new Set();
const queue = Object.keys(root.dependencies || {});
while (queue.length) {
  const name = queue.shift();
  if (needed.has(name)) continue;
  const pkg = readPkg(name);
  if (!pkg) continue; // not installed (e.g. wrong-platform optional dep)
  needed.add(name);
  for (const dep of [
    ...Object.keys(pkg.dependencies || {}),
    ...Object.keys(pkg.optionalDependencies || {}),
  ]) {
    if (!needed.has(dep)) queue.push(dep);
  }
}

// --- 2. What is actually in the packaged asar ---
const ASAR = "release/win-unpacked/resources/app.asar";
const inAsar = new Set();
for (const p of asar.listPackage(ASAR)) {
  const m = p.split("\\").join("/").match(/node_modules\/((?:@[^/]+\/)?[^/]+)/);
  if (m) inAsar.add(m[1]);
}

// --- 3. Diff ---
const missing = [...needed].filter((p) => !inAsar.has(p)).sort();
console.log("prod closure (installed):", needed.size);
console.log("asar packages:", inAsar.size);
console.log("MISSING FROM ASAR:", missing.length);
console.log(missing.join("\n"));
