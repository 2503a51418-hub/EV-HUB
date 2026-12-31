const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { Pool } = require("pg");

require("dotenv").config({ path: path.join(__dirname, "..", ".env") });

function connectDatabase(value = process.env.DATABASE_URL) {
  if (!value) throw new Error("Set DATABASE_URL in the EV Hub .env file.");

  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error("DATABASE_URL must be a PostgreSQL URL.");
  }
  const database = url.pathname.slice(1);
  const params = [...url.searchParams];
  if (
    !["postgres:", "postgresql:"].includes(url.protocol) ||
    !url.hostname ||
    url.hash ||
    !/^evhub(?:_[a-z0-9]+)*$/.test(database) ||
    params.length > 1 ||
    params.some(([key, mode]) => key !== "sslmode" || mode !== "verify-full")
  ) {
    throw new Error(
      "Use a PostgreSQL URL for evhub or an evhub_* database. Only sslmode=verify-full is supported as a URL parameter.",
    );
  }
  if (
    !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) &&
    !url.searchParams.has("sslmode")
  ) {
    throw new Error(
      "Use sslmode=verify-full for a PostgreSQL host outside localhost.",
    );
  }

  const pool = new Pool({
    host: url.hostname.replace(/^\[|\]$/g, ""),
    port: Number(url.port || 5432),
    user: url.username
      ? decodeURIComponent(url.username)
      : os.userInfo().username,
    password: url.password ? decodeURIComponent(url.password) : null,
    database,
    ssl: url.searchParams.has("sslmode") ? { rejectUnauthorized: true } : false,
    options: "-c search_path=public,pg_catalog -c timezone=UTC",
    application_name: "evhub",
    connectionTimeoutMillis: 3000,
    statement_timeout: 10000,
    idleTimeoutMillis: 10000,
  });
  pool.on("error", (error) =>
    console.error(
      "EV Hub PostgreSQL connection error",
      error.code || error.name,
    ),
  );
  return { pool, database };
}

async function transaction(pool, run, begin = "BEGIN") {
  const client = await pool.connect();
  let connectionError;
  try {
    await client.query(begin);
    const value = await run(client);
    await client.query("COMMIT");
    return value;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch (rollbackError) {
      connectionError = rollbackError;
    }
    throw error;
  } finally {
    client.release(connectionError);
  }
}

async function migrate({ pool, database }) {
  await transaction(pool, async (client) => {
    const {
      rows: [identity],
    } = await client.query("SELECT current_database() AS name");
    if (identity.name !== database)
      throw new Error("PostgreSQL returned an unexpected database.");
    await client.query("SELECT pg_advisory_xact_lock(552740, 1)");
    await client.query(
      fs.readFileSync(path.join(__dirname, "schema.sql"), "utf8"),
    );
    const { rowCount } = await client.query(
      "INSERT INTO evhub_migrations (id) VALUES ('legacy_slot_dates_and_links') ON CONFLICT DO NOTHING",
    );
    if (rowCount)
      await client.query(
        fs.readFileSync(path.join(__dirname, "legacy.sql"), "utf8"),
      );
  });
}

module.exports = { connectDatabase, migrate, transaction };
