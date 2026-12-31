(function () {
  const zone = "Asia/Kolkata";
  const localClock = new Intl.DateTimeFormat("en-GB", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const displayDate = new Intl.DateTimeFormat("en-IN", {
    timeZone: zone,
    weekday: "short",
    day: "numeric",
    month: "short",
  });
  const hour = 3600000;
  const times = Array.from(
    { length: 12 },
    (_, i) => String(i + 8).padStart(2, "0") + ":00",
  );
  const connectors = ["CCS2", "Type 2", "CHAdeMO"];
  const paymentMethods = ["UPI", "Card", "Net banking", "Wallet"];
  const discounts = { basic: 0, silver: 10, gold: 20 };

  function stationClock(now = Date.now()) {
    const parts = Object.fromEntries(
      localClock.formatToParts(now).map(({ type, value }) => [type, value]),
    );
    return {
      date: parts.year + "-" + parts.month + "-" + parts.day,
      time: parts.hour + ":" + parts.minute,
    };
  }

  function slotInstant(date, time = "00:00") {
    return Date.parse(date + "T" + time + ":00+05:30");
  }

  function bookingDates(now = Date.now()) {
    const start = slotInstant(stationClock(now).date);
    return Array.from({ length: 7 }, (_, days) => {
      const instant = start + days * 24 * hour;
      return {
        date: stationClock(instant).date,
        label: displayDate.format(instant),
      };
    });
  }

  function emergencySlots(now = Date.now()) {
    const { time } = stationClock(now);
    const first = now - Number(time.slice(3)) * 60000 - (now % 60000) + hour;
    return Array.from({ length: 3 }, (_, i) => stationClock(first + i * hour));
  }

  function isOpen(hours, time) {
    if (hours === "24/7") return true;
    const match =
      /^(1[0-2]|[1-9])(am|pm)\s*[-–]\s*(1[0-2]|[1-9])(am|pm)$/i.exec(hours);
    if (!match) return false;
    const toHour = (h, period) =>
      (Number(h) % 12) + (period.toLowerCase() === "pm" ? 12 : 0);
    const start = toHour(match[1], match[2]);
    const end = toHour(match[3], match[4]);
    const slot = Number(time.slice(0, 2));
    return start < end
      ? slot >= start && slot < end
      : start > end && (slot >= start || slot < end);
  }

  function quote(station, vehicleKwh, plan, emergency = false) {
    const energy = emergency
      ? station.kw
      : Math.min(vehicleKwh * 0.6, station.kw);
    const charge = energy * station.p;
    const fee = emergency ? 0 : 29;
    const tax = emergency ? 0 : (charge + fee) * 0.18;
    const discountPct = emergency ? 0 : discounts[plan] || 0;
    const discount = Math.round(((charge + fee + tax) * discountPct) / 100);
    return {
      energy,
      charge,
      fee,
      tax,
      discount,
      discountPct,
      total: Math.max(0, Math.round(charge + fee + tax - discount)),
    };
  }

  function refund(booking, role, now = Date.now()) {
    const hoursBefore = booking.date
      ? (slotInstant(booking.date, booking.tm) - now) / hour
      : null;
    const credit = Math.max(0, Number(booking.shiftCredit) || 0);
    const amount = Math.max(0, (Number(booking.amt) || 0) - credit);
    const fee = Math.min(
      amount,
      Math.max(0, (Number(booking.platformFee ?? 29) || 0) - credit),
    );
    const fullRefund =
      role === "admin" ||
      booking.plan === "gold" ||
      hoursBefore === null ||
      hoursBefore > 2;
    const refundPct = fullRefund ? 100 : hoursBefore >= 1 ? 75 : 50;
    return {
      refundPct,
      platformFeeRefunded: fullRefund,
      platformFee: fee,
      refundAmount:
        Math.round(((amount - fee) * refundPct) / 100) + (fullRefund ? fee : 0),
      compensation: role === "admin" ? 50 : 0,
    };
  }

  const helpers = {
    zone,
    hour,
    times,
    connectors,
    paymentMethods,
    discounts,
    stationClock,
    slotInstant,
    bookingDates,
    emergencySlots,
    isOpen,
    quote,
    refund,
  };
  if (typeof module === "object" && module.exports) module.exports = helpers;
  else window.EVHub = helpers;
})();
