import { readFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { resolve } from "node:path";

const port = Number(process.env.NS_API_PORT || 4317);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid NS_API_PORT");
const target = `http://127.0.0.1:${port}`;
const headers = {
  "Content-Security-Policy": "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store",
};
const root = resolve("dist");
const vite = "vite";
let installed = false;
try { import.meta.resolve(vite); installed = true; } catch { /* root-only offline checkout */ }
if (installed) {
  const server = await (await import(vite)).createServer({
    root, configFile: false, envFile: false, publicDir: false, appType: "mpa",
    server: { host: "localhost", port: 5173, strictPort: true, cors: false, hmr: false, headers,
      fs: { allow: [root] }, proxy: { "/api/": { target } } },
  });
  await server.listen();
  server.printUrls();
} else {
  // Serve the same compiled app without a package download on offline machines.
  // No filesystem paths or upstream hosts are ever selected by the caller.
  const files = new Map(["index.html", "style.css", "main.js", "api.js", "view.js", "panels.js", "html.js"].map(name =>
    [`/${name}`, { content: readFileSync(resolve(root, name)), type: name.endsWith(".js") ? "javascript" : name.split(".").pop() }]));
  createServer((req, res) => {
    const path = req.url || "/";
    if (req.headers.host !== "localhost:5173" || (req.headers.origin && req.headers.origin !== "http://localhost:5173")) {
      return res.writeHead(403).end();
    }
    if (path.startsWith("/api/")) {
      const upstream = request(target, { path, method: req.method, headers: { ...req.headers, host: `127.0.0.1:${port}` } }, reply => {
        res.writeHead(reply.statusCode ?? 502, reply.headers);
        reply.on("error", () => res.destroy()).pipe(res);
      });
      upstream.on("error", () => res.headersSent ? res.destroy() : res.writeHead(502).end());
      res.on("close", () => upstream.destroy());
      return req.pipe(upstream);
    }
    const file = files.get(path === "/" ? "/index.html" : path);
    if (!file || req.method !== "GET") return res.writeHead(404).end();
    res.writeHead(200, { ...headers, "Content-Type": `text/${file.type}; charset=utf-8` }).end(file.content);
  }).listen(5173, "localhost", () => process.stdout.write("Dashboard: http://localhost:5173 (offline server; Vite not installed)\n"));
}
