import asar from "@electron/asar";

const ASAR = "release/win-unpacked/resources/app.asar";
const all = asar.listPackage(ASAR).map((p) => p.split("\\").join("/"));
const nm = all.filter((p) => p.includes("/node_modules/"));
const tops = [
  ...new Set(
    nm
      .map((p) => {
        const m = p.match(/node_modules\/((?:@[^/]+\/)?[^/]+)/);
        return m ? m[1] : null;
      })
      .filter(Boolean),
  ),
].sort();

console.log("node_modules packages in asar:", tops.length);
console.log("has image-size:", tops.includes("image-size"));
console.log("has queue:", tops.includes("queue"));
console.log("--- all ---");
console.log(tops.join("\n"));
