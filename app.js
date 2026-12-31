"use strict";

const S = [],
  my = [],
  REV = [],
  U = [];
const VEHICLE_PRESETS = [
  { n: "Tata Nexon EV", kwh: 40, c: "CCS2", v: "320V" },
  { n: "MG ZS EV", kwh: 50, c: "CCS2", v: "350V" },
  { n: "Tata Tiago EV", kwh: 24, c: "Type 2", v: "280V" },
  { n: "Hyundai Kona", kwh: 39, c: "CCS2", v: "390V" },
];
const V = [...VEHICLE_PRESETS];
const $ = (selector) => document.querySelector(selector);
const app = $("#app");
const pending = new Set();
const submissionKeys = new Map();
const availability = new Map();
let B = { step: 0 },
  F = "All",
  searchLocation = "",
  live = null;
let SES = null,
  D = null,
  AT = "Home",
  MODE = "in",
  LR = "user",
  REGE = "";
let loginDestination = "";
let currentPage = null,
  stateRequest = null,
  stateVersion = 0,
  sessionVersion = 0,
  hasState = false,
  databaseReady = false;
let adminLastRefresh = "Not refreshed yet",
  toastTimer,
  adminScannedBooking,
  driverCheckin;
let qrCameraStream,
  qrScanTimer,
  qrLibraryPromise,
  decoderPromise,
  cameraVersion = 0;

function toast(message) {
  const element = $("#toast");
  clearTimeout(toastTimer);
  element.textContent = message;
  element.hidden = false;
  toastTimer = setTimeout(() => {
    element.hidden = true;
  }, 4000);
}

function escapeHTML(value) {
  return String(value ?? "").replace(
    /[&<>"']/g,
    (char) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[char],
  );
}
const esc = escapeHTML;

async function api(url, method = "GET", body) {
  const version = sessionVersion;
  let response;
  try {
    response = await fetch(url, {
      method,
      cache: "no-store",
      credentials: "same-origin",
      signal: AbortSignal.timeout(12000),
      ...(body === undefined
        ? {}
        : {
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          }),
    });
  } catch {
    throw new Error(
      "Could not reach EV Hub. Check the connection and try again.",
    );
  }
  const result = await response.json().catch(() => null);
  if (version !== sessionVersion) {
    throw Object.assign(new Error("The session changed."), {
      staleSession: true,
    });
  }
  if (!response.ok || result === null) {
    throw Object.assign(
      new Error(result?.error || "EV Hub returned an unexpected response."),
      { status: response.status },
    );
  }
  return result;
}

function setConnection(message) {
  $("#connection-message").textContent = message;
  $("#connection-status").hidden = !message;
}

function clearPrivate(session = null) {
  stateVersion++;
  sessionVersion++;
  SES = session;
  if (B.done) B = { step: 0 };
  my.length = U.length = 0;
  V.splice(0, V.length, ...VEHICLE_PRESETS);
  window.reports = [];
  window.queue = [];
  window.fraudAlerts = [];
  window.selectedCompatVehicle = null;
  window.shiftTarget = null;
  window.resetEmergencyBooking?.();
  window.resetChat?.();
  submissionKeys.clear();
  availability.clear();
  adminScannedBooking = driverCheckin = null;
  document.getElementById("cancel-modal-overlay")?.remove();
}

function refreshState({ quiet = false } = {}) {
  if (stateRequest?.version === stateVersion) return stateRequest.promise;
  const version = stateVersion;
  const request = { version };
  request.promise = (async () => {
    try {
      const data = await api("/api/state");
      if (version !== stateVersion) return false;
      if (
        data.session?.email !== SES?.email ||
        data.session?.role !== SES?.role
      )
        clearPrivate(data.session);
      SES = data.session;
      const newlyCheckedIn = data.bookings?.find(
        (b) =>
          b.st === "Checked in" &&
          my.some((old) => old.id === b.id && old.st === "Upcoming"),
      );
      if (newlyCheckedIn && SES?.role === "user") {
        driverCheckin = newlyCheckedIn;
        toast("Check-in complete for " + newlyCheckedIn.s + ".");
      }
      S.splice(0, S.length, ...data.stations);
      REV.splice(0, REV.length, ...data.reviews);
      my.splice(0, my.length, ...(data.bookings || []));
      U.splice(0, U.length, ...(data.users || []));
      V.splice(0, V.length, ...VEHICLE_PRESETS, ...(data.vehicles || []));
      window.reports = data.reports || [];
      window.queue = data.queue || [];
      window.fraudAlerts = data.fraudAlerts || [];
      if (data.policy) window.autoCancelConfig = data.policy;
      hasState = databaseReady = true;
      adminLastRefresh = new Date().toLocaleTimeString("en-IN", {
        timeZone: EVHub.zone,
      });
      setConnection("");
      if (!quiet || newlyCheckedIn) render();
      return true;
    } catch (error) {
      if (version !== stateVersion) return false;
      databaseReady = false;
      setConnection(
        !navigator.onLine
          ? "You’re offline. Reconnect to update your account and reservations."
          : error.message +
              (hasState ? " Showing the last data loaded in this tab." : ""),
      );
      if (!hasState) render();
      return false;
    } finally {
      if (stateRequest === request) stateRequest = null;
    }
  })();
  stateRequest = request;
  return request.promise;
}

async function perform(
  key,
  button,
  label,
  task,
  onError = (error) => toast(error.message),
) {
  if (pending.has(key)) return;
  pending.add(key);
  const oldLabel = button?.textContent;
  if (button) {
    button.disabled = true;
    button.setAttribute("aria-busy", "true");
    button.textContent = label;
  }
  try {
    return await task();
  } catch (error) {
    if (error.staleSession) return;
    if (error.status === 401 && SES && key !== "auth") {
      clearPrivate();
      loginDestination = location.hash;
      MODE = "in";
      location.hash = "#login";
      render();
    }
    onError(error);
  } finally {
    pending.delete(key);
    if (button?.isConnected) {
      button.disabled = false;
      button.removeAttribute("aria-busy");
      button.textContent = oldLabel;
    }
  }
}

function withRequestId(key, values) {
  const fingerprint = JSON.stringify(values);
  if (submissionKeys.get(key)?.fingerprint !== fingerprint) {
    submissionKeys.set(key, { fingerprint, id: crypto.randomUUID() });
  }
  return { ...values, requestId: submissionKeys.get(key).id };
}

function applyBooking(booking) {
  stateVersion++;
  const index = my.findIndex((row) => row.id === booking.id);
  if (index === -1) my.unshift(booking);
  else my[index] = booking;
  availability.clear();
}

function refreshAfterWrite() {
  stateVersion++;
  return refreshState();
}

function slotAvailability(id, date) {
  const key = id + "|" + date;
  const saved = availability.get(key);
  if (
    saved &&
    (saved.status !== "ready" || Date.now() - saved.loadedAt < 20000)
  )
    return saved;
  const entry = { status: "loading" };
  availability.set(key, entry);
  api("/api/stations/" + id + "/availability?date=" + encodeURIComponent(date))
    .then((data) => {
      Object.assign(entry, { status: "ready", data, loadedAt: Date.now() });
    })
    .catch((error) => {
      Object.assign(entry, { status: "error", error: error.message });
    })
    .finally(() => {
      if (availability.get(key) !== entry) return;
      const shifting =
        currentPage === "dashboard" &&
        my.some(
          (b) => b.id === window.shiftTarget && b.sId === id && b.date === date,
        );
      if (
        (currentPage === "book" &&
          B.step === 4 &&
          B.s?.id === id &&
          B.d === date) ||
        (currentPage === "emergency-book" &&
          window._emgStep === 2 &&
          window._emgSt?.id === id) ||
        shifting
      )
        render();
    });
  return entry;
}

function slotStatus(entry) {
  return entry.status === "error"
    ? '<p role="alert">' +
        esc(entry.error) +
        '</p><button class="btn" data-action="retrySlots">Retry</button>'
    : '<p class="mu" role="status">Checking availability…</p>';
}

function renderSlotButton(slot, action, { selected, current, bookingId } = {}) {
  const labels = {
    available: "Available",
    partial: "Partly booked",
    booked: "Fully booked",
    closed: "Station closed",
    unavailable: "Unavailable",
    past: "Time passed",
    current: "Current slot",
  };
  const status = current
    ? "current"
    : slot.status || (slot.remaining > 0 ? "available" : "unavailable");
  const selectable = !current && slot.remaining > 0;
  const active = Boolean(current || (selectable && selected));
  const time = esc(slot.time);
  const details = [
    slot.date,
    labels[status],
    selectable ? slot.remaining + " free" : "",
  ].filter(Boolean).join(" · ");
  return `<button type="button" class="opt slot slot-${esc(status)}${active ? " sel" : ""}"
    ${selectable ? "" : "disabled"} data-action="${esc(action)}"
    ${slot.date ? `data-date="${esc(slot.date)}" data-time="${time}"` : `data-value="${time}"`}
    ${bookingId ? `data-id="${esc(bookingId)}"` : `aria-pressed="${active}"`}>
    <b>${time}${slot.date ? " IST" : ""}</b><span class="slot-label">${esc(details)}</span></button>`;
}

function retrySlots() {
  availability.clear();
  render();
}

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = src;
    script.onload = resolve;
    script.onerror = () => {
      script.remove();
      reject(new Error("Could not load the QR tool. Try again."));
    };
    document.head.append(script);
  });
}

