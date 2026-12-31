const { randomBytes, randomInt } = require("node:crypto");
const EVHub = require("../shared");
const { transaction } = require("../db");
const { stationView, readStation, bookable } = require("./stations");
const {
  HttpError,
  invalid,
  conflict,
  missing,
  text,
  oneOf,
  number,
  stationId,
  digest,
  requestKey,
} = require("./http");

const fields = `id, account_email, driver_email, station_name, station_id, vehicle_number, booking_date, booking_time,
  connector, status, amount, payload, created_at, updated_at, charger_number,
  slot_date::text AS slot_date, to_char(slot_time, 'HH24:MI') AS slot_time, verification_code, request_fingerprint`;
const reservedStatuses = "status IN ('Upcoming', 'Checked in', 'Completed')";

function bookingView(row, user) {
  const data = row.payload || {};
  const bookingType =
    data.bookingType ||
    (data.emergency || row.status === "Emergency" ? "Emergency" : "Regular");
  return {
    id: row.id,
    s: row.station_name,
    sId: row.station_id ? Number(row.station_id) : null,
    location: data.location || "",
    d: row.booking_date,
    dl: data.dl || row.booking_date,
    date: row.slot_date,
    tm: row.slot_time || row.booking_time,
    charger: row.charger_number,
    connector: row.connector || data.connector || "",
    vehicle: data.vehicle || "",
    vehicleNumber: row.vehicle_number,
    driverName: data.driverName || "",
    driverEmail: row.account_email || row.driver_email,
    st: row.status,
    amt: Number(row.amount) || 0,
    kwh: Number(data.kwh) || 0,
    paymentMethod: data.paymentMethod || "",
    platformFee: data.platformFee ?? (bookingType === "Emergency" ? 0 : 29),
    shiftCredit: Number(data.shiftCredit) || 0,
    plan: data.plan,
    refund: data.refund || null,
    shifted: data.shifted === true,
    bookingType,
    verificationCode:
      user.role === "user"
        ? row.verification_code || data.verificationCode
        : undefined,
    internet: user.role === "user" ? data.internet : undefined,
    createdAt: row.created_at,
    checkedInAt: data.checkedInAt || null,
  };
}

function bookingId(value) {
  return text(value, "Booking ID", 100);
}

async function listBookings(client, user) {
  const own = user.role === "user";
  const { rows } = await client.query(
    `SELECT ${fields} FROM bookings ${own ? "WHERE account_email = $1" : ""} ORDER BY created_at DESC, id`,
    own ? [user.email] : [],
  );
  return rows.map((row) => bookingView(row, user));
}

async function readBooking(client, user, id, lock = false) {
  const own = user.role === "user";
  const {
    rows: [row],
  } = await client.query(
    `SELECT ${fields} FROM bookings WHERE id = $1 ${own ? "AND account_email = $2" : ""} ${lock ? "FOR UPDATE" : ""}`,
    own ? [id, user.email] : [id],
  );
  if (!row) throw missing("Booking not found.");
  return row;
}

async function reserveCharger(
  client,
  user,
  station,
  date,
  time,
  exclude = null,
) {
  if (!bookable(station, time))
    throw conflict("That station has no operational charger for this time.");
  const { rows } = await client.query(
    `SELECT charger_number, account_email FROM bookings
     WHERE (station_id = $1 OR account_email = $2) AND slot_date = $3 AND slot_time = $4
       AND ${reservedStatuses} AND ($5::text IS NULL OR id <> $5)`,
    [station.id, user.email, date, time, exclude],
  );
  if (rows.some((row) => row.account_email === user.email)) {
    throw conflict("You already have a booking at this time.");
  }
  const assigned = new Set(
    rows.map((row) => row.charger_number).filter(Boolean),
  );
  let legacy = rows.length - assigned.size;
  for (let charger = 1; charger <= station.working; charger++) {
    if (assigned.has(charger)) continue;
    if (legacy-- <= 0) return charger;
  }
  throw conflict("That slot is fully booked. Choose another time.");
}

function schedule(body) {
  const date = text(body.date, "Booking date", 10);
  const time = text(body.time, "Booking time", 5);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    !/^(?:[01]\d|2[0-3]):00$/.test(time)
  ) {
    throw invalid("Choose a valid booking date and hour.");
  }
  return { date, time };
}

