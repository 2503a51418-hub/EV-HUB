/**
 * EV HUB – AI & Smart Features Module
 * Conventions: S=stations[], V=vehicles[], SES=session, toast=toast fn, R=page renderer obj
 * Uses (window.R = window.R||{}) to extend pages; never redefines existing globals.
 */

(function () {
  "use strict";

  // ─────────────────────────────────────────────────────────────────────────────
  // 1. AI EV CHATBOT
  // ─────────────────────────────────────────────────────────────────────────────

  window.chatHistory = [];
  let chatVersion = 0;
  window.resetChat = () => {
    chatVersion++;
    window.chatHistory.length = 0;
    _renderChatMessages();
  };
  window.chatWidgetOpen = false;

  // Knowledge base: key = array of trigger keywords, value = string | function
  window.chatKB = {
    nearest: {
      keys: ["nearest", "find", "close", "station"],
      answer() {
        const sorted = S.filter((s) => s.d !== null)
          .sort((a, b) => a.d - b.d)
          .slice(0, 3);
        if (!sorted.length)
          return "No catalog distances are available. Search the station list by location.";
        return (
          "📍 Nearest stations:\n" +
          sorted
            .map(
              (s, i) =>
                `${i + 1}. ${s.n} (${s.d} km) – ${s.free}/${s.tot} free this hour`,
            )
            .join("\n")
        );
      },
    },
    booking: {
      keys: ["book", "booking", "reserve", "slot"],
      answer:
        "To book: go to Find Stations, click Book Now, follow the 6-step wizard. Need help? Visit #book",
    },
    cancel: {
      keys: ["cancel", "cancellation"],
      answer:
        "To cancel: go to My Bookings, click Cancel on Upcoming bookings. The app shows the simulated refund before you confirm.",
    },
    connector: {
      keys: ["ccs2", "type2", "chademo", "connector"],
      answer() {
        const groups = {};
        S.forEach((s) => {
          (groups[s.c] = groups[s.c] || []).push(s.n);
        });
        return (
          "🔌 Connectors available:\n" +
          Object.entries(groups)
            .map(([c, ns]) => `${c}: ${ns.join(", ")}`)
            .join("\n")
        );
      },
    },
    price: {
      keys: ["price", "cost", "cheap", "rate", "kwh"],
      answer() {
        const cheap = [...S].sort((a, b) => a.p - b.p).slice(0, 3);
        return (
          "💰 Cheapest stations:\n" +
          cheap.map((s, i) => `${i + 1}. ${s.n} – ₹${s.p}/kWh`).join("\n")
        );
      },
    },
    dc: {
      keys: ["dc", "fast", "rapid"],
      answer() {
        const dc = S.filter((s) => s.t === "DC" && s.kw >= 50);
        return (
          "⚡ DC fast chargers (50kW+):\n" +
          dc.map((s) => `• ${s.n} – ${s.kw} kW`).join("\n")
        );
      },
    },
    ac: {
      keys: ["ac", "slow", "overnight"],
      answer() {
        const ac = S.filter((s) => s.t === "AC");
        return (
          "🌙 AC chargers (ideal for overnight):\n" +
          ac.map((s) => `• ${s.n} – ${s.kw} kW`).join("\n")
        );
      },
    },
    emergency: {
      keys: ["emergency", "stranded", "battery", "low", "range"],
      answer:
        "🆘 For a low battery, open Emergency Rescue to estimate range or Emergency Charge to look for a slot.",
    },
    plan: {
      keys: ["plan", "subscription", "discount", "silver", "gold"],
      answer:
        "📋 Basic is free. Silver adds a 10% booking discount and priority queue access. Gold adds a 20% discount, priority access, and full simulated refunds for driver cancellations. Plan billing is simulated.",
    },
    refund: {
      keys: ["refund", "refund policy"],
      answer:
        "💳 For simulated checkout, the standard cancellation policy refunds 100% over 2 hours before the slot, 75% of the amount excluding the booking fee 1–2 hours before, and 50% of that amount within 1 hour.",
    },
    weather: {
      keys: ["weather", "rain", "solar", "sunny"],
      answer:
        "🌤️ Weather-based recommendations:\n• Sunny: Use solar-enhanced stations (11am–2pm optimal).\n• Rainy: Charge in covered bays; expect higher demand—book early.\n• Humid: Prefer climate-controlled indoor stations.",
    },
    queue: {
      keys: ["queue", "wait", "full", "no slot"],
      answer:
        "⏳ Queue management:\n• If a slot is full, join the virtual queue—check My Queue for your position and capacity.\n• Silver and Gold members have priority queue access.",
    },
    roadside: {
      keys: ["roadside", "tyre", "breakdown", "assist"],
      answer:
        "🛠️ Open Roadside Help for service searches and India’s emergency contact.",
    },
    hello: {
      keys: ["hello", "hi", "hey", "help"],
      answer:
        "Hi! I'm EVBot 🤖. I can help with stations, booking, charging, and emergencies. What do you need?",
    },
  };

  window.chatRespond = function (userMsg) {
    if (!userMsg || !userMsg.trim()) return;
    const msg = userMsg.trim().slice(0, 400);
    const lower =
      " " +
      msg
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, " ")
        .trim() +
      " ";
    const version = chatVersion;
    window.chatHistory.push({ role: "user", text: msg });
    if (window.chatHistory.length > 100) window.chatHistory.splice(0, 2);

    // Re-render immediately so user message shows
    _renderChatMessages();

    setTimeout(() => {
      if (version !== chatVersion) return;
      let response =
        "Try asking about booking, refunds, station prices, or connector types.";

      const topics = [
        "cancel",
        "refund",
        "roadside",
        "emergency",
        "queue",
        "plan",
        "price",
        "connector",
        "weather",
        "booking",
        "nearest",
        "dc",
        "ac",
        "hello",
      ];
      for (const key of topics) {
        const entry = window.chatKB[key];
        if (entry.keys.some((kw) => lower.includes(" " + kw + " "))) {
          response =
            typeof entry.answer === "function" ? entry.answer() : entry.answer;
          break;
        }
      }

      window.chatHistory.push({ role: "bot", text: response });
      _renderChatMessages();
    }, 400);
  };

  function _buildChatMessagesHTML() {
    if (!window.chatHistory.length) {
      return '<p style="color:var(--mu);text-align:center;margin-top:20px">👋 Ask EVBot anything about charging, stations, or bookings!</p>';
    }
    return window.chatHistory
      .map((m) => {
        const isBot = m.role === "bot";
        return `<div style="
    display:flex;
    justify-content:${isBot ? "flex-start" : "flex-end"};
    margin-bottom:10px
  ">
    <div style="
      max-width:80%;
      padding:10px 14px;
      border-radius:${isBot ? "4px 16px 16px 16px" : "16px 4px 16px 16px"};
      background:${isBot ? "var(--card)" : "var(--ac)"};
      color:${isBot ? "var(--tx)" : "var(--ink)"};
      white-space:pre-wrap;overflow-wrap:anywhere;
      font-size:14px;
      line-height:1.5;
      border:1px solid var(--line)
    ">${isBot ? "🤖 " : ""}${esc(m.text)}</div>
  </div>`;
      })
      .join("");
  }

  function _renderChatMessages() {
    // Update full-page chatbot if visible
    const pageList = document.getElementById("chat-messages-page");
    if (pageList) {
      pageList.innerHTML = _buildChatMessagesHTML();
      pageList.scrollTop = pageList.scrollHeight;
    }
    // Update widget if open
    const widgetList = document.getElementById("chat-messages-widget");
    if (widgetList) {
      widgetList.innerHTML = _buildChatMessagesHTML();
      widgetList.scrollTop = widgetList.scrollHeight;
    }
  }

  function _chatInputBar(context) {
    return `<form data-form="chat" style="display:flex;gap:8px;padding:12px;border-top:1px solid var(--line);background:var(--card)">
        <input id="chat-input-${context}" name="message" maxlength="400" placeholder="Ask EVBot anything…" aria-label="Chat input"
          style="flex:1;min-width:0;border-radius:12px;padding:10px 12px;background:var(--bg2);color:var(--tx);border:1px solid var(--line);font:inherit">
        <button class="btn p">Send</button></form>`;
  }

  // Full-page chatbot renderer
  window.R = window.R || {};
  window.R.chatbot = function () {
    return `
  <h2>EVBot – AI Assistant</h2>
  <p class="mu">Ask about stations, bookings, pricing and charging.</p>
  <div class="card" style="display:flex;flex-direction:column;height:520px;padding:0;overflow:hidden">
    <div id="chat-messages-page"
      style="flex:1;overflow-y:auto;padding:16px;background:var(--bg2)">
      ${_buildChatMessagesHTML()}
    </div>
    ${_chatInputBar("page")}
  </div>
  <p class="sim" style="margin-top:8px">EVBot gives rule-based answers and uses the loaded station catalog.</p>`;
  };

  // Floating chat widget
  window.initChatbotWidget = function () {
    // Avoid duplicating
    if (document.getElementById("evbot-bubble")) return;

    // Bubble button
    const bubble = document.createElement("button");
    bubble.id = "evbot-bubble";
    bubble.innerHTML = "💬";
    bubble.setAttribute("aria-label", "Open EVBot chat");
    bubble.style.cssText = `
  position:fixed;
  bottom:calc(24px + env(safe-area-inset-bottom,0px));
  right:24px;
  z-index:55;
  width:54px;height:54px;
  border-radius:50%;
  background:linear-gradient(135deg,var(--ac),var(--ac2));
  color:var(--ink);
  font-size:24px;
  border:none;
  box-shadow:0 4px 20px rgba(0,0,0,.35);
  cursor:pointer;
  display:flex;align-items:center;justify-content:center;
  transition:transform .2s;
`;
    bubble.onmouseenter = () => {
      bubble.style.transform = "scale(1.1)";
    };
    bubble.onmouseleave = () => {
      bubble.style.transform = "scale(1)";
    };

    // Widget panel
    const panel = document.createElement("div");
    panel.id = "evbot-panel";
    panel.style.cssText = `
  position:fixed;
  bottom:calc(90px + env(safe-area-inset-bottom,0px));
  right:24px;
  z-index:60;
  width:min(360px,calc(100vw - 48px));
  height:min(500px,calc(100dvh - 110px));
  border-radius:20px;
  border:1px solid var(--line);
  background:var(--bg);
  display:none;
  flex-direction:column;
  overflow:hidden;
  box-shadow:0 8px 40px rgba(0,0,0,.45);
`;
    panel.innerHTML = `
  <div style="
    padding:14px 16px;
    background:linear-gradient(135deg,var(--ac),var(--ac2));
    color:var(--ink);
    font-weight:700;
    display:flex;align-items:center;justify-content:space-between;
  ">
    <span>🤖 EVBot</span>
    <button data-action="chatWidget" aria-label="Close EVBot chat" style="
      background:none;border:none;color:var(--ink);font-size:20px;cursor:pointer;
    ">×</button>
  </div>
  <div id="chat-messages-widget"
    style="flex:1;overflow-y:auto;padding:12px;background:var(--bg2)">
    ${_buildChatMessagesHTML()}
  </div>
  ${_chatInputBar("widget")}
`;

    document.body.appendChild(bubble);
    document.body.appendChild(panel);

    bubble.onclick = () => window.toggleChatWidget();
  };

  window.toggleChatWidget = function () {
    window.chatWidgetOpen = !window.chatWidgetOpen;
    const panel = document.getElementById("evbot-panel");
    if (panel) {
      panel.style.display = window.chatWidgetOpen ? "flex" : "none";
      if (window.chatWidgetOpen) {
        const list = document.getElementById("chat-messages-widget");
        if (list) list.scrollTop = list.scrollHeight;
        setTimeout(() => {
          const inp = document.getElementById("chat-input-widget");
          if (inp) inp.focus();
        }, 50);
      }
    }
  };

  // ─────────────────────────────────────────────────────────────────────────────
  // 2. WEATHER-BASED CHARGING RECOMMENDATIONS
  // ─────────────────────────────────────────────────────────────────────────────

  window.weatherData = {
    Hyderabad: {
      temp: 32,
      condition: "Sunny",
      solar: "High",
      advice:
        "☀️ Great day to charge! Solar stations optimal now. Best time: 11am-2pm.",
      bestTime: "11am–2pm (solar peak)",
    },
    Warangal: {
      temp: 28,
      condition: "Partly Cloudy",
      solar: "Medium",
      advice: "⛅ Good conditions. Any time works well.",
      bestTime: "Any time",
    },
    Chennai: {
      temp: 30,
      condition: "Humid",
      solar: "Low",
      advice: "💧 High humidity. Charge in covered stations.",
      bestTime: "6am–9am (cooler morning)",
    },
    Bangalore: {
      temp: 24,
      condition: "Rainy",
      solar: "Low",
      advice:
        "🌧️ Higher demand today – book early. Best time: 10pm-6am (off-peak).",
      bestTime: "10pm–6am (off-peak)",
    },
  };

  const _conditionEmoji = {
    Sunny: "☀️",
    "Partly Cloudy": "⛅",
    Humid: "💧",
    Rainy: "🌧️",
  };
  const _solarColor = {
    High: "var(--ac)",
    Medium: "var(--warn)",
    Low: "var(--err)",
  };

  window.getWeatherBanner = function (city) {
    const w = window.weatherData[city];
    if (!w) return "";
    const emoji = _conditionEmoji[w.condition] || "🌡️";
    return `
  <div class="card" style="
    margin-bottom:16px;
    border-left:4px solid var(--ac2);
    background:linear-gradient(135deg,var(--card),var(--bg2));
  ">
    <div class="row" style="margin-bottom:6px">
      <span style="font-weight:700">${emoji} ${esc(city)} Weather Preview</span>
      <span class="tag">Example: ${w.condition} · ${w.temp}°C</span>
    </div>
    <p style="margin:4px 0;font-size:14px">${w.advice}</p>
    <div style="display:flex;gap:12px;margin-top:8px;flex-wrap:wrap">
      <span class="tag" style="color:${_solarColor[w.solar]}">☀ Solar: ${w.solar}</span>
      <span class="tag">⏰ Best time: ${w.bestTime}</span>
    </div>
  </div>`;
  };

  // ─────────────────────────────────────────────────────────────────────────────
  // 3. AI PARKING SPACE DETECTION
  // ─────────────────────────────────────────────────────────────────────────────

  window.parkingGrids = window.parkingGrids || {};
  let _parkingInterval = null;

  const _bayStatuses = ["free", "occupied", "reserved", "charging"];
  const _bayStatusColor = {
    free: "var(--ac2)",
    occupied: "var(--err)",
    reserved: "var(--warn)",
    charging: "#4A9EFF",
  };

  window.generateParkingGrid = function (stationId) {
    if (window.parkingGrids[stationId]) return window.parkingGrids[stationId];
    const station = S.find((s) => s.id == stationId);
    if (!station) return [];
    const n = Math.min(station.tot, 12) * 3;
    const bays = [];
    for (let i = 0; i < n; i++) {
      const isEV = i < Math.min(station.tot, 12) * 2; // first 2/3 are EV bays
      const roll = Math.random();
      let status;
      if (isEV) {
        status =
          roll < 0.35
            ? "free"
            : roll < 0.6
              ? "charging"
              : roll < 0.8
                ? "reserved"
                : "occupied";
      } else {
        status = roll < 0.5 ? "free" : "occupied";
      }
      bays.push({
        id: `${stationId}-B${i + 1}`,
        type: isEV ? "EV" : "Regular",
        status,
      });
    }
    window.parkingGrids[stationId] = bays;
    return bays;
  };

  window.renderParkingGrid = function (stationId) {
    const bays = window.generateParkingGrid(stationId);
    if (!bays.length) return '<p class="mu">No parking data available.</p>';

    const evFree = bays.filter(
      (b) => b.type === "EV" && b.status === "free",
    ).length;
    const regFree = bays.filter(
      (b) => b.type === "Regular" && b.status === "free",
    ).length;

    const grid = bays
      .map(
        (b) => `
  <div title="${b.id}: ${b.type} – ${b.status}" style="
    width:38px;height:38px;
    border-radius:6px;
    background:${_bayStatusColor[b.status]};
    opacity:${b.status === "free" ? "1" : "0.75"};
    display:flex;align-items:center;justify-content:center;
    font-size:11px;font-weight:700;color:#fff;
    cursor:default;
    border:2px solid ${b.type === "EV" ? "var(--ac)" : "var(--line)"};
  ">${b.type === "EV" ? "⚡" : "🚗"}</div>
`,
      )
      .join("");

    const legend = Object.entries(_bayStatusColor)
      .map(
        ([s, c]) => `
  <span style="display:inline-flex;align-items:center;gap:5px;font-size:12px">
    <span style="display:inline-block;width:12px;height:12px;border-radius:3px;background:${c}"></span>${s}
  </span>
`,
      )
      .join("");

    return `
  <div>
    <div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:12px">
      ${legend}
      <span class="tag" style="margin-left:auto">Parking detection preview · simulated</span>
    </div>
    <div id="parking-grid-${stationId}" data-parking-grid style="
      display:flex;flex-wrap:wrap;gap:6px;
      padding:12px;background:var(--bg2);border-radius:12px;border:1px solid var(--line)
    ">${grid}</div>
    <p id="parking-count-${stationId}" style="margin:10px 0 0;font-size:14px">
      <strong style="color:var(--ac2)">${evFree} EV bays free</strong> ·
      <strong>${regFree} regular bays free</strong>
    </p>
  </div>`;
  };

  window.startParkingSimulation = function (stationId) {
    window.stopParkingSimulation();
    _parkingInterval = setInterval(() => {
      const bays = window.parkingGrids[stationId];
      if (!bays) return;
      const count = 1 + Math.floor(Math.random() * 2);
      for (let i = 0; i < count; i++) {
        const idx = Math.floor(Math.random() * bays.length);
        bays[idx].status =
          _bayStatuses[Math.floor(Math.random() * _bayStatuses.length)];
      }
      const gridDiv = document.getElementById(`parking-grid-${stationId}`);
      if (gridDiv) {
        const updatedBays = bays
          .map(
            (b) => `
      <div title="${b.id}: ${b.type} – ${b.status}" style="
        width:38px;height:38px;
        border-radius:6px;
        background:${_bayStatusColor[b.status]};
        opacity:${b.status === "free" ? "1" : "0.75"};
        display:flex;align-items:center;justify-content:center;
        font-size:11px;font-weight:700;color:#fff;
        cursor:default;
        border:2px solid ${b.type === "EV" ? "var(--ac)" : "var(--line)"};
      ">${b.type === "EV" ? "⚡" : "🚗"}</div>
    `,
          )
          .join("");
        gridDiv.innerHTML = updatedBays;
        const ev = bays.filter(
          (bay) => bay.type === "EV" && bay.status === "free",
        ).length;
        const regular = bays.filter(
          (bay) => bay.type === "Regular" && bay.status === "free",
        ).length;
        document.getElementById("parking-count-" + stationId).textContent =
          ev + " EV bays free · " + regular + " regular bays free";
      }
    }, 8000);
  };

  window.stopParkingSimulation = function () {
    if (_parkingInterval) {
      clearInterval(_parkingInterval);
      _parkingInterval = null;
    }
  };

  window.reports = [];
  window.fraudAlerts = [];

  window.renderFraudAlerts = function () {
    const rows = window.fraudAlerts.map((alert) => [
      esc(alert.bookingId),
      esc(alert.reason),
      esc(
        new Date(alert.timestamp).toLocaleString("en-IN", {
          timeZone: EVHub.zone,
        }),
      ),
    ]);
    return tbl(["Booking ID", "Reason", "Timestamp (IST)"], rows);
  };

  window.submitReport = function (event) {
    event.preventDefault();
    const fields = new FormData(event.target);
    const station = fields.get("station");
    const values = {
      type: fields.get("type"),
      stationId: station ? Number(station) : null,
      description: fields.get("description").trim(),
      urgency: fields.get("urgency"),
    };
    return perform("report", $("#report-submit"), "Submitting…", async () => {
      const report = await api(
        "/api/reports",
        "POST",
        withRequestId("report", values),
      );
      stateVersion++;
      submissionKeys.delete("report");
      if (!window.reports.some((r) => r.id === report.id))
        window.reports.unshift(report);
      render();
      toast("Report submitted. Reference " + report.id + ".");
    });
  };

  window.resolveReport = function (reportId, button) {
    return perform("report-" + reportId, button, "Saving…", async () => {
      const report = await api(
        "/api/reports/" + encodeURIComponent(reportId),
        "PATCH",
        { resolution: "Issue investigated and resolved by admin." },
      );
      stateVersion++;
      window.reports = window.reports.map((r) =>
        r.id === report.id ? report : r,
      );
      render();
      toast("Report resolved.");
    });
  };

  function reportTable(admin) {
    const headers = admin
      ? [
          "ID",
          "Type",
          "Station",
          "Description",
          "Reported by",
          "Urgency",
          "Status",
          "Resolution",
        ]
      : ["ID", "Type", "Station", "Urgency", "Status", "Resolution"];
    const rows = window.reports.map((report) => {
      const urgency =
        report.urgency === "High"
          ? "var(--err)"
          : report.urgency === "Medium"
            ? "var(--warn)"
            : "var(--ac2)";
      const action =
        admin && report.status === "Open"
          ? `<button class="chip" data-report-id="${esc(report.id)}" data-action="resolveReport">Resolve</button>`
          : esc(report.resolution || "—");
      return [
        esc(report.id),
        esc(report.type),
        esc(report.stationName || "—"),
        ...(admin ? [esc(report.description), esc(report.userId)] : []),
        `<span style="color:${urgency}">${esc(report.urgency)}</span>`,
        esc(report.status),
        action,
      ];
    });
    return tbl(headers, rows);
  }

  window.renderAdminReports = () => reportTable(true);

  R.report = function () {
    const types = [
      "Charger not working",
      "Payment issue",
      "App bug",
      "Booking error",
      "Station closed early",
      "Other",
    ];
    return `<h2>Report a Problem</h2><form class="card frm" style="flex-direction:column;align-items:stretch;gap:14px" data-form="report">
        <label>Problem type<select id="rpt-type" name="type">${types.map((type) => `<option>${type}</option>`).join("")}</select></label>
        <label>Station (optional)<select id="rpt-station" name="station"><option value="">Select station</option>${opt(S)}</select></label>
        <label>Description<textarea id="rpt-desc" name="description" required maxlength="2000" placeholder="Describe the issue in detail…" style="width:100%;min-height:100px;resize:vertical;background:var(--bg2);color:var(--tx);border:1px solid var(--line);border-radius:12px;padding:11px 12px;font:inherit"></textarea></label>
        <fieldset style="border:0;padding:0;margin:0"><legend>Urgency</legend><div class="row" style="justify-content:flex-start">${[
          "Low",
          "Medium",
          "High",
        ]
          .map(
            (value) =>
              `<label style="display:inline-flex;align-items:center;gap:6px"><input type="radio" name="urgency" value="${value}" ${value === "Medium" ? "checked" : ""} style="width:auto;min-width:0;flex:none"> ${value}</label>`,
          )
          .join("")}</div></fieldset>
        <button class="btn p" id="report-submit">Submit Report</button>
      </form><div class="row" style="margin-top:24px"><h3>My Reports</h3>
      <button class="chip" data-action="refresh">Refresh reports</button></div>${reportTable(false)}`;
  };
})();