function ensureQRLibrary() {
  if (!qrLibraryPromise)
    qrLibraryPromise = loadScript("/assets/qrcode.js").catch((error) => {
      qrLibraryPromise = null;
      throw error;
    });
  return qrLibraryPromise;
}

function decodeQRCode() {
  if (!decoderPromise)
    decoderPromise = loadScript("/assets/jsqr.js").catch((error) => {
      decoderPromise = null;
      throw error;
    });
  return decoderPromise;
}

function scanValue(rawValue) {
  const value = rawValue.trim();
  const code = value.replace(/^EVHUB-CODE:/i, "");
  if (/^(?:\d{6}|\d{8})$/.test(code)) return code;
  const id = /^(?:(?:EVHUB1|EVHUB):)?(EVC-[A-Z0-9-]+)(?::|$)/i.exec(value)?.[1];
  if (id) return id;
  if (value.startsWith("EVHUB1:")) {
    try {
      const data = value.slice(7);
      const legacy = JSON.parse(
        data.startsWith("%") ? decodeURIComponent(data) : data,
      );
      const legacyId = Array.isArray(legacy) ? legacy[0] : legacy?.id;
      if (/^EVC-[A-Z0-9-]+$/i.test(legacyId)) return legacyId;
    } catch {
      /* Not an EV Hub code. */
    }
  }
  throw new Error("Enter a valid booking ID, verification code, or EV Hub QR.");
}

window.handleAdminQRScan = (value, button) =>
  perform("verify", button, "Verifying…", async () => {
    const booking = await api("/api/bookings/verify", "POST", {
      code: scanValue(value),
    });
    adminScannedBooking = {
      id: booking.id,
      stationId: booking.sId,
      station: booking.s,
      location: booking.location,
      date: booking.dl,
      time: booking.tm,
      connector: booking.connector,
      vehicle: booking.vehicle,
      vehicleNumber: booking.vehicleNumber,
      driver: booking.driverName,
      email: booking.driverEmail,
      amount: booking.amt,
      status: booking.st,
      locallyVerified: true,
    };
    window.closeQRScanner();
    AT = "QR Scanner";
    render();
    toast("Booking verified. Status: " + booking.st + ".");
  });

window.confirmAdminCheckIn = (button) =>
  perform("check-in", button, "Confirming…", async () => {
    if (!adminScannedBooking) return;
    const booking = await api(
      "/api/bookings/" + encodeURIComponent(adminScannedBooking.id),
      "PATCH",
      { action: "check-in" },
    );
    adminScannedBooking.status = booking.st;
    applyBooking(booking);
    toast("Driver checked in.");
    render();
  });

window.openQRScanner = async function () {
  window.closeQRScanner();
  if (!navigator.mediaDevices?.getUserMedia)
    return toast("Camera unavailable. Enter the booking code instead.");
  const version = ++cameraVersion;
  const modal = document.createElement("div");
  modal.id = "qr-camera-modal";
  modal.className = "qr-camera-overlay";
  modal.innerHTML =
    '<div class="qr-camera-card" role="dialog" aria-modal="true" aria-label="Scan booking QR"><div class="row"><h3>Scan booking QR</h3><button class="qr-camera-close" type="button" data-action="closeScanner" aria-label="Close QR scanner">×</button></div><video id="qr-camera-video" autoplay playsinline muted></video><p class="mu" role="status">Point the camera at the driver’s booking QR.</p></div>';
  document.body.append(modal);
  $(".qr-camera-close").focus();
  try {
    await decodeQRCode();
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: "environment" } },
      audio: false,
    });
    if (version !== cameraVersion)
      return stream.getTracks().forEach((track) => track.stop());
    const video = $("#qr-camera-video"),
      canvas = document.createElement("canvas");
    const context = canvas.getContext("2d", { willReadFrequently: true });
    video.srcObject = stream;
    qrCameraStream = stream;
    await video.play();
    if (version !== cameraVersion) return;
    qrScanTimer = setInterval(() => {
      if (pending.has("verify") || video.readyState < 2 || !video.videoWidth)
        return;
      canvas.width = Math.min(640, video.videoWidth);
      canvas.height = Math.round(
        (video.videoHeight * canvas.width) / video.videoWidth,
      );
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      const frame = context.getImageData(0, 0, canvas.width, canvas.height);
      const qr = window.jsQR(frame.data, frame.width, frame.height, {
        inversionAttempts: "dontInvert",
      });
      if (qr) {
        window.closeQRScanner();
        window.handleAdminQRScan(qr.data);
      }
    }, 250);
  } catch {
    if (version === cameraVersion) {
      window.closeQRScanner();
      toast(
        "Camera access is unavailable. Enter the verification code instead.",
      );
    }
  }
};

window.closeQRScanner = function () {
  cameraVersion++;
  clearInterval(qrScanTimer);
  qrCameraStream?.getTracks().forEach((track) => track.stop());
  qrCameraStream = null;
  $("#qr-camera-modal")?.remove();
};

function bike() {
  return `<svg viewBox="0 0 420 300" role="img" aria-label="Electric car plugged into a glowing charger"><defs><linearGradient id="g1" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#B6FF5C"/><stop offset="1" stop-color="#38D996"/></linearGradient></defs><rect x="40" y="70" width="46" height="170" rx="14" fill="var(--card)" stroke="url(#g1)" stroke-width="3"/><path class="glow" d="M66 100l-14 28h12l-4 26 18-34H66l8-20z" fill="#B6FF5C"/><path d="M86 200c60 0 40 20 90 20" stroke="url(#g1)" stroke-width="5" fill="none" stroke-dasharray="8 8"><animate attributeName="stroke-dashoffset" to="-32" dur="1.2s" repeatCount="indefinite"/></path><path d="M146 226v-16c0-8 6-14 16-16l30-6 26-30c4-4 8-6 14-6h66c8 0 14 3 19 8l28 28 22 6c8 2 12 8 12 16v16z" fill="var(--card)" stroke="url(#g1)" stroke-width="3" stroke-linejoin="round"/><path d="M226 158l-18 28h58v-30h-30c-6 0-8 0-10 2zM276 156v30h62l-22-26c-4-4-8-4-14-4z" fill="var(--bg2)" stroke="url(#g1)" stroke-width="2"/><circle cx="372" cy="208" r="4" fill="#B6FF5C" class="glow"/><circle cx="210" cy="240" r="22" fill="var(--bg)" stroke="url(#g1)" stroke-width="4"/><circle cx="332" cy="240" r="22" fill="var(--bg)" stroke="url(#g1)" stroke-width="4"/><rect x="0" y="262" width="420" height="3" fill="var(--line)"/></svg>`;
}

function stCard(s) {
  const a = s.free > 0;
  const isCompat =
    typeof window.selectedCompatVehicle !== "undefined" &&
    window.selectedCompatVehicle;
  const compatMismatch = isCompat && s.c !== window.selectedCompatVehicle.c;
  const compatBadge =
    typeof window.getCompatBadge === "function" ? window.getCompatBadge(s) : "";
  const nightBadge =
    typeof window.getNightSafetyBadge === "function"
      ? window.getNightSafetyBadge(s)
      : "";
  const queueBtn =
    !a && typeof window.getQueueButton === "function"
      ? window.getQueueButton(s)
      : "";

  return `<div class="card st" style="${compatMismatch ? "opacity:0.75" : ""}">
  <div class="row">
    <h3>${esc(s.n)}</h3>
    <div style="display:flex;gap:6px;align-items:center">
      ${nightBadge}
      ${s.r === null ? "" : `<span class="tag">★ ${s.r}</span>`}
    </div>
  </div>
  <p class="mu" style="margin:4px 0 10px">${esc(s.loc)}${s.d === null ? "" : " · " + s.d + " km"} · ${esc(s.h)}</p>
  <div class="row">
    <span>${esc(s.t)} · ${s.kw} kW · ${esc(s.c)} · ₹${s.p}/kWh ${compatBadge}</span>
    <span><span class="dot ${a ? "g" : "r"}"></span>${s.free}/${s.tot} free</span>
  </div>
  <div class="row" style="margin-top:14px">
    <button class="btn" data-action="detail" data-id="${s.id}">View details</button>
    ${queueBtn}
    <button class="btn p" data-action="pick" data-id="${s.id}" ${stationReservable(s) && !compatMismatch ? "" : "disabled"}>
      ${compatMismatch ? "Incompatible" : "Book now"}
    </button>
  </div>
</div>`;
}

function pick(id) {
  B = {
    step: 0,
    s: S.find((x) => x.id == id),
    origin: location.hash.slice(1) || "stations",
  };
  location.hash = "#book";
}
function startBooking() {
  B = { step: 0, origin: location.hash.slice(1) || "home" };
  location.hash = "#book";
}
function detail(id) {
  location.hash = "#details/" + id;
}

const tbl = (headers, rows) =>
  '<div class="card" style="overflow-x:auto"><table><thead><tr>' +
  headers.map((value) => '<th scope="col">' + esc(value) + "</th>").join("") +
  "</tr></thead><tbody>" +
  rows
    .map(
      (row) =>
        "<tr>" +
        row.map((cell) => "<td>" + (cell ?? "—") + "</td>").join("") +
        "</tr>",
    )
    .join("") +
  "</tbody></table>" +
  (rows.length ? "" : '<p class="mu">No records yet.</p>') +
  "</div>";

