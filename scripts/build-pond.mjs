// Build the koi pond module for a page: one minified ES module and the loader.
//
// Usage: node scripts/build-pond.mjs [--assets]
//   --assets also copies the koi sheets (web/koi) to dist/pond/koi.
// Needs esbuild: set ESBUILD to the binary, or have `esbuild` on the PATH.
// The script fails if the gzip size of koi-pond.js is 30 KB or more.
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const out = `${root}dist/pond`;
const esbuild = process.env.ESBUILD ?? "esbuild";
const LIMIT = 30 * 1024;
mkdirSync(out, { recursive: true });

const common = [
  "--format=esm",
  "--minify",
  "--target=es2020",
  "--legal-comments=none",
];
execFileSync(
  esbuild,
  [
    `${root}web/koi-pond.js`,
    "--bundle",
    `--outfile=${out}/koi-pond.js`,
    ...common,
  ],
  {
    stdio: "inherit",
  },
);
execFileSync(
  esbuild,
  [`${root}web/pond-loader.js`, `--outfile=${out}/pond-loader.js`, ...common],
  {
    stdio: "inherit",
  },
);
if (process.argv.includes("--assets"))
  cpSync(`${root}web/koi`, `${out}/koi`, { recursive: true });

const report = {};
for (const name of ["koi-pond.js", "pond-loader.js"]) {
  const bytes = readFileSync(`${out}/${name}`);
  report[name] = {
    bytes: statSync(`${out}/${name}`).size,
    gzip: gzipSync(bytes, { level: 9 }).length,
  };
}
console.log(JSON.stringify(report));
if (report["koi-pond.js"].gzip >= LIMIT) {
  console.error(
    `koi-pond.js is ${report["koi-pond.js"].gzip} bytes gzip, the limit is ${LIMIT}`,
  );
  process.exit(1);
}
