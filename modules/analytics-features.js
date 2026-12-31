"use strict";

window.autoCancelConfig = { gracePeriodMinutes: 15, waivePlatformFee: true };

function recentMonths() {
  const [year, month] = EVHub.stationClock().date.split("-").map(Number);
  return Array.from({ length: 6 }, (_, i) => {
    const date = new Date(Date.UTC(year, month - 6 + i, 1));
    return {
      key: date.toISOString().slice(0, 7),
      name: date.toLocaleString("en-IN", { month: "short", timeZone: "UTC" }),
    };
  });
}

window.renderBookingAnalytics = function (admin = false) {
  const months = recentMonths();
  const active = my.filter((b) => !isCancelledBooking(b));
  const byMonth = new Map(
    months.map(({ key }) => [key, { kwh: 0, amount: 0, count: 0 }]),
  );
  const hours = new Map();
  for (const b of active) {
    const month = byMonth.get((b.date || b.createdAt || "").slice(0, 7));
    if (month) {
      month.kwh += b.kwh;
      month.amount += b.amt;
      month.count++;
    }
    if (/^\d{2}:\d{2}$/.test(b.tm || "")) {
      const hour = b.tm.slice(0, 2) + ":00";
      hours.set(hour, (hours.get(hour) || 0) + 1);
    }
  }
  const labels = months.map((month) => month.name);
  const totals = [...byMonth.values()];
  const peak = [...hours.entries()].sort(
    (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
  )[0];
  const heading = admin ? "" : "<h2>⚡ Electricity Consumption Analytics</h2>";
  return `${heading}<p class="mu">Six months of booking records. Energy and amounts are estimates from reservations.</p>
    <div class="charts">${bars(
      "Estimated energy (kWh)",
      totals.map((m) => m.kwh),
      labels,
    )}${bars(
      "Simulated booking value (₹)",
      totals.map((m) => m.amount),
      labels,
    )}
      ${
        admin
          ? bars(
              "Monthly bookings",
              totals.map((m) => m.count),
              labels,
            )
          : ""
      }</div>
    <div class="stats"><div class="card"><b>${totals.reduce((sum, m) => sum + m.kwh, 0).toFixed(1)} kWh</b><span class="mu">Estimated energy</span></div>
      <div class="card"><b>₹${totals.reduce((sum, m) => sum + m.amount, 0).toLocaleString("en-IN")}</b><span class="mu">Six-month simulated value</span></div>
      <div class="card"><b>${peak ? peak[0] + " IST" : "—"}</b><span class="mu">Most-booked hour</span></div></div>
    ${admin ? "" : '<button class="btn p" data-action="csv">⬇ Export CSV</button>'}`;
};
R.analytics = () => window.renderBookingAnalytics();

function exportAnalyticsCSV() {
  const csvCell = (value) => {
    let text = String(value ?? "");
    if (/^[\s]*[=+@-]|^[\t\r\n]/.test(text)) text = "'" + text;
    return '"' + text.replace(/"/g, '""') + '"';
  };
  const rows = [
    [
      "Booking ID",
      "Station",
      "Vehicle number",
      "Date",
      "Time (IST)",
      "Estimated kWh",
      "Simulated amount (INR)",
      "Status",
    ],
  ];
  for (const b of my)
    rows.push([
      b.id,
      b.s,
      b.vehicleNumber,
      b.date || b.d,
      b.tm,
      b.kwh,
      b.amt,
      b.st,
    ]);
  download(
    rows.map((row) => row.map(csvCell).join(",")).join("\r\n"),
    "ev-hub-analytics.csv",
    "text/csv;charset=utf-8",
  );
}

window.renderAutoCancelConfig = function () {
  const config = window.autoCancelConfig;
  return `<form class="card" style="max-width:420px;display:grid;gap:14px" data-form="policy">
    <h3 style="margin:0">No-show policy</h3><label>Grace period after the slot starts<select id="acd-grace" name="grace">
      ${[10, 15, 20, 30].map((minutes) => `<option value="${minutes}" ${config.gracePeriodMinutes === minutes ? "selected" : ""}>${minutes} minutes</option>`).join("")}
    </select></label>
    <label style="display:flex;gap:8px;align-items:center"><input id="acd-waive" name="waive" type="checkbox" ${config.waivePlatformFee ? "checked" : ""} style="width:auto"> Waive the booking fee on automatic cancellation</label>
    <button class="btn p">Save config</button></form>`;
};

function saveAutoCancelConfig(event) {
  event.preventDefault();
  const form = event.target;
  return perform(
    "policy",
    form.querySelector("button"),
    "Saving…",
    async () => {
      window.autoCancelConfig = await api("/api/booking-policy", "PATCH", {
        gracePeriodMinutes: Number(form.elements.grace.value),
        waivePlatformFee: form.elements.waive.checked,
      });
      render();
      toast("Booking policy saved.");
    },
  );
}

window.showCancelModal = function (id) {
  const booking = my.find((b) => b.id === id);
  if (!booking || booking.st !== "Upcoming" || $("#cancel-modal-overlay"))
    return;
  const refund = EVHub.refund(booking, SES.role);
  const dialog = document.createElement("dialog");
  dialog.id = "cancel-modal-overlay";
  dialog.setAttribute("aria-labelledby", "cancel-modal-heading");
  dialog.className = "card";
  dialog.style.cssText =
    "width:min(92vw,480px);color:var(--tx);border:1px solid var(--line);border-radius:18px";
  dialog.innerHTML = `<h3 id="cancel-modal-heading">Cancel booking?</h3><p>${esc(booking.s)} · ${esc(booking.dl)} ${esc(booking.tm)} IST</p>
    <p class="mu">Estimated simulated refund: <b>₹${refund.refundAmount}</b>. Booking fee ${refund.platformFeeRefunded ? "included" : "retained"}.
      ${refund.compensation ? "Simulated credit: ₹" + refund.compensation + "." : ""}</p>
    <div class="row"><button class="btn" data-action="closeDialog" autofocus>Keep booking</button>
    <button class="btn p" data-id="${esc(id)}" data-action="confirmCancel">Confirm cancellation</button></div>`;
  dialog.addEventListener("close", () => dialog.remove(), { once: true });
  document.body.append(dialog);
  dialog.showModal();
};

window.getCancellationPolicyHTML = function () {
  return `<details class="card" style="margin-top:12px"><summary>Cancellation and refund policy</summary>
    <p class="mu">Standard simulated refunds are 100% more than two hours before the slot, 75% of the amount excluding the booking fee one to two hours before, and 50% of that amount within one hour. The Gold plan offers a full simulated refund. Moving a reservation has no extra fee.</p></details>`;
};

window.renderRecommendations = function (vehicle, remaining) {
  const stations = S.filter(
    (s) =>
      stationReservable(s) &&
      s.c === vehicle.c &&
      s.d !== null &&
      s.d <= remaining,
  )
    .map((station) => ({
      station,
      score: station.free * 10 + station.kw * 0.3 - station.p - station.d * 2,
    }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 3);
  if (!stations.length) return "";
  return `<h3 style="margin-top:16px">Recommended stations</h3><div class="station-panels">
    ${stations
      .map(
        ({ station }) => `<div class="card"><b>${esc(station.n)}</b>
      <p class="mu">${station.d} km in catalog · ${station.kw} kW · ₹${station.p}/kWh</p>
      <a class="chip" href="#details/${station.id}">View station</a></div>`,
      )
      .join("")}</div>`;
};

window.renderSubscriptionAnalytics = function () {
  const counts = PLANS.map(
    (plan) =>
      U.filter((account) => account.role === "user" && account.plan === plan.id)
        .length,
  );
  const value = PLANS.reduce(
    (sum, plan, index) => sum + plan.price * counts[index],
    0,
  );
  return `<div class="stats"><div class="card"><b>${counts.reduce((sum, count) => sum + count, 0)}</b><span class="mu">Driver accounts</span></div>
    <div class="card"><b>₹${value.toLocaleString("en-IN")}</b><span class="mu">Simulated monthly plan value</span></div></div>
    ${bars(
      "Plan distribution",
      counts,
      PLANS.map((plan) => plan.name),
    )}
    ${tbl(
      ["Plan", "Drivers", "Simulated monthly price"],
      PLANS.map((plan, index) => [plan.name, counts[index], "₹" + plan.price]),
    )}`;
};
