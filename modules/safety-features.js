"use strict";

window.soloFilter = false;
window.selectedCompatVehicle = null;

window.toggleSoloFilter = function () {
  window.soloFilter = !window.soloFilter;
  render();
};

window.getNightSafetyBadge = function (station) {
  if (station.safetyScore === null) return "";
  return station.safetyScore >= 4 && station.hasLighting && station.hasCCTV
    ? '<span style="color:var(--ac2)">🔒 Lighting and CCTV</span>'
    : '<span style="color:var(--warn)">⚠️ Review station details</span>';
};

window.getNightSafetyPanel = function (station) {
  const status = (value) =>
    value === null ? "Unrecorded" : value ? "Listed" : "Unavailable";
  return `<div class="card" style="margin-bottom:12px">
    <b>🌙 Night travel information</b>
    <table style="margin-top:10px"><tr><th scope="row">Lighting</th><td>${status(station.hasLighting)}</td></tr>
    <tr><th scope="row">CCTV</th><td>${status(station.hasCCTV)}</td></tr>
    <tr><th scope="row">Catalog score</th><td style="color:var(--warn)">${station.safetyScore === null ? "Unrecorded" : stars(station.safetyScore)}</td></tr></table>
    <p class="sim">Based on station records.</p></div>`;
};

window.isSafeForSoloTravel = (station) =>
  station.safetyScore >= 4 && station.hasLighting && station.hasCCTV;

window.getCompatibilityHeader = function () {
  const vehicle = window.selectedCompatVehicle;
  if (!vehicle) return "";
  return `<div class="row" style="margin-bottom:14px;justify-content:flex-start">
    <span>🔌 Showing ${esc(vehicle.c)} stations for ${esc(vehicle.n)}</span>
    <button class="chip" data-action="clearVehicle">Clear vehicle filter</button></div>`;
};

window.getCompatBadge = function (station) {
  return window.selectedCompatVehicle?.c === station.c
    ? ' <span style="color:var(--ac2)">✓ Compatible</span>'
    : "";
};

function calcRescue(event) {
  event.preventDefault();
  const form = new FormData(event.target);
  const vehicle = V[Number(form.get("vehicle"))];
  const battery = Number(form.get("battery"));
  const city = form.get("city");
  const remaining = (battery / 100) * vehicle.kwh * 6.5;
  const candidates = S.filter(
    (s) =>
      stationReservable(s) &&
      s.c === vehicle.c &&
      s.loc.toLowerCase().includes(city.toLowerCase()),
  ).sort((a, b) => (a.d ?? Infinity) - (b.d ?? Infinity));
  const rows = candidates.map((s) => [
    esc(s.n),
    s.d === null ? "—" : s.d + " km",
    s.free + " / " + s.tot,
    rangeBadge(s.d, remaining),
    `<a class="chip" href="#details/${s.id}">Station details</a>`,
  ]);
  $("#rescue-results").innerHTML =
    `<p><b>Estimated range: ${remaining.toFixed(1)} km</b> · ${esc(vehicle.n)} at ${battery}%</p>
    ${
      rows.length
        ? tbl(
            [
              "Compatible station",
              "Catalog distance",
              "Free this hour",
              "Estimated reach",
              "",
            ],
            rows,
          )
        : '<div class="card">No operational stations with this connector were found in the selected city.</div>'
    }
    <div class="row" style="margin-top:12px;justify-content:flex-start"><a class="btn p" href="#emergency-book">Find emergency slots</a><a class="btn" href="#roadside">Roadside help</a></div>`;
}

R.rescue = function () {
  return `<h2 style="color:var(--err)">🆘 Emergency Battery Rescue</h2>
    <form class="card frm" style="flex-direction:column;align-items:stretch" data-form="rescue">
      <label>Vehicle<select id="rescue-vehicle" name="vehicle">${V.map((v, i) => `<option value="${i}">${esc(v.n)} (${v.kwh} kWh)</option>`).join("")}</select></label>
      <label>Battery %<input id="rescue-batt" name="battery" type="number" min="0" max="100" value="50" required></label>
      <label>Current city<select id="rescue-city" name="city">${["Hyderabad", "Warangal", "Chennai", "Bangalore"].map((city) => `<option>${city}</option>`).join("")}</select></label>
      <button class="btn p">Find nearest stations</button>
    </form><p class="sim">Estimates use the station catalog. For roadside service, contact your vehicle provider.</p><div id="rescue-results"></div>`;
};

