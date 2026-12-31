const {
  randomBytes,
  randomUUID,
  timingSafeEqual,
  scrypt,
} = require("node:crypto");
const { promisify } = require("node:util");
const { transaction } = require("../db");
const { connectors } = require("../shared");
const {
  HttpError,
  conflict,
  invalid,
  text,
  oneOf,
  number,
  digest,
  emailAddress,
} = require("./http");

const deriveKey = promisify(scrypt);
const scryptOptions = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
const blockedHashes = new Set([
  "240be518fabd2724ddb6f04eeb1da5967448d7e831c08c8fa822809f74c720a9",
  "e606e38b0d8c19b24cf0ee3808183162ea7cd63ff7912dbb22b5e803286b4446",
]);
const sessionSeconds = 12 * 60 * 60;
const cookieName = "evhub_session";

function newPassword(value) {
  if (typeof value !== "string" || value.length < 12 || value.length > 128) {
    throw invalid("Use a password with 12 to 128 characters.");
  }
  if (blockedHashes.has(digest(value)))
    throw invalid("Choose a different password.");
  return value;
}

async function hashPassword(password) {
  const salt = randomBytes(16);
  const key = await deriveKey(password, salt, 64, scryptOptions);
  return "scrypt$" + salt.toString("hex") + "$" + key.toString("hex");
}

async function checkPassword(password, stored) {
  const hash = /^scrypt\$([a-f0-9]{32})\$([a-f0-9]{128})$/.exec(stored || "");
  if (hash) {
    const key = await deriveKey(
      password,
      Buffer.from(hash[1], "hex"),
      64,
      scryptOptions,
    );
    return timingSafeEqual(key, Buffer.from(hash[2], "hex"));
  }

  // Legacy SHA-256 passwords are upgraded at sign-in. Equalize work for missing accounts.
  await deriveKey(password, Buffer.alloc(16), 64, scryptOptions);
  return (
    /^[a-f0-9]{64}$/.test(stored || "") &&
    timingSafeEqual(
      Buffer.from(digest(password), "hex"),
      Buffer.from(stored, "hex"),
    )
  );
}

function sessionHash(request) {
  const cookies = (request.headers.cookie || "").split(/;\s*/);
  const cookie = cookies.find((value) => value.startsWith(cookieName + "="));
  const token = cookie?.slice(cookieName.length + 1);
  return /^[\da-f]{64}$/.test(token || "") ? digest(token) : null;
}

async function getSession(client, request) {
  const token = sessionHash(request);
  if (!token) return null;
  const {
    rows: [user],
  } = await client.query(
    `SELECT u.email, u.name, u.role, u.plan FROM sessions s JOIN users u USING (email)
     WHERE s.token_hash = $1 AND s.expires_at > NOW()`,
    [token],
  );
  return user || null;
}

function requireRole(user, role) {
  if (!user) throw new HttpError(401, "Sign in to continue.");
  if (role && user.role !== role)
    throw new HttpError(
      403,
      "This action is available to " +
        (role === "admin" ? "administrators." : "drivers."),
    );
  return user;
}

function accountRoutes(pool) {
  let requestWindow = 0;
  let attempts = 0;
  let active = 0;

  async function limitAuth(run) {
    const now = Date.now();
    if (now >= requestWindow) {
      requestWindow = now + 60_000;
      attempts = 0;
    }
    if (active >= 4 || attempts >= 20)
      throw new HttpError(429, "Too many attempts. Try again in a minute.");
    attempts++;
    active++;
    try {
      return await run();
    } finally {
      active--;
    }
  }

  return {
    async register(_user, body) {
      const email = emailAddress(body.email);
      const name = text(body.name, "Name", 100);
      const password = newPassword(body.password);
      return limitAuth(async () => {
        const hash = await hashPassword(password);
        const { rowCount } = await pool.query(
          "INSERT INTO users (email, name, role, password_hash) VALUES ($1, $2, 'user', $3) ON CONFLICT DO NOTHING",
          [email, name, hash],
        );
        if (!rowCount) throw conflict("An account already uses that email.");
        return { email, name };
      });
    },

    async login(_user, body, request, response) {
      const email = emailAddress(body.email);
      const role = oneOf(body.role, ["user", "admin"], "account type");
      const password = body.password;
      if (typeof password !== "string" || !password || password.length > 128)
        throw invalid("Enter your password.");
      return limitAuth(async () => {
        const {
          rows: [account],
        } = await pool.query(
          "SELECT email, name, role, plan, password_hash FROM users WHERE email = $1",
          [email],
        );
        const matches = await checkPassword(password, account?.password_hash);
        const badLogin = () =>
          new HttpError(
            401,
            "The email or password is incorrect for this account type.",
          );
        if (!matches || account.role !== role) throw badLogin();
        if (blockedHashes.has(digest(password))) {
          throw new HttpError(
            403,
            "This legacy account needs a new password. Ask your EV Hub administrator to reset it.",
          );
        }
        const legacy = !account.password_hash.startsWith("scrypt$");
        const newHash = legacy ? await hashPassword(password) : null;
        const token = randomBytes(32).toString("hex");
        await transaction(pool, async (client) => {
          const {
            rows: [current],
          } = await client.query(
            "SELECT password_hash FROM users WHERE email = $1 FOR UPDATE",
            [email],
          );
          if (current?.password_hash !== account.password_hash)
            throw badLogin();
          if (legacy)
            await client.query(
              "UPDATE users SET password_hash = $1, updated_at = NOW() WHERE email = $2",
              [newHash, email],
            );
          const previous = sessionHash(request);
          if (previous)
            await client.query("DELETE FROM sessions WHERE token_hash = $1", [
              previous,
            ]);
          await client.query(
            "INSERT INTO sessions (token_hash, email, expires_at) VALUES ($1, $2, NOW() + $3 * INTERVAL '1 second')",
            [digest(token), email, sessionSeconds],
          );
        });
        response.setHeader(
          "Set-Cookie",
          cookieName +
            "=" +
            token +
            "; Path=/; HttpOnly; SameSite=Strict; Max-Age=" +
            sessionSeconds,
        );
        return { email, name: account.name, role, plan: account.plan };
      });
    },

    async logout(_user, _body, request, response) {
      const token = sessionHash(request);
      if (token)
        await pool.query("DELETE FROM sessions WHERE token_hash = $1", [token]);
      response.setHeader(
        "Set-Cookie",
        cookieName + "=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0",
      );
      return { signedOut: true };
    },

    async setPlan(user, body) {
      const plan = oneOf(body.plan, ["basic", "silver", "gold"], "plan");
      const {
        rows: [account],
      } = await pool.query(
        "UPDATE users SET plan = $1, updated_at = NOW() WHERE email = $2 RETURNING email, name, role, plan",
        [plan, user.email],
      );
      return account;
    },

    async createVehicle(user, body) {
      const name = text(body.name, "Vehicle name", 100);
      const kwh =
        Math.round(number(body.kwh, "Battery size", 1, 250) * 10) / 10;
      const connector = oneOf(body.connector, connectors, "connector");
      const {
        rows: [vehicle],
      } = await pool.query(
        `INSERT INTO driver_vehicles (id, email, name, battery_kwh, connector)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (email, name, battery_kwh, connector) DO UPDATE SET name = EXCLUDED.name
         RETURNING id, name AS n, battery_kwh::float AS kwh, connector AS c`,
        [randomUUID(), user.email, name, kwh, connector],
      );
      return vehicle;
    },
  };
}

module.exports = {
  accountRoutes,
  getSession,
  requireRole,
  hashPassword,
  newPassword,
};
