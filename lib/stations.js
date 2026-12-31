const EVHub = require("../shared");
const { transaction } = require("../db");
const {
  invalid,
  conflict,
  missing,
  text,
  oneOf,
  number,
  stationId,
} = require("./http");

function stationView(row) {
  const data = row.payload || {};
  const total = Number.isInteger(data.tot)
    ? Math.max(0, Math.min(100, data.tot))
    : 0;
  const working = Number.isInteger(data.free)
    ? Math.max(0, Math.min(total, data.free))
    : 0;
  const status = data.st === "Active" ? "Active" : "Maintenance";
  const conn = EVHub.connectors.includes(data.c) ? data.c : "";
  const kw = Number(data.kw);
  const price = Number(data.p);
  return {
    id: Number(row.id),
    n: row.name,
    loc: typeof data.loc === "string" ? data.loc : "",
    d: typeof data.d === "number" && data.d >= 0 ? data.d : null,
    r: typeof data.r === "number" && data.r >= 0 && data.r <= 5 ? data.r : null,
    t: conn === "Type 2" ? "AC" : conn ? "DC" : "",
    kw: Number.isFinite(kw) && kw > 0 ? kw : 0,
    p: Number.isFinite(price) && price >= 0 ? price : 0,
    c: conn,
    h: typeof data.h === "string" ? data.h : "",
    free: 0,
    tot: total,
    working,
    st: status,
    x: typeof data.x === "number" ? data.x : null,
    y: typeof data.y === "number" ? data.y : null,
    safetyScore:
      Number.isInteger(data.safetyScore) &&
      data.safetyScore >= 1 &&
      data.safetyScore <= 5
        ? data.safetyScore
        : null,
    hasLighting:
      typeof data.hasLighting === "boolean" ? data.hasLighting : null,
    hasCCTV: typeof data.hasCCTV === "boolean" ? data.hasCCTV : null,
  };
}

function bookable(station, time) {
  return (
    station.st === "Active" &&
    station.working > 0 &&
    station.c &&
    station.kw > 0 &&
    EVHub.isOpen(station.h, time)
  );
}

async function readStation(client, id, lock = false) {
  const query =
    "SELECT id, name, payload FROM stations WHERE id = $1 AND archived_at IS NULL";
  const {
    rows: [row],
  } = await client.query(query + (lock ? " FOR UPDATE" : ""), [id]);
  if (!row) throw missing("Station not found.");
  return row;
}

async function listStations(client) {
  const { date, time } = EVHub.stationClock();
  const hour = time.slice(0, 2) + ":00";
  const { rows } = await client.query(
    `SELECT s.id, s.name, s.payload, COALESCE(b.reserved, 0)::int AS reserved
     FROM stations s LEFT JOIN (
       SELECT station_id, COUNT(*) AS reserved
       FROM bookings
       WHERE slot_date = $1 AND slot_time = $2 AND status IN ('Upcoming', 'Checked in', 'Completed')
       GROUP BY station_id
     ) b ON b.station_id = s.id
     WHERE s.archived_at IS NULL ORDER BY s.id`,
    [date, hour],
  );
  return rows.map((row) => {
    const station = stationView(row);
    if (bookable(station, hour))
      station.free = Math.max(0, station.working - row.reserved);
    return station;
  });
}

function stationRoutes(pool) {
  return {
    async create(_user, body) {
      const name = text(body.name, "Station name", 120);
      const location = text(body.location, "Location", 160);
      const total = number(body.chargers, "Charger count", 1, 100, true);
      const connector = oneOf(body.connector, EVHub.connectors, "connector");
      const kw = number(body.kw, "Charger power", 1, 1000);
      const price = number(body.price, "Price per kWh", 0, 1000);
      const hours = text(body.hours, "Operating hours", 30);
      if (
        !Array.from(
          { length: 24 },
          (_, i) => String(i).padStart(2, "0") + ":00",
        ).some((time) => EVHub.isOpen(hours, time))
      ) {
        throw invalid("Enter hours as 24/7 or a range such as 7am–10pm.");
      }
      return transaction(pool, async (client) => {
        await client.query("SELECT pg_advisory_xact_lock(552740, 2)");
        const {
          rows: [existing],
        } = await client.query(
          `SELECT id FROM stations WHERE archived_at IS NULL
           AND lower(name) = lower($1) AND lower(payload->>'loc') = lower($2)`,
          [name, location],
        );
        if (existing)
          throw conflict(
            "A station with that name and location already exists.",
          );
        const {
          rows: [next],
        } = await client.query(
          "SELECT GREATEST(COALESCE(MAX(id), 0) + 1, 1) AS id FROM stations",
        );
        const id = stationId(next.id);
        const payload = {
          id,
          n: name,
          loc: location,
          tot: total,
          free: total,
          c: connector,
          kw,
          p: price,
          h: hours,
          st: "Active",
        };
        const {
          rows: [row],
        } = await client.query(
          "INSERT INTO stations (id, name, payload) VALUES ($1, $2, $3) RETURNING id, name, payload",
          [id, name, payload],
        );
        return stationView(row);
      });
    },

    async update(_user, body, _request, _response, { id: value }) {
      const id = stationId(value);
      return transaction(pool, async (client) => {
        const row = await readStation(client, id, true);
        const station = stationView(row);
        const status =
          body.status === undefined
            ? station.st
            : oneOf(body.status, ["Active", "Maintenance"], "station status");
        const total =
          body.chargers === undefined
            ? station.tot
            : number(body.chargers, "Charger count", 1, 100, true);
        const working =
          body.working === undefined
            ? station.working
            : number(body.working, "Operational charger count", 0, total, true);
        if (
          working > total ||
          (!body.status &&
            body.chargers === undefined &&
            body.working === undefined)
        ) {
          throw invalid("Provide a valid station status or charger count.");
        }
        await checkCapacity(
          client,
          station,
          status === "Maintenance" ? 0 : working,
        );
        const payload = {
          ...row.payload,
          tot: total,
          free: working,
          st: status,
        };
        await client.query(
          "UPDATE stations SET payload = $2, updated_at = NOW() WHERE id = $1",
          [id, payload],
        );
        return stationView({ ...row, payload });
      });
    },

    async archive(_user, _body, _request, _response, { id: value }) {
      const id = stationId(value);
      return transaction(pool, async (client) => {
        const row = await readStation(client, id, true);
        await checkCapacity(client, stationView(row), 0);
        await client.query(
          "UPDATE stations SET archived_at = NOW(), updated_at = NOW() WHERE id = $1",
          [id],
        );
        await client.query(
          "UPDATE station_queue SET left_at = NOW() WHERE station_id = $1 AND left_at IS NULL",
          [id],
        );
        return { archived: true };
      });
    },
  };
}

async function checkCapacity(client, station, newWorking) {
  if (newWorking >= station.working && newWorking > 0) return;
  const { date, time } = EVHub.stationClock();
  const { rowCount } = await client.query(
    `SELECT 1 FROM bookings
     WHERE station_id = $1 AND (slot_date, slot_time) >= ($2::date, $3::time)
       AND status IN ('Upcoming', 'Checked in', 'Completed')
     GROUP BY slot_date, slot_time
     HAVING COUNT(*) > $4 OR MAX(charger_number) > $4 LIMIT 1`,
    [station.id, date, time.slice(0, 2) + ":00", newWorking],
  );
  if (rowCount)
    throw conflict(
      "This change would leave a reserved slot without a charger. Cancel or move the booking first.",
    );
}

module.exports = {
  stationView,
  readStation,
  listStations,
  bookable,
  stationRoutes,
};
