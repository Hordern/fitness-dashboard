// Body composition from the Withings weigh-ins: a 7-day weight average, the
// 30-day body-fat trend and the 90-day muscle-mass trend. Single readings
// swing with water and food, so trends are fitted lines with their
// uncertainty. A change smaller than its uncertainty is called "no clear
// change", never a gain or a loss.

const DAY = 86_400_000;

// Least-squares slope (units per day) and its standard error.
export function trend(points) {
  const n = points.length;
  if (n < 5) return null;
  const mx = points.reduce((a, p) => a + p.x, 0) / n, my = points.reduce((a, p) => a + p.y, 0) / n;
  const sxx = points.reduce((a, p) => a + (p.x - mx) ** 2, 0);
  if (!sxx) return null;
  const slope = points.reduce((a, p) => a + (p.x - mx) * (p.y - my), 0) / sxx;
  const resid = points.map((p) => p.y - (my + slope * (p.x - mx)));
  const sd = Math.sqrt(resid.reduce((a, r) => a + r * r, 0) / Math.max(1, n - 2));
  return { slope, se: sd / Math.sqrt(sxx), sd, n };
}

const r = (v, dp = 1) => Math.round(v * 10 ** dp) / 10 ** dp;

function periodTrend(weights, key, days, now, scale = 1) {
  const since = now - days * DAY;
  const pts = weights.filter((w) => w[key] != null && Date.parse(w.measured_at) >= since)
    .map((w) => ({ x: (Date.parse(w.measured_at) - since) / DAY, y: Number(w[key]) * scale }));
  const t = trend(pts);
  if (!t) return { days, n: pts.length, enough: false };
  const change = t.slope * days, margin = 2 * t.se * days;
  return {
    days, n: t.n, enough: true, change: r(change, 2), margin: r(margin, 2), reading_sd: r(t.sd, 2),
    verdict: Math.abs(change) <= margin ? "no clear change" : change > 0 ? "rising" : "falling",
  };
}

export function bodyComposition(weights, now = Date.now()) {
  const inDays = (from, to) => weights.filter((w) => { const t = Date.parse(w.measured_at); return t > now - from * DAY && t <= now - to * DAY; });
  const avg = (ws) => (ws.length ? r(ws.reduce((a, w) => a + Number(w.weight_kg), 0) / ws.length, 2) : null);
  const last7 = inDays(7, 0), prev7 = inDays(14, 7);
  return {
    weight_7d: { avg: avg(last7), n: last7.length, prev_avg: avg(prev7), prev_n: prev7.length,
      change: avg(last7) != null && avg(prev7) != null ? r(avg(last7) - avg(prev7), 2) : null },
    fat_30d: periodTrend(weights, "fat_ratio", 30, now),       // percentage points
    muscle_90d: periodTrend(weights, "muscle_kg", 90, now),    // kg
  };
}