function bars(title, values, labels) {
  if (!values.length || !values.some((value) => value > 0)) {
    return (
      '<div class="card"><b>' +
      esc(title) +
      '</b><p class="mu">No activity for this period.</p></div>'
    );
  }
  const max = Math.max(...values),
    width = 300 / values.length;
  return `<div class="card"><b>${esc(title)}</b><svg viewBox="0 0 300 110" width="100%" role="img" aria-label="${esc(title)}">${values
    .map((value, index) => {
      const height = Math.max(0, (value / max) * 80);
      return `<rect x="${index * width + 4}" y="${90 - height}" width="${Math.max(0, width - 8)}" height="${height}" rx="4" fill="${value === max ? "var(--ac)" : "var(--ac2)"}" opacity=".85"/><text x="${index * width + width / 2}" y="106" font-size="9" text-anchor="middle" fill="var(--mu)">${esc(labels[index])}</text>`;
    })
    .join("")}</svg></div>`;
}

const stars = (n) => "★".repeat(n) + "☆".repeat(5 - n);
const opt = (stations) =>
  stations
    .map((s) => '<option value="' + s.id + '">' + esc(s.n) + "</option>")
    .join("");
const isCancelledBooking = (b) =>
  ["Cancelled", "Auto-Cancelled"].includes(b.st);
const isCheckedInBooking = (b) => b.st === "Checked in";
const isBookingToday = (b) => b.date === EVHub.stationClock().date;
const stationReservable = (s) =>
  Boolean(s && s.st === "Active" && s.working > 0 && s.c && s.kw > 0);

function navFor() {
  if (SES?.role === "admin") {
    return [
      ["admin", "Home", "Home"],
      ["admin", "OPERATIONS", "Stations"],
      ["admin", "Customer & Safety", "Users"],
      ["chatbot", "AI Assistance"],
    ];
  }
  const publicLinks = [
    ["home", "Home"],
    ["stations", "Stations"],
  ];
  return SES
    ? [
        ...publicLinks,
        ["profile", "Profile"],
        ["dashboard", "My Bookings"],
        ["queue", "My Queue"],
        ["plans", "Plans"],
        ["live", "Live Charging"],
        ["rescue", "Emergency Rescue"],
        ["roadside", "Roadside Help"],
        ["report", "Report Issue"],
        ["chatbot", "AI Assistant"],
      ]
    : [
        ...publicLinks,
        ["compare", "Compare"],
        ["plans", "Plans"],
        ["range", "Range"],
        ["chatbot", "AI Assistant"],
      ];
}

function auth(event) {
  event.preventDefault();
  const form = event.target;
  const up = MODE === "up" && LR === "user";
  const email = form.elements.email.value.trim().toLowerCase();
  const password = form.elements.password.value;
  const name = form.elements.name?.value.trim();
  $("#auth-error").textContent = "";
  return perform(
    "auth",
    $("#auth-submit"),
    up ? "Creating…" : "Signing in…",
    async () => {
      if (up) {
        const account = await api("/api/auth/register", "POST", {
          email,
          password,
          name,
        });
        REGE = account.email;
        MODE = "done";
        render();
        return;
      }
      const account = await api("/api/auth/login", "POST", {
        email,
        password,
        role: LR,
      });
      clearPrivate(account);
      const requestedPage = loginDestination.split("/")[0];
      const destination =
        account.role === "admin"
          ? "#admin"
          : (requestedPage !== "#admin" && loginDestination) || "#dashboard";
      loginDestination = "";
      await refreshState({ quiet: true });
      toast("Welcome, " + account.name + ".");
      location.hash = destination;
      render();
    },
    (error) => {
      const status = $("#auth-error");
      if (status) status.textContent = error.message;
      if (!up && (error.status === 401 || error.status === 403)) {
        const help = $("#auth-help");
        if (help) help.open = true;
      }
    },
  );
}

function logout(event) {
  if (!SES) return;
  event.preventDefault();
  return perform("logout", null, "Signing out…", async () => {
    await api("/api/auth/logout", "POST", {});
    clearPrivate();
    B = { step: 0 };
    LR = "user";
    MODE = "in";
    location.hash = "#login";
    render();
    toast("Signed out.");
  });
}

function addSt(event) {
  event.preventDefault();
  const form = event.target;
  const input = new FormData(form);
  return perform(
    "station-create",
    form.querySelector("button"),
    "Adding…",
    async () => {
      await api("/api/stations", "POST", {
        name: input.get("name"),
        location: input.get("location"),
        chargers: Number(input.get("chargers")),
        connector: input.get("connector"),
        kw: Number(input.get("kw")),
        price: Number(input.get("price")),
        hours: input.get("hours"),
      });
      await refreshAfterWrite();
      toast("Station added.");
    },
  );
}

function updateStation(id, patch, button) {
  return perform("station-" + id, button, "Saving…", async () => {
    await api("/api/stations/" + id, "PATCH", patch);
    availability.clear();
    await refreshAfterWrite();
    toast("Station updated.");
  });
}

function archiveStation(id, button) {
  if (
    !confirm("Archive this station? Its booking records will stay in EV Hub.")
  )
    return;
  return perform("station-" + id, button, "Archiving…", async () => {
    await api("/api/stations/" + id, "DELETE");
    availability.clear();
    await refreshAfterWrite();
    toast("Station archived.");
  });
}

function addRev(event) {
  event.preventDefault();
  const data = new FormData(event.target);
  const values = {
    stationId: Number(data.get("station")),
    rating: Number(data.get("rating")),
    text: data.get("review").trim(),
  };
  return perform("review", $("#review-submit"), "Posting…", async () => {
    await api("/api/reviews", "POST", withRequestId("review", values));
    submissionKeys.delete("review");
    await refreshAfterWrite();
    toast("Review posted.");
  });
}

function archiveReview(id, button) {
  if (!confirm("Archive this review?")) return;
  return perform("review-" + id, button, "Archiving…", async () => {
    await api("/api/reviews/" + id, "DELETE");
    await refreshAfterWrite();
    toast("Review archived.");
  });
}

function addVehicle(event) {
  event.preventDefault();
  const data = new FormData(event.target);
  return perform("vehicle", $("#vehicle-submit"), "Saving…", async () => {
    const vehicle = await api("/api/profile/vehicles", "POST", {
      name: data.get("name"),
      kwh: Number(data.get("battery")),
      connector: data.get("connector"),
    });
    stateVersion++;
    if (!V.some((entry) => entry.id === vehicle.id)) V.push(vehicle);
    render();
    toast("Vehicle saved.");
  });
}

function pay(button) {
  if (B.step !== 5 || !B.s || !B.v || !B.d || !B.t || !B.m) return;
  const values = {
    stationId: B.s.id,
    date: B.d,
    time: B.t,
    connector: B.c,
    vehicle: B.v.n,
    vehicleKwh: B.v.kwh,
    vehicleNumber: B.vehicleNumber,
    paymentMethod: B.m,
    emergency: false,
  };
  return perform(
    "booking",
    button,
    "Reserving…",
    async () => {
      const booking = await api(
        "/api/bookings",
        "POST",
        withRequestId("booking", values),
      );
      submissionKeys.delete("booking");
      applyBooking(booking);
      B.done = booking;
      location.hash = "#done";
      toast("Reservation saved.");
    },
    (error) => {
      if (error.status === 409) {
        B.step = 4;
        B.t = null;
        retrySlots();
      }
      toast(error.message);
    },
  );
}

function changeBooking(id, action, button, args = {}) {
  return perform(
    "booking-" + id,
    button,
    "Saving…",
    async () => {
      const booking = await api(
        "/api/bookings/" + encodeURIComponent(id),
        "PATCH",
        { action, ...args },
      );
      applyBooking(booking);
      document.getElementById("cancel-modal-overlay")?.remove();
      window.shiftTarget = null;
      if (adminScannedBooking?.id === id)
        adminScannedBooking.status = booking.st;
      render();
      toast(
        action === "cancel"
          ? "Booking cancelled."
          : action === "shift"
            ? "Booking moved."
            : "Booking completed.",
      );
    },
    (error) => {
      if (action === "shift" && error.status === 409) retrySlots();
      toast(error.message);
    },
  );
}

function download(content, name, type) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

function receipt() {
  const b = B.done;
  if (!b) return;
  download(
    [
      "EV HUB RESERVATION RECEIPT",
      "Simulated checkout",
      "Booking ID: " + b.id,
      "Station: " + b.s,
      "Vehicle: " + (b.vehicle || "—"),
      "Vehicle number: " + (b.vehicleNumber || "—"),
      "Slot (IST): " + b.dl + " " + b.tm,
      "Amount: Rs " + b.amt,
      "Status: " + b.st,
      ...(b.internet
        ? [
            "Simulated Wi-Fi: " + b.internet.name,
            "Demo Wi-Fi password: " + b.internet.password,
          ]
        : []),
    ].join("\n"),
    b.id + ".txt",
    "text/plain;charset=utf-8",
  );
}

function viewBookingDetails(id) {
  const booking = my.find((row) => row.id === id);
  if (!booking) return toast("Booking details are unavailable.");
  B.done = booking;
  location.hash = "#done";
}

