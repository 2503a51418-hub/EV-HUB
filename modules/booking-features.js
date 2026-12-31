"use strict";

let compareSort = "p",
  compareDirection = "ascending",
  compareFilter = "All";
window.queue = [];
window.shiftTarget = null;

function sortComparison(column) {
  compareDirection =
    compareSort === column && compareDirection === "ascending"
      ? "descending"
      : "ascending";
  compareSort = column;
  render();
}

R.compare = function (heading = "h2") {
  const stations = S.filter(
    (s) =>
      compareFilter === "All" || s.c === compareFilter || s.t === compareFilter,
  ).sort((a, b) => {
    const left = a[compareSort] ?? "",
      right = b[compareSort] ?? "";
    const order =
      typeof left === "number" && typeof right === "number"
        ? left - right
        : String(left).localeCompare(right);
    return compareDirection === "ascending" ? order : -order;
  });
  const prices = stations.map((s) => s.p);
  const min = Math.min(...prices),
    max = Math.max(...prices);
  const columns = [
    ["n", "Station"],
    ["loc", "Location"],
    ["t", "Type"],
    ["kw", "kW"],
    ["c", "Connector"],
    ["p", "₹/kWh"],
    ["free", "Free this hour"],
    ["r", "Rating"],
    ["h", "Hours"],
  ];
  const headers = columns
    .map(
      ([key, label]) =>
        `<th scope="col" aria-sort="${key === compareSort ? compareDirection : "none"}"><button class="chip" data-action="compareSort" data-value="${key}">${label} ${key === compareSort ? (compareDirection === "ascending" ? "▲" : "▼") : "⇅"}</button></th>`,
    )
    .join("");
  const rows = stations
    .map((s) => {
      const highlight =
        min !== max && s.p === min
          ? "rgba(182,255,92,.13)"
          : min !== max && s.p === max
            ? "rgba(255,92,92,.13)"
            : "";
      return `<tr style="background:${highlight}">
      <td><a class="chip" href="#details/${s.id}">${esc(s.n)}</a></td><td>${esc(s.loc)}</td><td>${esc(s.t)}</td>
      <td>${s.kw}</td><td>${esc(s.c)}</td><td>₹${s.p}</td><td>${s.free}</td><td>${s.r === null ? "—" : "★ " + s.r}</td><td>${esc(s.h)}</td></tr>`;
    })
    .join("");
  return `<${heading} id="price-comparison-title">Price Comparison</${heading}><div class="filters" role="group" aria-label="Filter stations">${[
    "All",
    ...EVHub.connectors,
    "AC",
    "DC",
  ]
    .map(
      (filter) =>
        `<button class="chip ${compareFilter === filter ? "on" : ""}" aria-pressed="${compareFilter === filter}" data-action="compareFilter" data-value="${filter}">${filter}</button>`,
    )
    .join("")}</div>
    <div class="card comparison-table"><table aria-labelledby="price-comparison-title"><thead><tr>${headers}</tr></thead><tbody>${rows || '<tr><td colspan="9">No stations match this filter.</td></tr>'}</tbody></table></div>
    <p class="sim">Green highlights the lowest price. Red highlights the highest.</p>`;
};

window.generateQR = function (containerId, payload) {
  const element = document.getElementById(containerId);
  if (!element) return;
  element.textContent = "Loading booking QR…";
  ensureQRLibrary()
    .then(() => {
      if (!element.isConnected) return;
      element.textContent = "";
      new QRCode(element, {
        text: payload,
        width: 180,
        height: 180,
        colorDark: "#0a1a0f",
        colorLight: "#ffffff",
        correctLevel: QRCode.CorrectLevel.M,
      });
    })
    .catch(() => {
      if (element.isConnected)
        element.textContent =
          "QR unavailable. Use the verification code below.";
    });
};

const PLANS = [
  { id: "basic", name: "Basic", price: 0 },
  { id: "silver", name: "Silver", price: 299 },
  { id: "gold", name: "Gold", price: 599 },
];

function subscribePlan(plan, button) {
  if (!SES) {
    loginDestination = "#plans";
    LR = "user";
    MODE = "in";
    location.hash = "#login";
    return;
  }
  return perform("plan", button, "Saving…", async () => {
    SES = await api("/api/profile/plan", "PATCH", { plan });
    stateVersion++;
    render();
    toast("Plan updated.");
  });
}

R.plans = function () {
  const cards = PLANS.map((plan) => {
    const current = SES?.role === "user" && SES.plan === plan.id;
    const discount = EVHub.discounts[plan.id];
    const premium = plan.id !== "basic";
    const freeCancellation = plan.id === "gold";
    const benefits = [
      [discount > 0, discount ? `${discount}% booking discount` : "No discount"],
      [premium, premium ? "Priority queue" : "Standard queue"],
      [
        freeCancellation,
        freeCancellation ? "Free cancellation" : "Late cancellation fee applies",
      ],
      [
        true,
        premium
          ? "High-speed internet with Wi-Fi credentials"
          : "Free internet with Wi-Fi credentials",
      ],
    ];
    const action = current
      ? '<button class="btn" disabled>Current plan</button>'
      : SES?.role === "admin"
        ? ""
        : `<button class="btn p" data-action="plan" data-value="${plan.id}">Subscribe</button>`;
    return `<article class="card plan-card${current ? " plan-card-current" : ""}">
      <h3>${plan.name}${current ? '<span class="plan-current">Current</span>' : ""}</h3>
      <p class="plan-price">${plan.price ? `₹${plan.price}<small>/mo</small>` : "Free"}</p>
      <ul class="plan-benefits">${benefits
        .map(
          ([included, label]) =>
            `<li><span aria-hidden="true">${included ? "✓" : "×"}</span><span>${label}</span></li>`,
        )
        .join("")}</ul>
      ${action}
    </article>`;
  });
  return `<h2>Subscription Plans</h2><div class="station-panels">${cards.join("")}</div>
    <p class="sim">Plan billing and Wi-Fi credentials are simulated. Discounts apply to regular bookings.</p>`;
};

