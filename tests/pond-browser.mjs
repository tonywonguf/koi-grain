// Shared helpers for the pond browser tests: a static server for web/ (or any
// folder) and a headless Chromium.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { createRequire } from "node:module";

const types = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".json": "application/json",
  ".webp": "image/webp",
  ".png": "image/png",
  ".txt": "text/plain",
};

/** Serve `root` on a free port. Returns { url, close }. */
export async function serve(root, mounts = {}) {
  const server = createServer(async (request, response) => {
    let path = decodeURIComponent(new URL(request.url, "http://x").pathname);
    let base = root;
    for (const [prefix, folder] of Object.entries(mounts)) {
      if (path.startsWith(prefix)) {
        base = folder;
        path = path.slice(prefix.length - 1);
      }
    }
    const file = normalize(join(base, path === "/" ? "/index.html" : path));
    if (!file.startsWith(normalize(base))) {
      response.writeHead(403).end();
      return;
    }
    try {
      const body = await readFile(file);
      response.writeHead(200, {
        "content-type": types[extname(file)] ?? "application/octet-stream",
      });
      response.end(body);
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

/** Launch headless Chromium. PLAYWRIGHT names the playwright-core folder. */
export async function launch(extraArgs = []) {
  const require = createRequire(import.meta.url);
  const { chromium } = require(process.env.PLAYWRIGHT ?? "playwright-core");
  return chromium.launch({
    headless: true,
    executablePath: process.env.CHROMIUM || undefined,
    args: [
      "--enable-unsafe-swiftshader",
      "--ignore-gpu-blocklist",
      ...extraArgs,
    ],
  });
}