function searchStations(event, form) {
  event.preventDefault();
  const fields = new FormData(form);
  searchLocation = String(fields.get("location")).trim();
  F = fields.get("type");
  const vehicleIndex = fields.get("vehicle");
  window.selectedCompatVehicle =
    vehicleIndex === "" ? null : V[Number(vehicleIndex)];
  window.soloFilter = false;
  if (location.hash === "#stations") render();
  else location.hash = "#stations";
}

function setBookingConnector(connector) {
  if (B.c !== connector) {
    B.c = connector;
    if (B.s?.c !== connector) B.s = null;
    B.d = B.t = null;
  }
  render();
}

function setBookingStation(id) {
  if (B.s?.id !== id) {
    B.s = S.find((s) => s.id === id);
    B.d = B.t = null;
  }
  render();
}

function setBookingDate(date) {
  if (B.d !== date) {
    B.d = date;
    B.t = null;
  }
  render();
}

const R = {
  home() {
    return `<div class="hero">
      <div>
        <h1>Power your journey.<br>Charge smarter.</h1>
        <p class="mu" style="font-size:18px;max-width:46ch">Find EV charging stations, compare prices and reserve a slot for your vehicle.</p>
        <div style="display:flex;gap:10px;margin-top:22px;flex-wrap:wrap">
          <a class="btn p" href="#stations">Find charging stations</a>
          <button class="btn" type="button" data-action="startBooking">Book your slot</button>
          <a class="btn" style="border-color:var(--err);color:var(--err);font-weight:800" href="#emergency-book">⚡ Emergency Charge</a>
        </div>
      </div>
      <div>${bike()}</div>
    </div>
    <form class="search" data-form="search">
      <input id="q" name="location" maxlength="160" placeholder="Enter location (e.g. Madhapur, Hyderabad)" aria-label="Location">
      <select id="qv" name="vehicle" aria-label="Vehicle"><option value="">Any vehicle</option>${V.map((v, i) => `<option value="${i}">${esc(v.n)} (${esc(v.c)})</option>`).join("")}</select>
      <select id="qt" name="type" aria-label="Charger type"><option value="All">Any type</option><option>AC</option><option>DC</option></select>
      <button class="btn p" type="submit">Search stations</button>
    </form>
    ${
      hasState
        ? `<div class="stats">
      <div class="card"><b>${S.length}</b><span class="mu">Charging stations</span></div>
      <div class="card"><b>${S.filter(stationReservable).length}</b><span class="mu">Stations accepting reservations</span></div>
      <div class="card"><b>${S.reduce((sum, s) => sum + s.free, 0)}</b><span class="mu">Free chargers this hour</span></div>
    </div>`
        : ""
    }`;
  },

  stations() {
    const search = searchLocation.toLowerCase();
    const vehicle = window.selectedCompatVehicle;
    const list = S.filter(
      (s) =>
        (!search || (s.n + " " + s.loc).toLowerCase().includes(search)) &&
        (!vehicle || s.c === vehicle.c) &&
        (!window.soloFilter || window.isSafeForSoloTravel(s)) &&
        (F === "All" ||
          (F === "Available now"
            ? s.free > 0
            : F === "Fast (50kW+)"
              ? s.kw >= 50
              : s.t === F)),
    );
    const city = ["Warangal", "Chennai", "Bangalore", "Hyderabad"].find(
      (name) => list[0]?.loc.includes(name),
    );
    const pins = list.filter((s) => s.x !== null && s.y !== null);
    return `<h2>Charging stations</h2>
      <form class="search" style="margin:0 0 16px" data-form="search">
        <input name="location" maxlength="160" aria-label="Filter by location" placeholder="Search station or location" value="${esc(searchLocation)}">
        <select name="vehicle" aria-label="Filter by vehicle"><option value="">Any vehicle</option>${V.map((v, i) => `<option value="${i}" ${vehicle?.c === v.c && vehicle?.n === v.n ? "selected" : ""}>${esc(v.n)}</option>`).join("")}</select>
        <select name="type" aria-label="Filter by charger type">${["All", "AC", "DC", "Fast (50kW+)", "Available now"].map((filter) => `<option ${F === filter ? "selected" : ""}>${filter}</option>`).join("")}</select>
        <button class="btn p" type="submit">Search</button>
      </form>
      ${city ? window.getWeatherBanner?.(city) || "" : ""}
      ${window.getCompatibilityHeader?.() || ""}
      <div class="filters">
        ${["All", "AC", "DC", "Fast (50kW+)", "Available now"].map((filter) => `<button class="chip ${F === filter && !window.soloFilter ? "on" : ""}" data-action="stationFilter" data-value="${filter}">${filter}</button>`).join("")}
        <button class="chip ${window.soloFilter ? "on" : ""}" data-action="toggleSolo">🔒 Safe for Solo Travel (Night)</button>
        <a class="chip" href="#compare">Compare prices</a><a class="chip" href="#range">Estimate range</a>
        <button class="chip" data-action="refresh">Refresh availability</button>
      </div>
      ${
        !list.length
          ? '<div class="card">' +
            (S.length
              ? "No stations match the selected filters."
              : "No charging stations have been added yet.") +
            "</div>"
          : `<p class="mu">Availability uses reservations and charger status recorded by EV Hub. Slot times are in IST.</p>
        <div class="${pins.length ? "split" : ""}">
          <div class="station-list">${list.map((s) => stCard(s)).join("")}</div>
          ${
            pins.length
              ? `<div class="map"><svg viewBox="0 0 400 300" width="100%" height="100%" preserveAspectRatio="xMidYMid slice" aria-label="Station map illustration">
            <path d="M0 150Q120 90 200 150T400 120M200 0V300M0 230H400" stroke="var(--line)" stroke-width="10" fill="none"/>
            ${pins.map((s) => `<a class="pin" aria-label="${esc(s.n)}" href="#details/${s.id}"><circle cx="${s.x}" cy="${s.y}" r="13" fill="${s.free ? "var(--ac2)" : "var(--err)"}"/><text x="${s.x}" y="${s.y + 4}" font-size="11" text-anchor="middle" fill="#081">⚡</text></a>`).join("")}
          </svg></div>`
              : ""
          }
        </div>`
      }`;
  },

  book() {
    const s = B.s,
      step = B.step;
    const steps = [
      "Vehicle",
      "Connector",
      "Station",
      "Date",
      "Time",
      "Confirm",
    ];
    let contents = "",
      canContinue = false;
    if (step === 0) {
      canContinue =
        B.v &&
        /^[A-Z0-9](?:[A-Z0-9 -]*[A-Z0-9])?$/.test(B.vehicleNumber || "") &&
        B.vehicleNumber.length >= 3;
      contents = `<div class="opts">${V.map((v, i) => `<button class="opt ${B.v?.n === v.n && B.v?.c === v.c ? "sel" : ""}" data-action="vehicle" data-value="${i}"><b>${esc(v.n)}</b><br><span class="mu">${v.kwh} kWh · ${esc(v.c)}</span></button>`).join("")}</div>
        <label style="display:block;margin-top:16px;font-weight:700" for="booking-vehicle-number">Vehicle registration number</label>
        <input id="booking-vehicle-number" type="text" autocomplete="off" minlength="3" maxlength="20" required placeholder="e.g. TS09AB1234" value="${esc(B.vehicleNumber || "")}" style="margin-top:6px;text-transform:uppercase" data-input="bookingPlate" pattern="[A-Za-z0-9]+(?:[ \\-][A-Za-z0-9]+)*">
        <p class="mu" style="font-size:13px;margin:6px 0 0">Enter the number plate for the vehicle you selected.</p>`;
    } else if (step === 1) {
      canContinue = B.c && B.v?.c === B.c;
      contents = `<div class="opts">${EVHub.connectors.map((c) => `<button class="opt ${B.c === c ? "sel" : ""}" ${B.v?.c === c ? "" : "disabled"} data-action="connector" data-value="${c}"><b>${c}</b></button>`).join("")}</div><p class="mu">Connectors available for your selected vehicle.</p>`;
    } else if (step === 2) {
      canContinue = stationReservable(s) && s.c === B.c;
      const candidates = S.filter(
        (station) => stationReservable(station) && station.c === B.c,
      );
      contents =
        candidates
          .map(
            (station) =>
              `<button class="opt ${s?.id === station.id ? "sel" : ""}" style="width:100%;margin-bottom:8px" data-action="bookingStation" data-id="${station.id}"><b>${esc(station.n)}</b> <span class="mu">${station.kw} kW · ₹${station.p}/kWh</span></button>`,
          )
          .join("") ||
        '<p class="mu">There are no operational stations with this connector.</p>';
    } else if (step === 3) {
      const days = EVHub.bookingDates();
      canContinue = days.some((day) => B.d === day.date);
      contents = `<div class="opts">${days.map((day) => `<button class="opt ${B.d === day.date ? "sel" : ""}" data-action="bookingDate" data-value="${day.date}">${day.label}</button>`).join("")}</div>`;
    } else if (step === 4) {
      const entry = slotAvailability(s.id, B.d);
      if (entry.status === "ready") {
        const current = entry.data.slots.filter(
          (slot) => EVHub.slotInstant(B.d, slot.time) > Date.now(),
        );
        canContinue = current.some(
          (slot) => slot.time === B.t && slot.remaining > 0,
        );
        contents = current.length
          ? `<p class="mu">One-hour slots · IST</p><div class="opts">${current
              .map((slot) =>
                renderSlotButton(slot, "bookingTime", { selected: B.t === slot.time }),
              )
              .join("")}</div>`
          : "<p>No upcoming regular slots on this date. Try another date.</p>";
      } else contents = slotStatus(entry);
    } else {
      const quote = EVHub.quote(s, B.v.kwh, SES.plan);
      const dateLabel =
        EVHub.bookingDates().find((day) => day.date === B.d)?.label || B.d;
      const rows = [
        ["Station", s.n],
        ["Charger", B.c + " · " + s.kw + " kW"],
        ["When", dateLabel + " at " + B.t + " IST"],
        ["Vehicle", B.v.n],
        ["Reservation", "60 minutes"],
        ["Estimated energy", quote.energy.toFixed(1) + " kWh"],
        ["Charging cost", "₹" + quote.charge.toFixed(0)],
        ["Booking fee", "₹" + quote.fee],
        ["GST (18%)", "₹" + quote.tax.toFixed(0)],
      ];
      if (quote.discount > 0)
        rows.push([
          "Subscription discount (" + quote.discountPct + "%)",
          "−₹" + quote.discount,
        ]);
      rows.push(["Simulated total", "₹" + quote.total]);
      canContinue = B.m && !pending.has("booking");
      contents = `<table>${rows.map(([label, value]) => `<tr><th scope="row" class="mu">${esc(label)}</th><td><b>${esc(value)}</b></td></tr>`).join("")}</table>
        <p class="mu">Payment method</p>
        <div class="opts">${EVHub.paymentMethods.map((method) => `<button class="opt ${B.m === method ? "sel" : ""}" data-action="payment" data-value="${method}">${method}</button>`).join("")}</div>
        <p class="sim">Simulated checkout. No money is charged.</p>${window.getCancellationPolicyHTML?.() || ""}`;
    }
    return `<h2>Book a slot</h2><div class="steps" aria-hidden="true">${steps.map((_, i) => `<i class="${i <= step ? "on" : ""}"></i>`).join("")}</div>
      <p class="mu">Step ${step + 1} of 6 – ${steps[step]}</p><div class="card">${contents}</div>
      <div class="row" style="margin-top:16px"><button class="btn" data-action="bookingBack" ${pending.has("booking") ? "disabled" : ""}>Back</button>
      <button class="btn p" id="booking-continue" ${canContinue ? "" : "disabled"} data-action="bookingNext">${step === 5 ? "Confirm reservation" : "Continue"}</button></div>`;
  },

  done() {
    const b = B.done;
    const upcoming = b.st === "Upcoming";
    const slot = [b.dl || b.date, b.tm && b.tm + " IST"]
      .filter(Boolean)
      .join(" at ");
    const connector = [
      b.connector,
      b.charger && "Charger #" + b.charger,
    ].filter(Boolean).join(" · ");
    return `<div class="booking-confirmation">
      ${upcoming ? '<div class="confirmation-check" aria-hidden="true"></div>' : ""}
      <h2>${upcoming ? "Booking confirmed" : "Booking details"}</h2>
      <div class="card confirmation-card">
        <p class="mu">Booking ID</p>
        <p class="confirmation-id verification-code">${esc(b.id)}</p>
        <div class="confirmation-summary">
          <p><strong>${esc(b.s)}</strong></p>
          <p>${esc([slot, connector].filter(Boolean).join(" · ") || "—")}</p>
          ${b.vehicle ? `<p>${esc(b.vehicle)}</p>` : ""}
          <p><span class="mu">Vehicle number</span> ${esc(b.vehicleNumber || "—")}</p>
          <p>${esc([b.bookingType, b.st].filter(Boolean).join(" · "))}</p>
          <p><span class="mu">Simulated payment</span> ₹${esc(b.amt)}${b.paymentMethod ? ` via ${esc(b.paymentMethod)}` : ""}</p>
        </div>
        ${b.internet ? `<section class="confirmation-wifi" aria-labelledby="confirmation-wifi-title">
          <h3 id="confirmation-wifi-title">Free Wi-Fi (demo)</h3>
          <dl>
            <dt class="mu">Wi-Fi name</dt>
            <dd>${esc(b.internet.name || "—")}</dd>
            <dt class="mu">Password</dt>
            <dd class="verification-code">${esc(b.internet.password || "—")}</dd>
          </dl>
          ${b.internet.speed ? `<p class="mu">${esc(b.internet.speed)}</p>` : ""}
        </section>` : ""}
        ${upcoming ? `<section class="confirmation-verification" aria-labelledby="confirmation-verification-title">
          <h3 id="confirmation-verification-title">Booking verification QR</h3>
          <div class="confirmation-qr" id="qr-real" data-booking-id="${esc(b.id)}"></div>
          <p class="mu">Verification code</p>
          <p class="confirmation-code verification-code">${esc(b.verificationCode || b.id)}</p>
          <p class="sim">Show the QR or verification code to the station administrator at check-in.</p>
        </section>` : ""}
      </div>
      <div class="confirmation-actions">
        <a class="btn p" href="#dashboard">Back to dashboard</a><button class="btn" data-action="receipt">Download receipt</button>
        ${upcoming ? '<button class="btn" data-action="pass">Download offline pass</button>' : ""}
        <a class="btn" target="_blank" rel="noopener" href="https://www.google.com/maps/dir/?api=1&amp;destination=${encodeURIComponent([b.s, b.location].filter(Boolean).join(", "))}">Get directions</a>
      </div>
    </div>`;
  },

  dashboard() {
    const target = my.find((booking) => booking.id === window.shiftTarget);
    if (target && target.date && target.sId) return window.renderShift(target);
    const active = my.filter((booking) => !isCancelledBooking(booking));
    const recent = tbl(
      [
        "Booking ID",
        "Station",
        "Slot (IST)",
        "Vehicle number",
        "Status",
        "Amount",
        "Actions",
      ],
      my.map((b) => [
        esc(b.id),
        esc(b.s),
        esc([b.dl, b.tm].filter(Boolean).join(" ")),
        esc(b.vehicleNumber || "—"),
        esc(b.st) +
          (b.bookingType === "Emergency"
            ? ' <span class="tag">Emergency</span>'
            : "") +
          (b.shifted ? ' <span class="tag">Moved</span>' : "") +
          (b.shiftCredit
            ? '<br><span class="mu">Simulated booking fee credit: ₹' +
              b.shiftCredit +
              "</span>"
            : "") +
          (b.refund
            ? '<br><span class="mu">Simulated refund: ₹' +
              esc(b.refund.refundAmount ?? b.refund.amount ?? "—") +
              "</span>"
            : ""),
        "₹" + b.amt,
        `<div class="row" style="justify-content:flex-start"><button class="chip" data-id="${esc(b.id)}" data-action="viewBooking">View</button>
      ${
        b.st === "Upcoming"
          ? `${b.date && b.sId && EVHub.slotInstant(b.date, b.tm) > Date.now() ? `<button class="chip" data-id="${esc(b.id)}" data-action="shiftBooking">Shift Slot</button>` : ""}
        <button class="chip" data-id="${esc(b.id)}" data-action="cancelBooking">Cancel</button>`
          : ""
      }
      ${b.st === "Checked in" && b.sId ? `<a class="chip" href="#details/${b.sId}">View station</a>` : ""}</div>`,
      ]),
    );
    return `<div class="row dashboard-heading"><h2>My Bookings</h2>
      <button class="btn" data-action="jumpToComparison">Compare prices</button></div>
      <div class="stats" style="margin-bottom:24px">
      <div class="card"><b>${my.length}</b><span class="mu">Bookings</span></div>
      <div class="card"><b>${active.reduce((sum, b) => sum + b.kwh, 0).toFixed(1)} kWh</b><span class="mu">Estimated energy reserved</span></div>
      <div class="card"><b>₹${active.reduce((sum, b) => sum + b.amt, 0)}</b><span class="mu">Simulated value of active and past bookings</span></div></div>
      <div class="row" style="margin-bottom:12px"><h3 style="margin:0">Booking history</h3>
        <div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn" data-action="refresh">Refresh</button>
        <a class="btn" href="#analytics">Trip analytics</a><a class="btn p" href="#live">Open live charging</a></div></div>
      ${recent}
      <section class="dashboard-comparison" id="dashboard-comparison" aria-labelledby="price-comparison-title" tabindex="-1">
        ${R.compare("h3")}
      </section>`;
  },

  live() {
    const charging = my.find(
      (b) =>
        isCheckedInBooking(b) &&
        b.date &&
        EVHub.slotInstant(b.date, b.tm) + EVHub.hour > Date.now(),
    );
    const status = charging
      ? "Checked in at " +
        charging.s +
        " · Charger " +
        (charging.charger || "assigned at station")
      : "No current check-in. Your upcoming reservations are in My Bookings.";
    return `<h2>Live charging</h2><p class="mu">${esc(status)}</p>
      <div class="card"><p class="sim">Telemetry preview · simulated values</p><div class="ring"><svg width="240" height="240" aria-hidden="true"><circle cx="120" cy="120" r="104" fill="none" stroke="var(--line)" stroke-width="14"/><circle id="arc" class="glow" cx="120" cy="120" r="104" fill="none" stroke="var(--ac)" stroke-width="14" stroke-linecap="round" stroke-dasharray="653.5" stroke-dashoffset="653.5" style="transition:stroke-dashoffset 1s linear"/></svg><div id="pc">0%</div></div><div class="stats" id="ls"></div></div>`;
  },

  details() {
    const s = D === null ? S[0] : S.find((station) => station.id === D);
    const back = '<a class="chip" href="#stations">← Stations</a>';
    if (!s)
      return (
        back +
        '<div class="card" style="margin-top:16px">This station is unavailable.</div>'
      );
    const reviews = REV.filter((review) => review.s === s.id);
    const city = ["Warangal", "Chennai", "Bangalore", "Hyderabad"].find(
      (name) => s.loc.includes(name),
    );
    const checkedIn = driverCheckin?.sId === s.id ? driverCheckin : null;
    const facts = [
      ["Charger", s.t + " · " + s.kw + " kW"],
      ["Connector", s.c],
      ["Price", "₹" + s.p + "/kWh"],
      ["Hours (IST)", s.h],
      ["Availability", s.free + " free / " + s.tot + " total this hour"],
      ["Status", s.st],
    ];
    return `${back}
      ${checkedIn ? `<div class="card" style="margin-top:16px;border-color:var(--ac2)"><h3>Check-in complete</h3><p>Proceed to ${esc(s.n)} · ${esc(checkedIn.tm)} IST · ${esc(checkedIn.connector)}.</p></div>` : ""}
      <div class="split" style="margin-top:16px"><div class="card">${bike()}</div>
        <div class="card"><h2>${esc(s.n)}</h2>
          <p class="mu">${esc(s.loc)}${s.d === null ? "" : " · " + s.d + " km"}${s.r === null ? "" : " · ★ " + s.r}</p>
          <table>${facts.map(([label, value]) => `<tr><th scope="row" class="mu">${label}</th><td>${esc(value)}</td></tr>`).join("")}</table>
          <div class="row" style="margin-top:16px;justify-content:flex-start">
            <button class="btn p" ${stationReservable(s) ? "" : "disabled"} data-action="pick" data-id="${s.id}">Reserve your slot</button>
            ${s.free === 0 ? window.getQueueButton(s) : ""}
          </div>
        </div>
      </div>
      <div class="station-panels"><div>${window.renderParkingGrid(s.id)}</div><div>${window.getNightSafetyPanel(s)}${city ? window.getWeatherBanner(city) : ""}</div></div>
      <div class="row" style="margin-top:28px"><h3>Reviews</h3>
        <a class="chip" href="#reviews/${s.id}">Write a review</a></div>
      ${reviews.map((review) => `<div class="card" style="margin-bottom:10px"><b>${esc(review.u)}</b> <span style="color:var(--warn)">${stars(review.r)}</span><br>${esc(review.t)}</div>`).join("") || '<div class="card">No reviews yet.</div>'}`;
  },

  reviews() {
    const station = Number(location.hash.split("/")[1]);
    const options = S.map(
      (s) =>
        `<option value="${s.id}" ${s.id === station ? "selected" : ""}>${esc(s.n)}</option>`,
    ).join("");
    return `<h2>Reviews</h2>
      <form class="card frm" data-form="review">
        <select id="rs" name="station" aria-label="Station" required>${options || '<option value="">No stations available</option>'}</select>
        <select id="rr" name="rating" aria-label="Rating">${[5, 4, 3, 2, 1].map((n) => `<option>${n}</option>`).join("")}</select>
        <input id="rt" name="review" maxlength="1000" required placeholder="How was your charge?" aria-label="Review">
        <button id="review-submit" class="btn p" ${S.length ? "" : "disabled"}>Post review</button>
      </form>
      ${REV.map((r) => `<div class="card" style="margin-bottom:10px"><b>${esc(r.u)}</b> on ${esc(S.find((s) => s.id === r.s)?.n || "Archived station")} <span style="color:var(--warn)">${stars(r.r)}</span><br>${esc(r.t)}</div>`).join("")}`;
  },

  profile() {
    return `<h2>Profile</h2><div class="split"><div class="card">
      <h3>${esc(SES.name)}</h3><p class="mu">${esc(SES.email)}<br>Role: ${esc(SES.role)}<br>Membership: <b style="color:var(--ac)">${esc(SES.plan.toUpperCase())}</b></p>
      <a class="chip" href="#plans">Change plan</a></div>
      <div class="card"><h3>My vehicles</h3>
      ${V.map((v) => `<p style="margin:6px 0"><b>${esc(v.n)}</b> <span class="mu">${v.kwh} kWh${v.v ? " · " + esc(v.v) : ""} · ${esc(v.c)}</span></p>`).join("")}
      <form class="frm" data-form="vehicle">
        <input id="vn" name="name" required maxlength="100" placeholder="Vehicle name" aria-label="Vehicle name">
        <input id="vk" name="battery" required type="number" min="1" max="250" step="0.1" placeholder="kWh" aria-label="Battery capacity">
        <select id="vc" name="connector" aria-label="Connector">${EVHub.connectors.map((c) => `<option>${c}</option>`).join("")}</select>
        <button class="btn p" id="vehicle-submit">Add</button>
      </form></div></div>`;
  },

  admin() {
    const sections = [
      ["HOME", ["Home", "QR Scanner"]],
      [
        "OPERATIONS",
        [
          "Stations",
          "Chargers",
          "Bookings",
          "Payments",
          "Subscriptions",
          "Auto-Cancel",
        ],
      ],
      [
        "CUSTOMER & SAFETY",
        ["Users", "Reviews", "Reports", "Fraud Alerts", "Analytics"],
      ],
    ];
    const [menuLabel, menuItems] =
      sections.find(([, items]) => items.includes(AT)) || sections[0];
    const icons = {
      Home: "⌂",
      "QR Scanner": "▣",
      Stations: "⚡",
      Chargers: "⌁",
      Bookings: "▤",
      Users: "♙",
      Payments: "₹",
      Reviews: "★",
      Analytics: "▥",
      Reports: "⚑",
      "Fraud Alerts": "!",
      Subscriptions: "◇",
      "Auto-Cancel": "◷",
    };
    const views = {
      Home: adminOverview,
      "QR Scanner": adminScanner,
      Stations: adminStations,
      Chargers: adminChargers,
      Bookings: adminBookings,
      Users: () =>
        tbl(
          ["Name", "Email", "Role", "Plan"],
          U.map((u) => [esc(u.name), esc(u.email), esc(u.role), esc(u.plan)]),
        ),
      Payments: () =>
        '<p class="sim">Simulated checkout and refunds. No money is collected.</p>' +
        tbl(
          ["Booking", "Amount", "Status"],
          my.map((b) => [
            esc(b.id),
            "₹" + b.amt,
            isCancelledBooking(b) ? "Cancelled" : "Reservation recorded",
          ]),
        ),
      Reviews: () =>
        tbl(
          ["Station", "User", "Rating", "Review", ""],
          REV.map((r) => [
            esc(S.find((s) => s.id === r.s)?.n || "Archived station"),
            esc(r.u),
            stars(r.r),
            esc(r.t),
            `<button class="chip" data-action="archiveReview" data-id="${r.id}">Archive</button>`,
          ]),
        ),
      Analytics: () => window.renderBookingAnalytics(true),
      Reports: window.renderAdminReports,
      "Fraud Alerts": window.renderFraudAlerts,
      Subscriptions: window.renderSubscriptionAnalytics,
      "Auto-Cancel": window.renderAutoCancelConfig,
    };
    return `<div class="admin-header"><div><h2>${AT === "Home" ? "Admin Home" : esc(AT)}</h2>
      <p class="mu" style="margin:6px 0 0">EV HUB operations management</p></div>
      <div class="row" style="margin:0 0 12px"><span class="mu">Last refreshed ${esc(adminLastRefresh)} IST</span><button class="chip" data-action="refresh">↻ Refresh now</button></div>
      </div>
      <div class="adm"><aside class="admin-sidebar" aria-label="Admin sections"><div class="admin-menu-label">${menuLabel}</div>
      ${menuItems.map((tab) => `<button class="chip ${AT === tab ? "on" : ""}" data-action="adminTab" data-tab="${tab}"><span class="admin-menu-icon" aria-hidden="true">${icons[tab]}</span><span>${tab}</span></button>`).join("")}
      </aside><section class="admin-content"><div class="admin-panel-title"><h3 style="margin:0">${esc(AT)}</h3></div>${views[AT]()}</section></div>`;
  },

  login() {
    const up = MODE === "up" && LR === "user";
    if (MODE === "done") {
      return `<div class="auth card" style="text-align:center"><h2>Account created</h2><p class="mu">${esc(REGE)} is registered. Log in to continue.</p><button class="btn p" data-action="loginMode" data-mode="in">Log in</button></div>`;
    }
    return `<div class="auth card"><h2>${up ? "Create account" : "Log in"}</h2>
      <div class="filters" role="group" aria-label="Account type">${["user", "admin"].map((role) => `<button class="chip ${LR === role ? "on" : ""}" aria-pressed="${LR === role}" data-action="loginRole" data-role="${role}">${role === "user" ? "Driver" : "Admin"}</button>`).join("")}</div>
      <form data-form="auth">
        <div class="frm" style="flex-direction:column;align-items:stretch">
          ${up ? '<label>Full name<input name="name" id="nm" autocomplete="name" maxlength="100" required></label>' : ""}
          <label>Email<input name="email" id="em" type="email" autocomplete="username" maxlength="254" value="${esc(REGE)}" required></label>
          <label>Password<input name="password" id="pw" type="password" autocomplete="${up ? "new-password" : "current-password"}" ${up ? 'minlength="12"' : ""} maxlength="128" required></label>
        </div>
        <p id="auth-error" role="alert" style="color:var(--err)"></p>
        <button class="btn p" id="auth-submit" style="width:100%">${up ? "Sign up" : "Log in"}</button>
      </form>
      ${LR === "user" ? `<p class="mu"><a href="#login" data-action="loginMode" data-mode="${up ? "in" : "up"}">${up ? "Have an account? Log in" : "New here? Sign up"}</a></p>` : ""}
      <details class="mu auth-help" id="auth-help">
        <summary>Forgot password?</summary>
        <p>Ask your EV Hub administrator to reset your password. If you manage this installation, run <code>npm run account -- EMAIL ${LR === "admin" ? "admin" : "user"}</code> from the project folder. Replace <code>EMAIL</code> with your account email and enter a new password when prompted.</p>
      </details>
    </div>`;
  },
};
window.R = R;

