import http from "node:http";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createQueue, storePath } from "./queue.mjs";
import { readFile, stat } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { downloadDir, runDownload } from "./runner.mjs";
import { createBraveSession } from "./brave-session.mjs";
import { createCatalogService } from "./catalog.mjs";

const publicDir = fileURLToPath(new URL("../public/", import.meta.url));

export function createDeskServer({
  port,
  run = runDownload,
  folder = downloadDir,
  stateFile,
  site = "https://animepahe.pw/",
  braveSession = createBraveSession(),
}) {
  const origins = new Set(
    ["localhost", "127.0.0.1"].map((h) => "http://" + h + ":" + port),
  );
  const queue = createQueue({
    run: (item, options) =>
      run(item, { ...options, braveSession, dashboardOrigins: origins }),
    folder,
    stateFile,
  });
  const catalog = createCatalogService({
    braveSession,
    site,
    dashboardOrigins: origins,
  });

  const mime = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".woff2": "font/woff2",
    ".woff": "font/woff",
    ".jpg": "image/jpeg",
    ".png": "image/png",
    ".webp": "image/webp",
    ".svg": "image/svg+xml",
  };

  const server = http.createServer(async (req, res) => {
    const json = (code, data) => {
      res.writeHead(code, {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
      });
      res.end(JSON.stringify(data));
    };
    try {
      const origin = "http://" + req.headers.host;
      if (!origins.has(origin))
        return json(403, { error: "Open the app using its local address." });
      const url = new URL(req.url, origin);
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader(
        "Content-Security-Policy",
        "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' https: http: data: blob:; font-src 'self' data:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'",
      );

      if (req.method === "GET" && url.pathname === "/api/state") {
        return json(200, queue.snapshot());
      }

      if (req.method === "GET" && url.pathname.startsWith("/api/catalog/")) {
        const dashboardTab = url.searchParams.get("tab") || undefined;
        const force = url.searchParams.get("force") === "1";
        try {
          if (url.pathname === "/api/catalog/home") {
            const page = Number(url.searchParams.get("page") || 1);
            return json(200, await catalog.getHome(page, { dashboardTab, force }));
          }
          if (url.pathname === "/api/catalog/search") {
            const q = url.searchParams.get("q") || "";
            return json(200, await catalog.search(q, { dashboardTab }));
          }
          if (url.pathname === "/api/catalog/anime") {
            const session = url.searchParams.get("session") || "";
            return json(200, await catalog.getSeries(session, { dashboardTab, force }));
          }
          return json(404, { error: "Catalog endpoint not found." });
        } catch (err) {
          return json(503, {
            error: err.message || "Could not reach AnimePahe.",
            code: err.code || "CATALOG_ERROR",
          });
        }
      }

      if (req.method === "POST") {
        const importRoute = /^\/api\/import\/([a-f0-9-]+)$/.exec(url.pathname);
        if (importRoute) {
          if (
            req.headers.origin !== origin ||
            req.headers["content-type"] !== "application/octet-stream"
          )
            return json(403, {
              error: "Choose a file from the local Episode Desk tab.",
            });
          try {
            await queue.importVideo(importRoute[1], req);
            return json(200, queue.snapshot());
          } catch (err) {
            return json(400, { error: err.message });
          }
        }
        if (
          req.headers.origin !== origin ||
          req.headers["content-type"] !== "application/json"
        )
          return json(403, { error: "Use the local Episode Desk tab." });
        let body = "";
        for await (const piece of req) {
          if (body.length + piece.length > 131072)
            return json(413, { error: "Request is too large." });
          body += piece;
        }
        const data = JSON.parse(body);
        try {
          if (url.pathname === "/api/jobs") {
            const added = queue.add(data);
            return json(202, { added, ...queue.snapshot() });
          }
          if (url.pathname === "/api/queue" || url.pathname === "/api/cancel") {
            queue.action(
              url.pathname === "/api/cancel"
                ? { op: "cancel", id: data.id }
                : data,
            );
            return json(200, queue.snapshot());
          }
          if (url.pathname === "/api/preferences") {
            queue.preferences(data);
            return json(200, queue.snapshot());
          }
        } catch (err) {
          return json(400, { error: err.message });
        }
      }

      if (req.method === "GET" && url.pathname.startsWith("/files/")) {
        const item = queue
          .snapshot()
          .history.find((entry) => "/files/" + entry.id === url.pathname);
        if (!item)
          return json(404, { error: "File not available in this session." });
        const info = await stat(item.file.path);
        res.writeHead(200, {
          "Content-Type": "application/octet-stream",
          "Content-Length": info.size,
          "Content-Disposition":
            "attachment; filename*=UTF-8''" +
            encodeURIComponent(item.file.filename).replace(/'/g, "%27"),
        });
        const stream = createReadStream(item.file.path);
        stream.on("error", () => res.destroy());
        res.on("close", () => stream.destroy());
        return stream.pipe(res);
      }

      const name = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
      const type = mime[path.extname(name)];
      if (req.method === "GET" && type && /^[a-zA-Z0-9_.-]+$/.test(name)) {
        const data = await readFile(path.join(publicDir, name));
        res.writeHead(200, { "Content-Type": type });
        return res.end(data);
      }
      return json(404, { error: "Page not found." });
    } catch (err) {
      return json(err.code === "ENOENT" ? 404 : 400, {
        error:
          err.code === "ENOENT"
            ? "File not found."
            : "The request could not be completed.",
      });
    }
  });

  return {
    server,
    stop: async () => {
      const closed = new Promise((resolve) => server.close(resolve));
      await queue.stop();
      await catalog.close();
      await braveSession.disconnect();
      await closed;
    },
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  const port = Number(process.env.PORT || 4317);
  const { server, stop } = createDeskServer({ port, stateFile: storePath });
  server.on("error", (err) => {
    console.error(
      err.code === "EADDRINUSE"
        ? "Port " +
            port +
            " is already in use. Open the existing app or choose another PORT."
        : err.message,
    );
    process.exitCode = 1;
  });
  server.listen(port, "127.0.0.1", () =>
    console.log("Episode Desk is ready. Open http://127.0.0.1:" + port),
  );
  for (const event of ["SIGTERM", "SIGINT"]) process.once(event, stop);
}
