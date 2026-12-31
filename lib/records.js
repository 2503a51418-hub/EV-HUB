const { randomBytes } = require("node:crypto");
const { transaction } = require("../db");
const { listStations, readStation, stationView } = require("./stations");
const { listBookings, getPolicy } = require("./bookings");
const {
  conflict,
  missing,
  text,
  oneOf,
  number,
  stationId,
  requestKey,
} = require("./http");

function reportView(row) {
  return {
    id: row.id,
    type: row.report_type,
    stationName: row.station_name,
    description: row.description,
    urgency: row.urgency,
    userId: row.user_name,
    status: row.status,
    resolution: row.resolution,
    createdAt: row.created_at,
  };
}

async function listReports(client, user) {
  const own = user.role === "user";
  const { rows } = await client.query(
    `SELECT id, report_type, station_name, description, urgency, user_name, status, resolution, created_at
     FROM problem_reports ${own ? "WHERE reporter_email = $1" : ""} ORDER BY created_at DESC, id`,
    own ? [user.email] : [],
  );
  return rows.map(reportView);
}

function reviewView(row, user) {
  const { s, u, r, t } = row.payload;
  const rating = Number(r);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) return null;
  return {
    id: user?.role === "admin" ? row.sort_order : undefined,
    s: row.station_id ? Number(row.station_id) : Number(s),
    u: typeof u === "string" ? u : "",
    r: rating,
    t: typeof t === "string" ? t : "",
  };
}

async function listReviews(client, user) {
  const { rows } = await client.query(
    `SELECT sort_order, station_id, payload FROM reviews WHERE archived_at IS NULL
     ORDER BY created_at DESC NULLS LAST, sort_order`,
  );
  return rows.map((row) => reviewView(row, user)).filter(Boolean);
}

async function listQueue(client, user) {
  const { rows } = await client.query(
    `SELECT station_id::text, position::int, name AS station
     FROM (
       SELECT q.email, q.station_id, s.name,
         row_number() OVER (PARTITION BY q.station_id ORDER BY
           CASE WHEN u.plan = 'basic' THEN 1 ELSE 0 END, q.joined_at, q.email) AS position
       FROM station_queue q JOIN stations s ON s.id = q.station_id JOIN users u ON u.email = q.email
       WHERE q.left_at IS NULL AND s.archived_at IS NULL AND q.station_id IN
         (SELECT station_id FROM station_queue WHERE email = $1 AND left_at IS NULL)
     ) ranked WHERE email = $1 ORDER BY station_id`,
    [user.email],
  );
  return rows.map((row) => ({
    stationId: Number(row.station_id),
    stationName: row.station,
    position: row.position,
  }));
}

const reportTypes = [
  "Charger not working",
  "Payment issue",
  "App bug",
  "Booking error",
  "Station closed early",
  "Other",
];