function checkFuture({ date, time }, emergency, now = Date.now()) {
  const day = EVHub.bookingDates(now).find((d) => d.date === date);
  if (!day || (!emergency && !EVHub.times.includes(time)))
    throw invalid("Choose a slot in the next seven days.");
  if (EVHub.slotInstant(date, time) <= now)
    throw conflict("That time has already started. Choose a later slot.");
  if (
    emergency &&
    !EVHub.emergencySlots(now).some(
      (slot) => slot.date === date && slot.time === time,
    )
  ) {
    throw conflict("Choose one of the next three hours for emergency booking.");
  }
  return day.label;
}

async function getPolicy(client) {
  const {
    rows: [policy],
  } = await client.query(
    'SELECT grace_minutes AS "gracePeriodMinutes", waive_fee AS "waivePlatformFee" FROM booking_policy WHERE singleton',
  );
  return policy;
}

async function expireBookings(pool) {
  await pool.query(`
    UPDATE bookings b SET status = 'Auto-Cancelled', updated_at = NOW(),
      payload = b.payload || jsonb_build_object('st', 'Auto-Cancelled', 'refund', jsonb_build_object(
        'refundPct', 100, 'platformFeeRefunded', policy.waive_fee, 'compensation', 0,
        'refundAmount', GREATEST(0, COALESCE(b.amount, 0) - CASE
          WHEN b.payload->>'bookingType' = 'Emergency' THEN 0
          WHEN NOT policy.waive_fee THEN 29
          WHEN b.payload->>'shiftCredit' ~ '^[0-9]{1,2}$' THEN LEAST(29, (b.payload->>'shiftCredit')::int)
          ELSE 0 END)))
    FROM booking_policy policy
    WHERE b.status = 'Upcoming' AND b.slot_date IS NOT NULL AND policy.singleton
      AND b.slot_date <= (NOW() AT TIME ZONE 'Asia/Kolkata')::date
      AND ((b.slot_date + b.slot_time) AT TIME ZONE 'Asia/Kolkata')
        + make_interval(mins => policy.grace_minutes) <= NOW()
  `);
}

