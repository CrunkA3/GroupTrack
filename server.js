import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL(".", import.meta.url));
const publicRoot = resolve(root, "public");
const mapLibreRoot = resolve(root, "node_modules/maplibre-gl/dist");
const port = Number(process.env.PORT) || 3000;
const mimeTypes = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

function resolveStaticPath(pathname) {
  if (pathname.startsWith("/vendor/")) {
    return resolve(mapLibreRoot, pathname.slice("/vendor/".length));
  }
  return resolve(publicRoot, `.${pathname === "/" ? "/index.html" : pathname}`);
}

createServer(async (request, response) => {
  if (request.method !== "GET" && request.method !== "HEAD") {
    response.writeHead(405, { Allow: "GET, HEAD" }).end();
    return;
  }

  let pathname;
  try {
    pathname = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
  } catch {
    response.writeHead(400).end();
    return;
  }

  const filePath = resolveStaticPath(pathname);
  const allowedRoot = pathname.startsWith("/vendor/") ? mapLibreRoot : publicRoot;
  if (filePath !== allowedRoot && !filePath.startsWith(`${allowedRoot}${sep}`)) {
    response.writeHead(404).end();
    return;
  }

  try {
    const body = await readFile(filePath);
    response.writeHead(200, {
      "Cache-Control": "no-cache",
      "Content-Length": body.length,
      "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://*.openfreemap.org https://*.openstreetmap.org; font-src 'self' data:; connect-src 'self' https://*.openfreemap.org https://*.openstreetmap.org; worker-src 'self' blob:",
      "Content-Type": mimeTypes[extname(filePath)] ?? "application/octet-stream",
      "X-Content-Type-Options": "nosniff",
    });
    response.end(request.method === "HEAD" ? undefined : body);
  } catch {
    response.writeHead(404).end("Not found");
  }
}).listen(port, () => {
  console.log(`GroupTrack läuft unter http://localhost:${port}`);
});