function recordRoutes(pool) {
  return {
    async health() {
      await pool.query("SELECT 1");
      return { database: "connected" };
    },

    async state(user) {
      return transaction(
        pool,
        async (client) => {
          const state = {
            session: user,
            stations: await listStations(client),
            reviews: await listReviews(client, user),
          };
          if (!user) return state;
          state.bookings = await listBookings(client, user);
          state.reports = await listReports(client, user);
          if (user.role === "admin") {
            const users = await client.query(
              "SELECT name, email, role, plan FROM users ORDER BY email",
            );
            const alerts = await client.query(
              'SELECT booking_id AS "bookingId", reason, created_at AS timestamp FROM fraud_alerts ORDER BY created_at DESC, booking_id',
            );
            state.users = users.rows;
            state.fraudAlerts = alerts.rows;
            state.policy = await getPolicy(client);
          } else {
            const vehicles = await client.query(
              "SELECT id, name AS n, battery_kwh::float AS kwh, connector AS c FROM driver_vehicles WHERE email = $1 ORDER BY created_at, id",
              [user.email],
            );
            state.vehicles = vehicles.rows;
            state.queue = await listQueue(client, user);
          }
          return state;
        },
        "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY",
      );
    },

    async reports(user) {
      return listReports(pool, user);
    },

    async createReport(user, body, _request, response) {
      const type = oneOf(body.type, reportTypes, "problem type");
      const urgency = oneOf(body.urgency, ["Low", "Medium", "High"], "urgency");
      const description = text(body.description, "Description", 2000);
      const selected =
        body.stationId == null ? null : stationId(body.stationId);
      const key = requestKey(body.requestId);
      const id = "RPT-" + randomBytes(8).toString("hex").toUpperCase();
      return transaction(pool, async (client) => {
        const station = selected ? await readStation(client, selected) : null;
        const {
          rows: [report],
        } = await client.query(
          `INSERT INTO problem_reports (id, report_type, station_id, station_name, description, urgency,
              reporter_email, user_name, status, request_key, payload)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'Open',$9,$10)
           ON CONFLICT (reporter_email, request_key) WHERE request_key IS NOT NULL DO NOTHING RETURNING *`,
          [
            id,
            type,
            selected,
            station?.name || null,
            description,
            urgency,
            user.email,
            user.name,
            key,
            {
              id,
              type,
              stationId: selected,
              stationName: station?.name || null,
              description,
              urgency,
              userId: user.name,
              status: "Open",
            },
          ],
        );
        if (report) {
          response.statusCode = 201;
          return reportView(report);
        }
        const {
          rows: [existing],
        } = await client.query(
          "SELECT * FROM problem_reports WHERE reporter_email = $1 AND request_key = $2",
          [user.email, key],
        );
        if (
          existing.report_type !== type ||
          existing.urgency !== urgency ||
          existing.description !== description ||
          (existing.station_id === null
            ? null
            : Number(existing.station_id)) !== selected
        ) {
          throw conflict(
            "This request ID is already used for a different report.",
          );
        }
        return reportView(existing);
      });
    },

    async resolveReport(_user, body, _request, _response, { id }) {
      const resolution = text(body.resolution, "Resolution", 1000);
      const {
        rows: [report],
      } = await pool.query(
        `UPDATE problem_reports
         SET status = 'Resolved', resolution = $2, updated_at = NOW(),
           payload = payload || jsonb_build_object('status', 'Resolved', 'resolution', $2::text)
         WHERE id = $1 AND (status = 'Open' OR resolution = $2) RETURNING *`,
        [text(id, "Report ID", 100), resolution],
      );
      if (report) return reportView(report);
      const { rowCount } = await pool.query(
        "SELECT 1 FROM problem_reports WHERE id = $1",
        [id],
      );
      if (rowCount) throw conflict("This report was already resolved.");
      throw missing("Report not found.");
    },

    async createReview(user, body, _request, response) {
      const id = stationId(body.stationId);
      const rating = number(body.rating, "Rating", 1, 5, true);
      const message = text(body.text, "Review", 1000);
      const key = requestKey(body.requestId);
      return transaction(pool, async (client) => {
        await readStation(client, id);
        const {
          rows: [review],
        } = await client.query(
          `INSERT INTO reviews (station_id, author_email, created_at, payload, request_key)
           VALUES ($1, $2, NOW(), $3, $4)
           ON CONFLICT (author_email, request_key) WHERE request_key IS NOT NULL DO NOTHING RETURNING *`,
          [id, user.email, { s: id, u: user.name, r: rating, t: message }, key],
        );
        if (review) {
          response.statusCode = 201;
          return reviewView(review, user);
        }
        const {
          rows: [existing],
        } = await client.query(
          "SELECT * FROM reviews WHERE author_email = $1 AND request_key = $2",
          [user.email, key],
        );
        if (
          Number(existing.station_id) !== id ||
          existing.payload.r !== rating ||
          existing.payload.t !== message
        ) {
          throw conflict(
            "This request ID is already used for a different review.",
          );
        }
        return reviewView(existing, user);
      });
    },

    async archiveReview(_user, _body, _request, _response, { id }) {
      if (!/^-?\d+$/.test(id)) throw missing("Review not found.");
      const value = number(
        Number(id),
        "Review ID",
        -2147483648,
        2147483647,
        true,
      );
      const { rowCount } = await pool.query(
        "UPDATE reviews SET archived_at = COALESCE(archived_at, NOW()) WHERE sort_order = $1",
        [value],
      );
      if (!rowCount) throw missing("Review not found.");
      return { archived: true };
    },

    async joinQueue(user, _body, _request, _response, { id }) {
      const selected = stationId(id);
      return transaction(pool, async (client) => {
        const station = stationView(await readStation(client, selected, true));
        if (station.st !== "Active")
          throw conflict("This station is under maintenance.");
        await client.query(
          `INSERT INTO station_queue (station_id, email) VALUES ($1,$2)
           ON CONFLICT (station_id, email) DO UPDATE SET joined_at = NOW(), left_at = NULL
             WHERE station_queue.left_at IS NOT NULL`,
          [selected, user.email],
        );
        return listQueue(client, user);
      });
    },

    async leaveQueue(user, _body, _request, _response, { id }) {
      await pool.query(
        "UPDATE station_queue SET left_at = NOW() WHERE station_id = $1 AND email = $2 AND left_at IS NULL",
        [stationId(id), user.email],
      );
      return listQueue(pool, user);
    },
  };
}

module.exports = { recordRoutes };