function rangeBadge(distance, remaining) {
  if (distance === null) return '<span class="mu">Distance unavailable</span>';
  if (remaining >= distance + 15)
    return '<span style="color:var(--ac2)">Within estimated range</span>';
  if (remaining >= distance)
    return '<span style="color:var(--warn)">Limited range buffer</span>';
  return '<span style="color:var(--err)">Out of estimated range</span>';
}

function calcRange(event) {
  event.preventDefault();
  const fields = new FormData(event.target);
  const vehicle = V[Number(fields.get("vehicle"))];
  const battery = Number(fields.get("battery"));
  const destination = Number(fields.get("destination"));
  const remaining = (battery / 100) * vehicle.kwh * 6.5;
  const rows = S.filter((s) => s.c === vehicle.c).map((s) => [
    esc(s.n),
    s.d === null ? "—" : s.d + " km",
    rangeBadge(s.d, remaining),
  ]);
  $("#range-output").innerHTML =
    `<div class="card" style="margin-bottom:16px"><b>${esc(vehicle.n)} · about ${remaining.toFixed(0)} km remaining</b>
    ${destination ? `<p class="mu">Destination (${destination} km) · ${remaining >= destination ? "within range" : "out of range"}</p>` : ""}</div>
    ${rows.length ? tbl(["Compatible station", "Catalog distance", "Range estimate"], rows) : '<p class="mu">No compatible stations are available in the catalog.</p>'}
    ${window.renderRecommendations(vehicle, remaining)}`;
}

R.range = function () {
  return `<h2>Range Calculator</h2><form class="card" style="max-width:580px;display:grid;gap:14px" data-form="range">
    <label>Vehicle<select id="range-vehicle" name="vehicle">${V.map((v, i) => `<option value="${i}">${esc(v.n)} (${v.kwh} kWh)</option>`).join("")}</select></label>
    <label>Battery level <span id="range-batt-lbl">80</span>%<input type="range" id="range-batt" name="battery" min="0" max="100" value="80" style="width:100%;accent-color:var(--ac)" data-input="rangeBattery"></label>
    <label>Destination distance (km, optional)<input type="number" id="range-dest" name="destination" min="0" max="10000" step="0.1" placeholder="e.g. 45"></label>
    <button class="btn p">Calculate range</button></form>
    <p class="sim">Range is estimated at 6.5 km/kWh. Station distances come from the catalog.</p><div id="range-output"></div>`;
};

function queueChange(stationId, join, button) {
  if (!SES) {
    loginDestination = location.hash || "#stations";
    LR = "user";
    MODE = "in";
    location.hash = "#login";
    return;
  }
  return perform("queue-" + stationId, button, "Saving…", async () => {
    window.queue = await api(
      "/api/stations/" + stationId + "/queue",
      join ? "POST" : "DELETE",
      join ? {} : undefined,
    );
    stateVersion++;
    const entry = window.queue.find((q) => q.stationId === stationId);
    toast(
      entry
        ? "Joined queue at position " + entry.position + "."
        : "Left queue.",
    );
    render();
  });
}

window.getQueueButton = function (station) {
  if (station.st !== "Active" || SES?.role === "admin") return "";
  const joined = window.queue.some((entry) => entry.stationId === station.id);
  return `<button class="btn" data-action="queue" data-id="${station.id}" data-join="${!joined}">${joined ? "Leave Queue" : "Join Queue"}</button>`;
};

R.queue = function () {
  const rows = window.queue.map((entry) => {
    const station = S.find((s) => s.id === entry.stationId);
    return [
      esc(entry.stationName),
      "#" + entry.position,
      station?.free ? station.free + " free" : "Waiting",
      `<button class="chip" data-action="queue" data-id="${entry.stationId}" data-join="false">Leave Queue</button>`,
    ];
  });
  return (
    '<h2>My Queue</h2><p class="mu">Join the queue from a station card. Book an available slot to reserve a charger.</p>' +
    tbl(["Station", "Position", "Capacity this hour", ""], rows)
  );
};

window.shiftSlot = function (id) {
  window.shiftTarget = id;
  render();
};

window.renderShift = function (booking) {
  const entry = slotAvailability(booking.sId, booking.date);
  const slots =
    booking.bookingType === "Emergency"
      ? entry.data?.emergencySlots
      : entry.data?.slots;
  const timeButtons =
    entry.status === "ready"
      ? `<div class="opts">${
          slots
            .filter(
              (slot) =>
                slot.time === booking.tm ||
                EVHub.slotInstant(booking.date, slot.time) > Date.now(),
            )
            .map(
              (slot) =>
                renderSlotButton(slot, "shiftTime", {
                  current: slot.time === booking.tm,
                  bookingId: booking.id,
                }),
            )
            .join("") || "<p>No future slots for this date.</p>"
        }</div>`
      : slotStatus(entry);
  return `<h2>Shift booking</h2><div class="card" style="max-width:640px"><p>${esc(booking.s)} · ${esc(booking.dl)} IST</p><p class="mu">Move your reservation to a free time on the same day. The first move credits the simulated booking fee.</p>${timeButtons}
    <button class="btn" style="margin-top:16px" data-action="closeShift">Back to bookings</button></div>`;
};