window.resetEmergencyBooking = function () {
  window._emgStep = 1;
  window._emgSt = null;
  window.emergencySlot = null;
  window.emergencyPlate = "";
  window.emergencyMethod = "UPI";
};
window.resetEmergencyBooking();

function selectEmergencyStation(id) {
  window._emgSt = S.find(
    (station) => station.id === id && stationReservable(station),
  );
  window.emergencySlot = null;
  if (window._emgSt) window._emgStep = 2;
  render();
}

function selectEmergencySlot(date, time) {
  window.emergencySlot = { date, time };
  render();
}

function prepareEmergencyBooking() {
  if (!window.emergencySlot) return;
  window._emgStep = 3;
  render();
}

function confirmEmergencyBooking(event) {
  event.preventDefault();
  const form = new FormData(event.target);
  const station = window._emgSt,
    slot = window.emergencySlot;
  if (!station || !slot) return;
  const data = {
    stationId: station.id,
    ...slot,
    connector: station.c,
    paymentMethod: form.get("payment"),
    vehicleNumber: form.get("plate"),
    emergency: true,
  };
  return perform(
    "emergency",
    $("#emergency-confirm"),
    "Reserving…",
    async () => {
      const booking = await api(
        "/api/bookings",
        "POST",
        withRequestId("emergency", data),
      );
      submissionKeys.delete("emergency");
      applyBooking(booking);
      B.done = booking;
      window.resetEmergencyBooking();
      location.hash = "#done";
      toast("Emergency reservation saved.");
    },
    (error) => {
      if (error.status === 409) {
        window.emergencySlot = null;
        window._emgStep = 2;
        retrySlots();
      }
      toast(error.message);
    },
  );
}

R["emergency-book"] = function () {
  const step = window._emgStep;
  const station = window._emgSt;
  const chosen = window.emergencySlot;
  const nextSlots = EVHub.emergencySlots();
  let content;
  if (step === 1) {
    const stations = S.filter(
      (s) =>
        stationReservable(s) &&
        nextSlots.some((slot) => EVHub.isOpen(s.h, slot.time)),
    ).sort((a, b) => (a.d ?? Infinity) - (b.d ?? Infinity));
    content = `<p>Choose a station with operating hours in the next three hours.</p><div class="station-panels">
      ${
        stations
          .map(
            (
              s,
            ) => `<div class="card"><b>${esc(s.n)}</b><p class="mu">${esc(s.loc)} · ${esc(s.c)} · ${s.kw} kW</p>
        <button class="btn p" data-action="emergencyStation" data-id="${s.id}">Select station</button></div>`,
          )
          .join("") ||
        '<div class="card">No operational stations are open in this window.</div>'
      }</div>`;
  } else if (step === 2) {
    const dates = [...new Set(nextSlots.map((slot) => slot.date))];
    const entries = dates.map((date) => slotAvailability(station.id, date));
    const firstIssue = entries.find((entry) => entry.status !== "ready");
    let available = false;
    if (firstIssue) content = slotStatus(firstIssue);
    else {
      const slots = entries
        .flatMap((entry) =>
          entry.data.emergencySlots.map((slot) => ({
            ...slot,
            date: entry.data.date,
          })),
        )
        .filter((slot) => EVHub.slotInstant(slot.date, slot.time) > Date.now());
      available = slots.some(
        (slot) =>
          slot.remaining > 0 &&
          slot.date === chosen?.date &&
          slot.time === chosen?.time,
      );
      content = `<div class="opts">${
        slots
          .map(
            (slot) =>
              renderSlotButton(slot, "emergencySlot", {
                selected: slot.date === chosen?.date && slot.time === chosen?.time,
              }),
          )
          .join("") || "<p>No upcoming emergency slots for this station.</p>"
      }</div>`;
    }
    content = `<div class="card"><h3>${esc(station.n)}</h3>${content}<div class="row" style="margin-top:16px">
      <button class="btn" data-action="resetEmergency">Back</button><button class="btn p" ${available ? "" : "disabled"} data-action="prepareEmergency">Continue</button></div></div>`;
  } else {
    const cost = EVHub.quote(station, null, SES.plan, true);
    content = `<form class="card" data-form="emergency">
      <h3>${esc(station.n)}</h3><p>${esc(chosen.date)} · ${esc(chosen.time)} IST · One hour</p>
      <label>Vehicle registration number<input id="emergency-vehicle-number" name="plate" minlength="3" maxlength="20" required autocomplete="off"
        pattern="[A-Za-z0-9]+(?:[ \\-][A-Za-z0-9]+)*" value="${esc(window.emergencyPlate)}" data-input="emergencyPlate" placeholder="e.g. TS09AB1234"></label>
      <label style="display:block;margin-top:12px">Payment method<select name="payment" data-input="emergencyPayment">${EVHub.paymentMethods.map((method) => `<option ${window.emergencyMethod === method ? "selected" : ""}>${method}</option>`).join("")}</select></label>
      <p class="sim">Simulated checkout · ₹${cost.total} · No money is charged.</p>
      <div class="row"><button type="button" class="btn" data-action="emergencyBack">Back</button><button id="emergency-confirm" class="btn p">Confirm emergency reservation</button></div></form>`;
  }
  return `<h2 style="color:var(--err)">⚡ Emergency Charge</h2><p class="mu">Priority access to upcoming reservation times.</p>${content}`;
};

