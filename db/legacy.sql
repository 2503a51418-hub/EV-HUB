-- Keep the original records and payloads. Resolve relationships only where backed by known IDs.
UPDATE bookings b
SET account_email = u.email
FROM users u
WHERE b.account_email IS NULL AND lower(b.driver_email) = u.email;

UPDATE bookings b
SET station_id = s.id,
    connector = CASE WHEN b.payload->>'connector' IN ('CCS2', 'Type 2', 'CHAdeMO')
                     THEN b.payload->>'connector' END
FROM stations s
WHERE b.station_id IS NULL AND b.payload->>'sId' = s.id::text;

-- Older bookings used date labels. Their original booking window was seven days.
WITH possible_dates AS (
    SELECT b.id, b.booking_time, b.booking_date,
           (b.created_at AT TIME ZONE 'Asia/Kolkata')::date + delta.days AS date, delta.days
    FROM bookings b
    CROSS JOIN generate_series(0, 6) AS delta(days)
    WHERE b.slot_date IS NULL AND b.station_id IS NOT NULL
      AND b.booking_time ~ '^(0[0-9]|1[0-9]|2[0-3]):[0-5][0-9]$'
)
UPDATE bookings b
SET slot_date = p.date, slot_time = p.booking_time::time
FROM possible_dates p
WHERE p.id = b.id AND (
    p.booking_date IN (to_char(p.date, 'YYYY-MM-DD'), to_char(p.date, 'Dy, FMDD Mon'), 'D' || p.days)
    OR (p.days = 0 AND p.booking_date = 'Today')
);

UPDATE reviews r
SET station_id = s.id
FROM stations s
WHERE r.station_id IS NULL AND r.payload->>'s' = s.id::text;

UPDATE problem_reports r
SET station_id = s.id
FROM stations s
WHERE r.station_id IS NULL AND r.payload->>'stationId' = s.id::text;

SELECT setval('evhub_review_order', GREATEST(1, COALESCE(MAX(sort_order), 0) + 1), false)
FROM reviews;