function bookingRoutes(pool) {
  return {
    async list(user) {
      return listBookings(pool, user);
    },

    async detail(user, _body, _request, _response, { id }) {
      return bookingView(await readBooking(pool, user, bookingId(id)), user);
    },

    async availability(_user, _body, _request, _response, { id, url }) {
      const now = Date.now();
      const date = url.searchParams.get("date");
      if (!EVHub.bookingDates(now).some((day) => day.date === date))
        throw invalid("Choose a date in the next seven days.");
      return transaction(
        pool,
        async (client) => {
          const station = stationView(await readStation(client, stationId(id)));
          const { rows } = await client.query(
            `SELECT to_char(slot_time, 'HH24:MI') AS time, count(*)::int AS count
           FROM bookings WHERE station_id = $1 AND slot_date = $2 AND ${reservedStatuses}
           GROUP BY slot_time`,
            [station.id, date],
          );
          const counts = new Map(rows.map((row) => [row.time, row.count]));
          const slotView = (time) => {
            if (EVHub.slotInstant(date, time) <= now)
              return { time, remaining: 0, status: "past" };
            if (!EVHub.isOpen(station.h, time))
              return { time, remaining: 0, status: "closed" };
            if (!bookable(station, time))
              return { time, remaining: 0, status: "unavailable" };
            const reserved = counts.get(time) || 0;
            const remaining = Math.max(0, station.working - reserved);
            const status =
              remaining === 0 ? "booked" : reserved > 0 ? "partial" : "available";
            return { time, remaining, status };
          };
          return {
            date,
            slots: EVHub.times.map(slotView),
            emergencySlots: EVHub.emergencySlots(now)
              .filter((slot) => slot.date === date)
              .map((slot) => slotView(slot.time)),
          };
        },
        "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY",
      );
    },

    async create(user, body, _request, response) {
      const id = stationId(body.stationId);
      const { date, time } = schedule(body);
      const connector = oneOf(body.connector, EVHub.connectors, "connector");
      const method = oneOf(
        body.paymentMethod,
        EVHub.paymentMethods,
        "payment method",
      );
      if (typeof body.emergency !== "boolean")
        throw invalid("Choose a valid booking type.");
      const emergency = body.emergency;
      const vehicle = emergency
        ? "Emergency vehicle"
        : text(body.vehicle, "Vehicle", 100);
      const vehicleKwh = emergency
        ? null
        : number(body.vehicleKwh, "Battery size", 1, 250);
      const plate = text(
        body.vehicleNumber,
        "Vehicle registration number",
        20,
        3,
      ).toUpperCase();
      if (!/^[A-Z0-9]+(?:[- ][A-Z0-9]+)*$/.test(plate))
        throw invalid(
          "Enter a registration number with letters, digits, and optional spaces or hyphens.",
        );
      const key = requestKey(body.requestId);
      const fingerprint = digest(
        JSON.stringify([
          id,
          date,
          time,
          connector,
          method,
          emergency,
          vehicle,
          vehicleKwh,
          plate,
        ]),
      );

      return transaction(pool, async (client) => {
        const {
          rows: [account],
        } = await client.query(
          "SELECT name, plan FROM users WHERE email = $1 FOR UPDATE",
          [user.email],
        );
        const {
          rows: [existing],
        } = await client.query(
          `SELECT ${fields} FROM bookings WHERE account_email = $1 AND request_key = $2`,
          [user.email, key],
        );
        if (existing) {
          if (existing.request_fingerprint !== fingerprint)
            throw conflict(
              "This request ID is already used for a different reservation.",
            );
          return bookingView(existing, user);
        }
        const station = stationView(await readStation(client, id, true));
        const label = checkFuture({ date, time }, emergency);
        if (station.c !== connector)
          throw invalid(
            "This connector is unavailable at the selected station.",
          );
        const charger = await reserveCharger(client, user, station, date, time);
        const cost = EVHub.quote(station, vehicleKwh, account.plan, emergency);
        const bookingType = emergency ? "Emergency" : "Regular";
        const payload = {
          location: station.loc,
          dl: label,
          vehicle,
          driverName: account.name,
          paymentMethod: method,
          bookingType,
          kwh: Math.round(cost.energy * 10) / 10,
          platformFee: cost.fee,
          plan: account.plan,
        };
        for (let attempt = 0; attempt < 5; attempt++) {
          const reservationId =
            "EVC-" + randomBytes(8).toString("hex").toUpperCase();
          const code = String(randomInt(100000000)).padStart(8, "0");
          const internet = {
            name: "EVHUB-DEMO-" + reservationId.slice(-6),
            password: randomBytes(5).toString("hex").toUpperCase(),
            speed:
              account.plan === "basic"
                ? "Standard demo access"
                : "High-speed demo access",
          };
          const {
            rows: [row],
          } = await client.query(
            `INSERT INTO bookings (id, driver_email, account_email, station_name, station_id,
              vehicle_number, booking_date, booking_time, slot_date, slot_time, connector, status,
              amount, payload, charger_number, verification_code, request_key, request_fingerprint)
             VALUES ($1,$2,$2,$3,$4,$5,$6,$7::text,$8,$7::text::time,$9,'Upcoming',$10,$11,$12,$13,$14,$15)
             ON CONFLICT (verification_code) DO NOTHING RETURNING ${fields}`,
            [
              reservationId,
              user.email,
              station.n,
              id,
              plate,
              date,
              time,
              date,
              connector,
              cost.total,
              { ...payload, internet },
              charger,
              code,
              key,
              fingerprint,
            ],
          );
          if (!row) continue;
          await recordAlerts(client, row.id, user.email);
          response.statusCode = 201;
          return bookingView(row, user);
        }
        throw new HttpError(
          503,
          "Could not issue a booking code. Please retry.",
        );
      });
    },

    async change(user, body, _request, _response, { id }) {
      id = bookingId(id);
      const action = oneOf(
        body.action,
        ["cancel", "shift", "check-in", "complete"],
        "booking action",
      );
      if (
        (action === "shift" && user.role !== "user") ||
        (["check-in", "complete"].includes(action) && user.role !== "admin")
      ) {
        throw new HttpError(
          403,
          "Your account cannot perform that booking action.",
        );
      }
      return transaction(pool, async (client) => {
        let station;
        if (action === "shift") {
          const original = await readBooking(client, user, id);
          if (!original.station_id || !original.slot_date)
            throw conflict("This booking does not have a verified schedule.");
          await client.query(
            "SELECT email FROM users WHERE email = $1 FOR UPDATE",
            [user.email],
          );
          station = stationView(
            await readStation(client, original.station_id, true),
          );
        }
        const row = await readBooking(client, user, id, true);
        const current = bookingView(row, user);
        let status = row.status;
        let nextTime = row.slot_time;
        let charger = row.charger_number;
        let changes = {};

        if (action === "cancel") {
          if (["Cancelled", "Auto-Cancelled"].includes(row.status))
            return current;
          if (row.status !== "Upcoming")
            throw conflict("Only upcoming bookings can be cancelled.");
          status = "Cancelled";
          changes = {
            refund: EVHub.refund(current, user.role),
            cancelledAt: new Date().toISOString(),
          };
        } else if (action === "shift") {
          if (
            row.status !== "Upcoming" ||
            EVHub.slotInstant(row.slot_date, row.slot_time) <= Date.now()
          ) {
            throw conflict("Only future bookings can be moved.");
          }
          const next = schedule({ date: row.slot_date, time: body.time });
          checkFuture(next, current.bookingType === "Emergency");
          if (next.time === row.slot_time) return current;
          if (station.c !== current.connector)
            throw conflict("The original connector is unavailable.");
          charger = await reserveCharger(
            client,
            user,
            station,
            next.date,
            next.time,
            id,
          );
          nextTime = next.time;
          changes = {
            shifted: true,
            shiftCredit:
              current.shiftCredit ||
              Math.max(0, Math.min(current.amt, current.platformFee)),
          };
        } else if (action === "check-in") {
          if (row.status === "Checked in") return current;
          if (row.status !== "Upcoming" || !row.slot_date || !row.slot_time)
            throw conflict(
              "Only a scheduled, upcoming booking can be checked in.",
            );
          const policy = await getPolicy(client);
          const start = EVHub.slotInstant(row.slot_date, row.slot_time);
          const now = Date.now();
          if (
            now < start - 15 * 60000 ||
            now >= start + policy.gracePeriodMinutes * 60000
          ) {
            throw conflict(
              "Check-in opens 15 minutes before the slot and closes at the end of the grace period.",
            );
          }
          status = "Checked in";
          changes = { checkedInAt: new Date(now).toISOString() };
        } else {
          if (row.status === "Completed") return current;
          if (row.status !== "Checked in")
            throw conflict("Only a checked-in booking can be completed.");
          status = "Completed";
          changes = { completedAt: new Date().toISOString() };
        }

        const {
          rows: [saved],
        } = await client.query(
          `UPDATE bookings SET status = $2, slot_time = $3, booking_time = COALESCE($4, booking_time),
             charger_number = $5, payload = payload || $6::jsonb, updated_at = NOW()
           WHERE id = $1 RETURNING ${fields}`,
          [
            id,
            status,
            nextTime,
            action === "shift" ? nextTime : null,
            charger,
            {
              ...changes,
              st: status,
              ...(action === "shift" ? { tm: nextTime } : {}),
            },
          ],
        );
        return bookingView(saved, user);
      });
    },

    async verify(user, body) {
      const code = text(body.code, "Booking code", 100)
        .replace(/^EVHUB1:|^EVHUB-CODE:/i, "")
        .trim();
      if (/^\d{6}$|^\d{8}$/.test(code)) {
        const { rows } = await pool.query(
          `SELECT ${fields} FROM bookings WHERE verification_code = $1
           OR (verification_code IS NULL AND payload->>'verificationCode' = $1) LIMIT 2`,
          [code],
        );
        if (rows.length > 1)
          throw conflict(
            "More than one legacy booking uses this code. Verify its booking ID instead.",
          );
        if (!rows.length) throw missing("No booking matches that code.");
        return bookingView(rows[0], user);
      }
      return bookingView(
        await readBooking(pool, user, bookingId(code.toUpperCase())),
        user,
      );
    },

    async updatePolicy(_user, body) {
      const minutes = oneOf(
        body.gracePeriodMinutes,
        [10, 15, 20, 30],
        "grace period",
      );
      if (typeof body.waivePlatformFee !== "boolean")
        throw invalid("Choose whether to waive the fee.");
      await pool.query(
        "UPDATE booking_policy SET grace_minutes = $1, waive_fee = $2 WHERE singleton",
        [minutes, body.waivePlatformFee],
      );
      return getPolicy(pool);
    },
  };
}

async function recordAlerts(client, id, email) {
  const {
    rows: [activity],
  } = await client.query(
    `SELECT count(*) FILTER (WHERE created_at > NOW() - INTERVAL '24 hours')::int AS recent,
       count(*) FILTER (WHERE status = 'Cancelled')::int AS cancellations
     FROM bookings WHERE account_email = $1 AND created_at > NOW() - INTERVAL '30 days'`,
    [email],
  );
  if (activity.recent > 3)
    await client.query("INSERT INTO fraud_alerts VALUES ($1, $2)", [
      id,
      "More than three bookings in 24 hours",
    ]);
  if (activity.cancellations > 4)
    await client.query("INSERT INTO fraud_alerts VALUES ($1, $2)", [
      id,
      "More than four cancellations in 30 days",
    ]);
}

module.exports = { bookingRoutes, listBookings, getPolicy, expireBookings };
