const readline = require("node:readline/promises");
const { Writable } = require("node:stream");
const { connectDatabase, migrate, transaction } = require("../db");
const { hashPassword, newPassword } = require("../lib/accounts");
const { emailAddress, oneOf, text, conflict } = require("../lib/http");

async function readPassword() {
  const output = new Writable({
    write(_chunk, _encoding, callback) {
      callback();
    },
  });
  const terminal = readline.createInterface({
    input: process.stdin,
    output,
    terminal: process.stdin.isTTY,
  });
  try {
    if (process.stdin.isTTY)
      process.stderr.write("New password (12–128 characters, hidden): ");
    return await terminal.question("");
  } finally {
    terminal.close();
    if (process.stdin.isTTY) process.stderr.write("\n");
  }
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length < 2 || args.length > 3)
    throw new Error("Usage: npm run account -- <email> <admin|user> [name]");
  const email = emailAddress(args[0]);
  const role = oneOf(args[1], ["admin", "user"], "account type");
  const name = text(args[2] || email.split("@")[0], "Name", 100);
  const hash = await hashPassword(newPassword(await readPassword()));
  const config = connectDatabase();
  try {
    await migrate(config);
    await transaction(config.pool, async (client) => {
      const { rowCount } = await client.query(
        `INSERT INTO users (email, name, role, password_hash) VALUES ($1, $2, $3, $4)
         ON CONFLICT (email) DO UPDATE SET password_hash = EXCLUDED.password_hash, updated_at = NOW()
         WHERE users.role = EXCLUDED.role`,
        [email, name, role, hash],
      );
      if (!rowCount)
        throw conflict("This email belongs to a different account type.");
      await client.query("DELETE FROM sessions WHERE email = $1", [email]);
    });
    console.log(
      "Account password saved in " +
        config.database +
        ". Sign in with the new password.",
    );
  } finally {
    await config.pool.end();
  }
}

main().catch((error) => {
  console.error(
    "EV Hub account setup failed:",
    error.status || !error.code ? error.message : error.code,
  );
  process.exitCode = 1;
});
