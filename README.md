# EV Hub V2

## Project overview

EV Hub brings together charging station discovery, charger reservations and station operations in a browser-based application. Drivers can compare stations and manage bookings, while administrators manage stations and verify arrivals.

### Technology stack

- HTML and JavaScript for the browser interface
- Node.js for the server and API
- PostgreSQL for persistent data
- Service worker for caching public application files

EV Hub is a localhost application for finding charging stations, checking availability, booking a charger, and managing the reservation through check-in, completion, or cancellation. Node.js serves the existing HTML and JavaScript interface. PostgreSQL stores the charging catalog, reservation history, accounts, plans, queues, vehicles, reviews, and problem reports.

## Run locally

You need Node.js 20 or later and a running PostgreSQL instance. The project was verified with PostgreSQL 17.

1. From the EV Hub project folder, install the locked dependencies.

   ```sh
   npm ci
   ```

2. If this project already has a working `.env` and `evhub` database, keep them. For a new installation, create an EV Hub role and database using a PostgreSQL administrator account.

   ```sh
   createuser --pwprompt evhub_app
   createdb --owner=evhub_app evhub
   cp .env.example .env
   chmod 600 .env
   ```

   Set `DATABASE_URL` in `.env` to the EV Hub role, password, host, port, and database. URL-encode special characters in the password. The server accepts `evhub` and names prefixed by `evhub_` for isolated EV Hub instances. A remote PostgreSQL host requires `?sslmode=verify-full`.

3. Create an administrator or reset the password for the existing administrator. The command prompts for a hidden password of 12–128 characters.

   ```sh
   npm run account -- admin@evhub.com admin "EV Hub Admin"
   ```

   If you already have the legacy driver account, reset it using the same command with its email and the `user` role. The command preserves existing account identities and histories. New drivers can use **Sign up** on the login page.

   ```sh
   npm run account -- user@evhub.com user
   ```

4. Start EV Hub and open [http://localhost:3000](http://localhost:3000). Adjust `PORT` in `.env` if necessary.

   ```sh
   npm start
   curl --fail http://localhost:3000/api/health
   ```

   Startup applies the EV Hub schema and additive migrations. A successful health check returns `{"database":"connected"}`. The app binds to localhost. On an empty database, sign in as the administrator and add stations under **Operations → Stations**.

## Driver and administrator workflows

- Drivers can search by station name or location and filter by connector, charger type, current availability, or recorded night travel information. Stations, comparisons, range estimates, and the rescue page use the PostgreSQL catalog. The map is an illustration, and the directions link opens Google Maps.
- Regular reservations offer one-hour slots from 08:00 through 19:00 IST over seven calendar days, subject to station hours. Emergency reservations use the next three hourly starts, including across midnight. Each station lists one connector type and a managed number of operational chargers.
- Reservations are scoped to the driver account. A confirmation includes the assigned charger, an ID, a verification code, and a QR. Drivers can download a text receipt or an offline pass and can move eligible reservations to another free time on the same day. The first move credits the simulated booking fee.
- Administrators verify QR codes or booking references in **QR Scanner**. Check-in opens 15 minutes before the reserved time and closes at the end of the configured grace period. Administrators can complete checked-in reservations. The server processes no-shows, including when it restarts.
- Administrators manage station status and charger capacity, view accounts and bookings, moderate reviews, and resolve reports. Archiving stations or reviews retains their database rows. Capacity changes and archiving respect existing reservations.
- The queue is shared across driver accounts, with Silver and Gold priority. The queue shows current capacity and position. Book a slot to reserve a charger.
- Checkout, refunds, plan billing, and Wi-Fi details are simulations. Analytics use stored reservation data and show estimated energy and simulated amounts. Live charging telemetry, weather, and parking detection are previews. Roadside Help opens service searches and the official India emergency contact. [India Ministry of Home Affairs](https://www.mha.gov.in/emergency-response-support-system-erss)
- The browser stores the selected theme and caches public app files for offline loading. Download a pass while connected to make your reservation details available offline. Bookings and other changes require the API.

## Database and API

`db/schema.sql` defines the PostgreSQL tables and indexes. `db/legacy.sql` adds relationships and schedule dates to old bookings where the source fields are sufficient. Older records with incomplete ownership or dates remain available to administrators. Existing browser-only snapshots stay separate from the database.

Server authorization distinguishes drivers and administrators. Sessions use expiring HTTP-only cookies, database tokens are hashed, and passwords are salted with scrypt. Known legacy demo passwords require a reset. Targeted writes use parameters, access checks, transactions, and unique reservation indexes. API responses are excluded from the service-worker cache.

| API | Access and purpose |
| --- | --- |
| `GET /api/health`, `GET /api/state` | Connection check and catalog. Signed-in state adds data scoped to the current account. |
| `POST /api/auth/register`, `/login`, `/logout` | Driver registration, account sign-in, and session revocation. |
| `GET /api/stations/:id/availability` | Capacity by date and hour. Pass `?date=YYYY-MM-DD`. |
| `POST /api/stations`, `PATCH /api/stations/:id`, `DELETE /api/stations/:id` | Administrator station creation, updates, and archival. |
| `POST` or `DELETE /api/stations/:id/queue` | Join or leave a queue with a driver session. |
| `GET` or `POST /api/bookings`, `GET` or `PATCH /api/bookings/:id` | Read, create, reschedule, cancel, check in, or complete a booking as permitted. |
| `POST /api/bookings/verify`, `PATCH /api/booking-policy` | Administrator QR/code verification and no-show policy. |
| `GET` or `POST /api/reports`, `PATCH /api/reports/:id` | Read or submit reports and resolve them as an administrator. |
| `POST /api/reviews`, `DELETE /api/reviews/:id` | Driver review submission and administrator archival. |
| `PATCH /api/profile/plan`, `POST /api/profile/vehicles` | Signed-in driver plan and saved vehicles. |

## Run the regression tests

`npm test` runs the shared validation checks. For the real PostgreSQL and HTTP integration suite, create a disposable EV Hub test database. The suite creates fixture records and restarts its own server.

```sh
createdb --owner=evhub_app evhub_test
EVHUB_TEST_DATABASE_URL='postgresql://evhub_app:replace-with-your-db-password@127.0.0.1:5432/evhub_test' npm test
```

The integration suite checks sessions and permissions, invalid request handling, station and charger management, concurrent bookings, duplicate requests, rescheduling, cancellation, QR lookup, reports, reviews, queues, and restart persistence.