function adminOverview() {
  const todayBookings = my.filter(
    (b) => isBookingToday(b) && !isCancelledBooking(b),
  );
  const amount = todayBookings.reduce((sum, b) => sum + b.amt, 0);
  const stats = [
    [todayBookings.length, "Today's bookings"],
    [my.filter((b) => b.st === "Completed").length, "Completed charging"],
    [my.filter((b) => b.st === "Upcoming").length, "Upcoming reservations"],
    [todayBookings.filter(isCheckedInBooking).length, "Checked in today"],
    [my.filter(isCancelledBooking).length, "Cancelled slots"],
    ["₹" + amount.toLocaleString("en-IN"), "Today's simulated booking value"],
    [
      my.filter((b) => b.bookingType === "Emergency").length,
      "Emergency bookings",
    ],
    [window.reports.length, "Problem reports"],
  ];
  return (
    adminScanner() +
    '<div class="admin-kpi" style="margin-top:18px">' +
    stats
      .map(([value, label]) =>
        label === "Problem reports"
          ? `<button class="card" style="color:var(--tx);text-align:left" data-action="adminTab" data-tab="Reports"><b>${value}</b><span class="mu">${label}</span></button>`
          : `<div class="card"><b>${value}</b><span class="mu">${label}</span></div>`,
      )
      .join("") +
    "</div>"
  );
}

