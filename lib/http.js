const { createHash } = require("node:crypto");

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const invalid = (message) => new HttpError(400, message);
const conflict = (message) => new HttpError(409, message);
const missing = (message) => new HttpError(404, message);

async function readJson(request) {
  if (
    request.headers["content-type"]?.split(";")[0].trim().toLowerCase() !==
    "application/json"
  ) {
    request.resume();
    throw new HttpError(415, "Send an application/json request.");
  }
  const maxBytes = 16 * 1024;
  if (Number(request.headers["content-length"]) > maxBytes) {
    request.resume();
    throw new HttpError(413, "Request body is too large.");
  }
  const chunks = [];
  let bytes = 0;
  // Stop buffering at the limit. Drain the stream so the client can receive the 413.
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > maxBytes) {
      request.resume();
      throw new HttpError(413, "Request body is too large.");
    }
    chunks.push(chunk);
  }
  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw invalid("Request body must be valid JSON.");
  }
  if (!body || typeof body !== "object" || Array.isArray(body))
    throw invalid("Send a JSON object.");
  return body;
}

function sendJson(response, status, body) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  response.end(JSON.stringify(body));
}

function text(value, label, max, min = 1) {
  if (typeof value !== "string") throw invalid(label + " is required.");
  const clean = value.trim();
  if (
    clean.length < min ||
    clean.length > max ||
    /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(clean)
  ) {
    throw invalid(
      label + " must contain " + min + " to " + max + " characters.",
    );
  }
  return clean;
}

function oneOf(value, options, label) {
  if (!options.includes(value)) throw invalid("Choose a valid " + label + ".");
  return value;
}

function number(value, label, min, max, whole = false) {
  if (
    !Number.isFinite(value) ||
    value < min ||
    value > max ||
    (whole && !Number.isInteger(value))
  ) {
    throw invalid(
      label +
        " must be " +
        (whole ? "a whole number" : "a number") +
        " from " +
        min +
        " to " +
        max +
        ".",
    );
  }
  return value;
}

function stationId(value) {
  if (typeof value === "string" && /^\d+$/.test(value)) value = Number(value);
  return number(value, "Station ID", 1, Number.MAX_SAFE_INTEGER, true);
}

function digest(value) {
  return createHash("sha256").update(value).digest("hex");
}

function requestKey(value) {
  if (
    typeof value !== "string" ||
    !/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(
      value,
    )
  ) {
    throw invalid(
      "A valid request ID is required. Reload the page and try again.",
    );
  }
  return value.toLowerCase();
}

function emailAddress(value) {
  const email = text(value, "Email", 254).toLowerCase();
  if (!/^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/.test(email))
    throw invalid("Enter a valid email address.");
  return email;
}

module.exports = {
  HttpError,
  invalid,
  conflict,
  missing,
  readJson,
  sendJson,
  text,
  oneOf,
  number,
  stationId,
  digest,
  requestKey,
  emailAddress,
};