window.downloadOfflinePass = function (booking) {
  const qr = $("#qr-real canvas")?.toDataURL("image/png");
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
    <title>EV HUB Offline Pass</title><style>body{font-family:system-ui,sans-serif;max-width:30rem;margin:2rem auto;padding:1.5rem;border:3px solid #B6FF5C;border-radius:16px} h1{color:#1e9e4a} .code{letter-spacing:.1em}</style></head><body>
    <h1>EV HUB Offline Pass</h1><h2>${esc(booking.id)}</h2>
    <p><b>Station:</b> ${esc(booking.s)}<br><b>Location:</b> ${esc(booking.location || "—")}</p>
    <p><b>Vehicle registration:</b> ${esc(booking.vehicleNumber || "—")}<br><b>Slot (IST):</b> ${esc(booking.dl)} at ${esc(booking.tm)}</p>
    <p><b>Booking verification code:</b> <span class="code">${esc(booking.verificationCode || booking.id)}</span></p>
    ${qr ? `<img src="${qr}" alt="Booking QR code" width="180" height="180">` : ""}
    <p>Saved snapshot. The station verifies the current reservation status at check-in.</p></body></html>`;
  download(
    html,
    "evhub-pass-" + booking.id + ".html",
    "text/html;charset=utf-8",
  );
};

R.roadside = function () {
  const services = [
    ["🔧", "Tyre Puncture", "tyre repair"],
    ["🔋", "12V Battery Failure", "EV battery roadside assistance"],
    ["🚗", "Vehicle Breakdown", "EV roadside recovery"],
    ["🔌", "Charging Port Malfunction", "EV charging port repair"],
    ["🚨", "Vehicle Cannot Move", "EV flatbed towing"],
  ];
  return `<h2>🛟 EV Roadside Assistance</h2><p>Check your vehicle manufacturer or insurer for roadside assistance coverage.</p>
    <div class="row" style="justify-content:flex-start;margin:16px 0">
      <a class="btn p" style="background:var(--err);color:white" href="tel:112">SOS · Call 112 in India</a>
      <a class="chip" href="https://www.mha.gov.in/emergency-response-support-system-erss" target="_blank" rel="noopener">Emergency response information</a>
    </div><div class="station-panels">${services
      .map(
        ([
          icon,
          title,
          service,
        ]) => `<div class="card" style="text-align:center;padding:24px 16px">
      <div style="font-size:42px" aria-hidden="true">${icon}</div><h3>${title}</h3>
      <a class="btn p" href="https://www.google.com/maps/search/?api=1&amp;query=${encodeURIComponent(service + " near me")}" target="_blank" rel="noopener">Find a local service</a></div>`,
      )
      .join("")}</div>`;
};