function adminScanner() {
  const b = adminScannedBooking;
  const rows = b
    ? [
        ["Booking ID", b.id],
        ["Driver", b.driver || "—"],
        ["Driver email", b.email || "—"],
        ["Station", b.station],
        ["Slot (IST)", [b.date, b.time].filter(Boolean).join(" ")],
        ["Connector", b.connector],
        ["Vehicle", b.vehicle],
        ["Vehicle number", b.vehicleNumber],
        ["Simulated amount", "₹" + b.amount],
        ["Status", b.status],
      ]
    : [];
  return `<div class="card"><h3 style="margin-top:0">Scan driver booking QR</h3>
    <div class="row" style="justify-content:flex-start"><button class="btn p" data-action="openScanner">📷 Open camera scanner</button>
      <form class="frm" style="flex:1;margin:0" data-form="verify">
        <input id="admin-qr-input" maxlength="1000" required aria-label="Booking verification code or QR text" placeholder="Enter verification code or paste QR text">
        <button id="admin-verify" class="btn">Verify code / QR</button>
      </form></div>
    ${
      b
        ? `<div class="card" style="border-color:var(--ac2);margin-top:14px;overflow-x:auto">
      <h3>Booking verified</h3><table>${rows.map(([label, value]) => `<tr><th scope="row" class="mu">${label}</th><td>${esc(value || "—")}</td></tr>`).join("")}</table>
      ${b.status === "Upcoming" ? '<button class="btn p" style="margin-top:10px" data-action="checkIn">Confirm driver check-in</button>' : ""}
    </div>`
        : '<p class="mu">Enter a booking ID or verification code if camera scanning is unavailable.</p>'
    }</div>`;
}

