const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { gzipSync } = require("node:zlib");
const { connectDatabase, migrate } = require("./db");
const { accountRoutes, getSession, requireRole } = require("./lib/accounts");
const { bookingRoutes, expireBookings } = require("./lib/bookings");
const { stationRoutes } = require("./lib/stations");
const { recordRoutes } = require("./lib/records");
const {
  HttpError,
  conflict,
  digest,
  invalid,
  readJson,
  sendJson,
} = require("./lib/http");

function createRoutes(pool) {
  const accounts = accountRoutes(pool);
  const bookings = bookingRoutes(pool);
  const stations = stationRoutes(pool);
  const records = recordRoutes(pool);
  // null means public. "session" accepts either signed-in role.
  return [
    [/^\/api\/health$/, { GET: [null, records.health] }],
    [/^\/api\/state$/, { GET: [null, records.state] }],
    [/^\/api\/auth\/register$/, { POST: [null, accounts.register, 201] }],
    [/^\/api\/auth\/login$/, { POST: [null, accounts.login] }],
    [/^\/api\/auth\/logout$/, { POST: [null, accounts.logout] }],
    [/^\/api\/profile\/plan$/, { PATCH: ["user", accounts.setPlan] }],
    [
      /^\/api\/profile\/vehicles$/,
      { POST: ["user", accounts.createVehicle, 201] },
    ],
    [/^\/api\/stations$/, { POST: ["admin", stations.create, 201] }],
    [
      /^\/api\/stations\/(?<id>[^/]+)$/,
      {
        PATCH: ["admin", stations.update],
        DELETE: ["admin", stations.archive],
      },
    ],
    [
      /^\/api\/stations\/(?<id>[^/]+)\/availability$/,
      { GET: [null, bookings.availability] },
    ],
    [
      /^\/api\/stations\/(?<id>[^/]+)\/queue$/,
      {
        POST: ["user", records.joinQueue],
        DELETE: ["user", records.leaveQueue],
      },
    ],
    [
      /^\/api\/bookings$/,
      { GET: ["session", bookings.list], POST: ["user", bookings.create] },
    ],
    [/^\/api\/bookings\/verify$/, { POST: ["admin", bookings.verify] }],
    [
      /^\/api\/bookings\/(?<id>[^/]+)$/,
      {
        GET: ["session", bookings.detail],
        PATCH: ["session", bookings.change],
      },
    ],
    [/^\/api\/booking-policy$/, { PATCH: ["admin", bookings.updatePolicy] }],
    [
      /^\/api\/reports$/,
      {
        GET: ["session", records.reports],
        POST: ["user", records.createReport],
      },
    ],
    [
      /^\/api\/reports\/(?<id>[^/]+)$/,
      { PATCH: ["admin", records.resolveReport] },
    ],
    [/^\/api\/reviews$/, { POST: ["user", records.createReview] }],
    [
      /^\/api\/reviews\/(?<id>[^/]+)$/,
      { DELETE: ["admin", records.archiveReview] },
    ],
  ];
}

function checkOrigin(request) {
  const { origin, host, "sec-fetch-site": fetchSite } = request.headers;
  if ((origin && origin !== "http://" + host) || fetchSite === "cross-site") {
    throw new HttpError(403, "Use EV Hub from its own site.");
  }
}

async function handleApi(routes, pool, request, response, url) {
  for (const [pattern, methods] of routes) {
    const match = pattern.exec(url.pathname);
    if (!match) continue;
    const method =
      Object.hasOwn(methods, request.method) && methods[request.method];
    if (!method) {
      response.setHeader("Allow", Object.keys(methods).join(", "));
      throw new HttpError(405, "Method not allowed.");
    }
    if (request.method !== "GET") checkOrigin(request);
    const [access, handler, status] = method;
    const user =
      access || url.pathname === "/api/state"
        ? await getSession(pool, request)
        : null;
    if (access) requireRole(user, access === "session" ? null : access);
    let id;
    try {
      if (match.groups) id = decodeURIComponent(match.groups.id);
    } catch {
      throw invalid("Malformed resource ID.");
    }
    const body = ["POST", "PATCH"].includes(request.method)
      ? await readJson(request)
      : null;
    const result = await handler(user, body, request, response, { id, url });
    sendJson(response, status || response.statusCode, result);
    return;
  }
  throw new HttpError(404, "API route not found.");
}