function adminStations() {
  const form = `<form class="card frm compact-form" data-form="station">
    <label>Station name<input id="sn" name="name" maxlength="120" required></label>
    <label>Location<input id="sl" name="location" maxlength="160" required></label>
    <label>Chargers<input id="sc" name="chargers" type="number" min="1" max="100" required></label>
    <label>Connector<select name="connector" aria-label="Station connector">${EVHub.connectors.map((c) => `<option>${c}</option>`).join("")}</select></label>
    <label>Power (kW)<input name="kw" type="number" min="1" max="1000" step="0.1" required></label>
    <label>Price (₹/kWh)<input name="price" type="number" min="0" max="1000" step="0.01" required></label>
    <label>Hours<input name="hours" maxlength="30" value="24/7" required></label><button class="btn p">+ Add station</button>
  </form>`;
  return (
    form +
    tbl(
      ["Station", "Location", "Chargers", "Status", "Actions"],
      S.map((s) => [
        esc(s.n),
        esc(s.loc),
        s.tot,
        s.st,
        `<div class="row" style="justify-content:flex-start"><button class="chip" data-action="stationStatus" data-id="${s.id}" data-value="${s.st === "Active" ? "Maintenance" : "Active"}">${s.st === "Active" ? "Set maintenance" : "Set active"}</button>
    <button class="chip" data-action="archiveStation" data-id="${s.id}">Archive</button></div>`,
      ]),
    )
  );
}

function adminChargers() {
  return tbl(
    ["Station", "Type", "Free this hour", "Operational / total", "Actions"],
    S.map((s) => [
      esc(s.n),
      esc(s.t + " " + s.kw + " kW"),
      s.free,
      s.working + " / " + s.tot,
      `<div class="row" style="justify-content:flex-start">
      <button class="chip" ${s.tot >= 100 ? "disabled" : ""} data-action="chargerCount" data-id="${s.id}" data-total="${s.tot + 1}" data-working="${s.working + 1}">Add charger</button>
      <button class="chip" ${s.tot <= 1 ? "disabled" : ""} data-action="chargerCount" data-id="${s.id}" data-total="${s.tot - 1}" data-working="${Math.min(s.working, s.tot - 1)}">Reduce total</button>
      <button class="chip" ${s.working >= s.tot ? "disabled" : ""} data-action="chargerCount" data-id="${s.id}" data-working="${s.working + 1}">Mark online</button>
      <button class="chip" ${s.working <= 0 ? "disabled" : ""} data-action="chargerCount" data-id="${s.id}" data-working="${s.working - 1}">Mark offline</button>
    </div>`,
    ]),
  );
}

function adminBookings() {
  return tbl(
    ["ID", "Station", "Slot (IST)", "Vehicle number", "Status", "Actions"],
    my.map((b) => [
      esc(b.id),
      esc(b.s),
      esc([b.dl, b.tm].filter(Boolean).join(" ")),
      esc(b.vehicleNumber || "—"),
      esc(b.st) +
        (b.bookingType === "Emergency"
          ? ' <span class="tag">Emergency</span>'
          : ""),
      b.st === "Upcoming"
        ? `<button class="chip" data-id="${esc(b.id)}" data-action="cancelBooking">Cancel</button>`
        : b.st === "Checked in"
          ? `<button class="chip" data-id="${esc(b.id)}" data-action="completeBooking">Complete</button>`
          : "",
    ]),
  );
}

function backFromBooking() {
  if (B.step > 0) {
    B.step--;
    render();
  } else {
    const origin = B.origin || "stations";
    B = { step: 0 };
    location.hash = "#" + origin;
  }
}

const driverPages = new Set([
  "book",
  "dashboard",
  "done",
  "profile",
  "queue",
  "live",
  "report",
  "reviews",
  "analytics",
  "emergency-book",
]);
const dataPages = new Set([
  ...driverPages,
  "admin",
  "stations",
  "details",
  "compare",
]);

function render() {
  const [route, param] = location.hash.slice(1).split("/");
  let page = route && Object.hasOwn(R, route) ? route : "home";
  if (page === "details") D = /^\d+$/.test(param || "") ? Number(param) : null;
  const role = driverPages.has(page)
    ? "user"
    : page === "admin"
      ? "admin"
      : null;
  if (role && SES?.role !== role) {
    if (!SES) {
      loginDestination = location.hash;
      LR = role;
      page = "login";
    } else page = SES.role === "admin" ? "admin" : "home";
  }
  if (page === "login" && SES)
    page = SES.role === "admin" ? "admin" : "dashboard";
  if (page === "book" && B.step >= 3 && !stationReservable(B.s)) B.step = 2;
  if (page === "book" && B.step >= 4 && !B.d) B.step = 3;
  if (page === "done" && !B.done) page = "dashboard";

  const changedPage = currentPage !== page;
  if (changedPage) {
    window.closeQRScanner();
    window.stopParkingSimulation?.();
  }
  currentPage = page;
  clearInterval(live);
  document.body.classList.toggle("admin-page", page === "admin");
  $("#links").innerHTML = navFor()
    .map(([destination, label, tab]) => {
      const adminActive =
        destination !== "admin" ||
        (label === "Home" && ["Home", "QR Scanner"].includes(AT)) ||
        (label === "OPERATIONS" &&
          [
            "Stations",
            "Chargers",
            "Bookings",
            "Payments",
            "Subscriptions",
            "Auto-Cancel",
          ].includes(AT)) ||
        (label === "Customer & Safety" &&
          ["Users", "Reviews", "Reports", "Fraud Alerts", "Analytics"].includes(
            AT,
          ));
      return `<a href="#${destination}" ${destination === page && adminActive ? 'class="on" aria-current="page"' : ""} ${tab ? `data-action="adminTab" data-tab="${tab}"` : ""}>${label}</a>`;
    })
    .join("");
  $("#auth").textContent = SES ? "Log out" : "Log in";
  if (!hasState && dataPages.has(page)) {
    app.innerHTML =
      '<div class="card" role="status">' +
      (databaseReady || !$("#connection-message").textContent
        ? "Loading EV Hub data…"
        : "EV Hub data is unavailable.") +
      "</div>";
    return;
  }
  app.innerHTML = R[page]();
  if (page === "done" && $("#qr-real"))
    window.generateQR("qr-real", "EVHUB1:" + B.done.id);
  if (page === "details" && app.querySelector("[data-parking-grid]"))
    window.startParkingSimulation(D ?? S[0]?.id);
  if (page === "live") startLivePreview();
  if (changedPage) window.scrollTo(0, 0);
}