const securityHeaders = {
  "Content-Security-Policy": [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; "),
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "Permissions-Policy": "camera=(self), microphone=(), geolocation=()",
};

function readAssets() {
  const sources = {
    "/index.html": "index.html",
    "/shared.js": "shared.js",
    "/app.js": "app.js",
    "/sw.js": "sw.js",
    "/modules/booking-features.js": "modules/booking-features.js",
    "/modules/safety-features.js": "modules/safety-features.js",
    "/modules/ai-smart-features.js": "modules/ai-smart-features.js",
    "/modules/analytics-features.js": "modules/analytics-features.js",
    "/assets/qrcode.js": require.resolve("qrcodejs/qrcode.min.js"),
    "/assets/jsqr.js": require.resolve("jsqr"),
  };
  const assets = new Map();
  for (const [url, file] of Object.entries(sources)) {
    const source = fs.readFileSync(path.resolve(__dirname, file));
    assets.set(url, {
      source,
      compressed: gzipSync(source),
      etag: digest(source),
    });
  }
  return assets;
}

function serveStatic(assets, request, response, url) {
  if (!["GET", "HEAD"].includes(request.method)) {
    response.writeHead(405, { Allow: "GET, HEAD" }).end("Method not allowed.");
    return;
  }
  const name = url.pathname === "/" ? "/index.html" : url.pathname;
  const asset = assets.get(name);
  if (!asset) {
    response
      .writeHead(404, { "Content-Type": "text/plain; charset=utf-8" })
      .end("Page not found.");
    return;
  }
  const compressed = (request.headers["accept-encoding"] || "")
    .split(",")
    .some((encoding) =>
      /^\s*gzip(?:\s*;\s*q=(?:1(?:\.0+)?|0\.[0-9]*[1-9][0-9]*))?\s*$/.test(
        encoding,
      ),
    );
  const tag = '"' + asset.etag + (compressed ? "-gzip" : "") + '"';
  response.setHeader("Vary", "Accept-Encoding");
  response.setHeader("ETag", tag);
  response.setHeader("Cache-Control", "public, max-age=0, must-revalidate");
  if (request.headers["if-none-match"] === tag) {
    response.writeHead(304).end();
    return;
  }
  const body = compressed ? asset.compressed : asset.source;
  if (compressed) response.setHeader("Content-Encoding", "gzip");
  response.setHeader(
    "Content-Type",
    name.endsWith(".html")
      ? "text/html; charset=utf-8"
      : "text/javascript; charset=utf-8",
  );
  response.setHeader("Content-Length", body.length);
  response.writeHead(200).end(request.method === "HEAD" ? undefined : body);
}

function sendError(response, error) {
  if (response.destroyed) return;
  if (response.headersSent) return response.destroy();
  if (error.code === "23505")
    error = conflict("That record or slot is already in use.");
  if (error instanceof HttpError)
    return sendJson(response, error.status, { error: error.message });
  const isUnavailable =
    /^(08|57P0)|^ECONN|^ETIMEDOUT/.test(error.code || "") ||
    /connection (?:terminated|timeout)|timeout exceeded when trying to connect/i.test(
      error.message,
    );
  console.error(
    "EV Hub request failed:",
    error.code || error.name,
    error instanceof TypeError ? error.stack : "",
  );
  sendJson(response, isUnavailable ? 503 : 500, {
    error: isUnavailable
      ? "PostgreSQL is temporarily unavailable. Try again shortly."
      : "EV Hub could not complete the request.",
  });
}

async function start() {
  const port = Number(process.env.PORT ?? 3000);
  if (!Number.isInteger(port) || port < 0 || port > 65535)
    throw new Error("PORT must be an integer from 0 to 65535.");
  const config = connectDatabase();
  const { pool, database } = config;
  try {
    const assets = readAssets();
    await migrate(config);
    await expireBookings(pool);

    const routes = createRoutes(pool);
    const server = http.createServer(
      { requestTimeout: 15000, headersTimeout: 10000 },
      async (request, response) => {
        for (const [name, value] of Object.entries(securityHeaders))
          response.setHeader(name, value);
        try {
          if (
            !/^(?:127\.0\.0\.1|localhost)(?::\d{1,5})?$/i.test(
              request.headers.host || "",
            )
          ) {
            throw new HttpError(
              400,
              "Use localhost or 127.0.0.1 to open EV Hub.",
            );
          }
          if (!request.url.startsWith("/") || request.url.startsWith("//"))
            throw invalid("Invalid request URL.");
          const url = new URL(request.url, "http://localhost");
          if (url.pathname.startsWith("/api/"))
            await handleApi(routes, pool, request, response, url);
          else serveStatic(assets, request, response, url);
        } catch (error) {
          request.resume();
          sendError(response, error);
        }
      },
    );

    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, "127.0.0.1", resolve);
    });
    const endpoint = "http://localhost:" + server.address().port;
    console.log(
      "EV Hub running at " + endpoint + " (PostgreSQL: " + database + ")",
    );
    let housekeeping = false;
    const timer = setInterval(async () => {
      if (housekeeping) return;
      housekeeping = true;
      try {
        await expireBookings(pool);
        await pool.query("DELETE FROM sessions WHERE expires_at <= NOW()");
      } catch (error) {
        console.error(
          "EV Hub maintenance will retry:",
          error.code || error.name,
        );
      } finally {
        housekeeping = false;
      }
    }, 30_000);

    function stop() {
      clearInterval(timer);
      server.close(() =>
        pool.end().catch(() => {
          process.exitCode = 1;
        }),
      );
    }
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  } catch (error) {
    await pool.end();
    throw error;
  }
}

start().catch((error) => {
  console.error("Could not start EV Hub:", error.code || error.message);
  process.exitCode = 1;
});