function startLivePreview() {
  let percent = 34,
    energy = 3;
  const tick = () => {
    percent = Math.min(100, percent + 0.4);
    energy += 0.03;
    $("#pc").textContent = Math.floor(percent) + "%";
    $("#arc").style.strokeDashoffset = String(653.5 * (1 - percent / 100));
    $("#ls").innerHTML = [
      [energy.toFixed(1) + " kWh", "Energy delivered"],
      ["48 kW", "Charging speed"],
      [Math.ceil((100 - percent) * 0.9) + " min", "Time left"],
      ["₹" + (energy * 18).toFixed(0), "Est. cost"],
    ]
      .map(
        ([value, label]) =>
          `<div class="card"><b>${value}</b><span class="mu">${label}</span></div>`,
      )
      .join("");
    if (percent === 100) clearInterval(live);
  };
  tick();
  live = setInterval(tick, 1000);
}

const actions = {
  refresh: (button) =>
    perform("refresh", button, "Refreshing…", () => refreshState()),
  retrySlots,
  detail: (button) => detail(Number(button.dataset.id)),
  pick: (button) => pick(Number(button.dataset.id)),
  startBooking,
  stationFilter: (button) => {
    F = button.dataset.value;
    window.soloFilter = false;
    render();
  },
  toggleSolo: () => window.toggleSoloFilter(),
  clearVehicle: () => {
    window.selectedCompatVehicle = null;
    render();
  },
  bookingStation: (button) => setBookingStation(Number(button.dataset.id)),
  bookingDate: (button) => setBookingDate(button.dataset.value),
  bookingTime: (button) => {
    B.t = button.dataset.value;
    render();
  },
  vehicle: (button) => {
    B.v = V[Number(button.dataset.value)];
    if (B.v) setBookingConnector(B.v.c);
  },
  connector: (button) => setBookingConnector(button.dataset.value),
  payment: (button) => {
    B.m = button.dataset.value;
    render();
  },
  bookingBack: backFromBooking,
  bookingNext: (button) => {
    if (B.step === 5) pay(button);
    else {
      B.step++;
      render();
    }
  },
  receipt,
  pass: () => window.downloadOfflinePass(B.done),
  viewBooking: (button) => viewBookingDetails(button.dataset.id),
  shiftBooking: (button) => window.shiftSlot(button.dataset.id),
  shiftTime: (button) =>
    changeBooking(button.dataset.id, "shift", button, {
      time: button.dataset.value,
    }),
  closeShift: () => {
    window.shiftTarget = null;
    render();
  },
  cancelBooking: (button) => window.showCancelModal(button.dataset.id),
  confirmCancel: (button) => changeBooking(button.dataset.id, "cancel", button),
  closeDialog: (button) => button.closest("dialog")?.close(),
  completeBooking: (button) =>
    changeBooking(button.dataset.id, "complete", button),
  adminTab: (button) => {
    AT = button.dataset.tab;
    if (location.hash === "#admin") render();
    else location.hash = "#admin";
  },
  loginMode: (button) => {
    REGE = $("#em")?.value || REGE;
    MODE = button.dataset.mode;
    render();
  },
  loginRole: (button) => {
    REGE = $("#em")?.value || REGE;
    LR = button.dataset.role;
    MODE = "in";
    if (location.hash === "#login") render();
    else location.hash = "#login";
  },
  openScanner: () => window.openQRScanner(),
  closeScanner: () => window.closeQRScanner(),
  checkIn: (button) => window.confirmAdminCheckIn(button),
  archiveStation: (button) => archiveStation(Number(button.dataset.id), button),
  archiveReview: (button) => archiveReview(Number(button.dataset.id), button),
  stationStatus: (button) =>
    updateStation(
      Number(button.dataset.id),
      { status: button.dataset.value },
      button,
    ),
  chargerCount: (button) => {
    const { id, total, working } = button.dataset;
    const changes = { working: Number(working) };
    if (total !== undefined) changes.chargers = Number(total);
    return updateStation(Number(id), changes, button);
  },
  plan: (button) => subscribePlan(button.dataset.value, button),
  queue: (button) =>
    queueChange(
      Number(button.dataset.id),
      button.dataset.join === "true",
      button,
    ),
  jumpToComparison: () => {
    const comparison = $("#dashboard-comparison");
    comparison?.focus({ preventScroll: true });
    comparison?.scrollIntoView();
  },
  compareSort: (button) => sortComparison(button.dataset.value),
  compareFilter: (button) => {
    compareFilter = button.dataset.value;
    render();
  },
  emergencyStation: (button) =>
    selectEmergencyStation(Number(button.dataset.id)),
  emergencySlot: (button) =>
    selectEmergencySlot(button.dataset.date, button.dataset.time),
  prepareEmergency: () => prepareEmergencyBooking(),
  resetEmergency: () => {
    window.resetEmergencyBooking();
    render();
  },
  emergencyBack: () => {
    window._emgStep = 2;
    render();
  },
  chatWidget: () => window.toggleChatWidget(),
  resolveReport: (button) =>
    window.resolveReport(button.dataset.reportId, button),
  csv: () => exportAnalyticsCSV(),
};

const formActions = {
  auth,
  station: addSt,
  review: addRev,
  vehicle: addVehicle,
  search: (event) => searchStations(event, event.target),
  range: (event) => calcRange(event),
  rescue: (event) => calcRescue(event),
  emergency: (event) => confirmEmergencyBooking(event),
  policy: (event) => saveAutoCancelConfig(event),
  report: (event) => window.submitReport(event),
  verify: () =>
    window.handleAdminQRScan($("#admin-qr-input").value, $("#admin-verify")),
  chat: (event) => {
    const input = event.target.elements.message;
    window.chatRespond(input.value);
    input.value = "";
  },
};

document.addEventListener("click", (event) => {
  const button = event.target.closest?.("[data-action]");
  if (
    !button ||
    button.disabled ||
    !Object.hasOwn(actions, button.dataset.action)
  )
    return;
  event.preventDefault();
  actions[button.dataset.action](button);
});

document.addEventListener("submit", (event) => {
  const form = event.target.dataset.form;
  if (!Object.hasOwn(formActions, form)) return;
  event.preventDefault();
  formActions[form](event);
});

document.addEventListener("input", ({ target }) => {
  switch (target.dataset.input) {
    case "bookingPlate":
      B.vehicleNumber = target.value.trim().toUpperCase();
      $("#booking-continue").disabled = !(
        B.v &&
        B.vehicleNumber.length >= 3 &&
        target.checkValidity()
      );
      break;
    case "rangeBattery":
      $("#range-batt-lbl").textContent = target.value;
      break;
    case "emergencyPlate":
      window.emergencyPlate = target.value;
      break;
    case "emergencyPayment":
      window.emergencyMethod = target.value;
      break;
  }
});

$("#th").addEventListener("click", () => {
  const root = document.documentElement;
  root.dataset.theme = root.dataset.theme === "light" ? "dark" : "light";
  try {
    localStorage.setItem("evhub_theme", root.dataset.theme);
  } catch {
    /* Theme still applies in this tab. */
  }
});
$("#auth").addEventListener("click", logout);
window.addEventListener("hashchange", render);
window.addEventListener("keydown", (event) => {
  if (event.key === "Escape") window.closeQRScanner();
});
window.addEventListener("offline", () => {
  databaseReady = false;
  setConnection(
    "You’re offline. Reconnect to update your account and reservations.",
  );
});
window.addEventListener("online", () => refreshState());
window.addEventListener("DOMContentLoaded", () => {
  try {
    if (localStorage.getItem("evhub_theme") === "light")
      document.documentElement.dataset.theme = "light";
  } catch {
    /* Theme storage is optional. */
  }
  window.initChatbotWidget();
  render();
  refreshState();
  if ("serviceWorker" in navigator)
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  setInterval(() => {
    if (
      document.hidden ||
      pending.size ||
      document.activeElement?.matches("input,textarea,select")
    )
      return;
    if (
      (currentPage === "admin" && AT === "Home") ||
      (currentPage === "dashboard" && !window.shiftTarget) ||
      currentPage === "queue"
    )
      refreshState();
  }, 30000);
});
