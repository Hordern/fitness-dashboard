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

// What the numbers mean, in words (feedback v1.3): what changed, what it can and
// can't show, and what would help. Rule-based; weight alone never reads as fat
// gain or loss, and explanations are possibilities, not diagnoses.
export function bodyInterpretation(b) {
  const w = b?.weight_7d, fat = b?.fat_30d, muscle = b?.muscle_90d;
  if (!w || w.avg == null) return { finding: "No weigh-ins in the last 7 days.", next: "Weigh in to see the trend." };
  const sign = (v) => `${v > 0 ? "+" : v < 0 ? "−" : "±"}${Math.abs(v).toFixed(1)}`;
  const change = w.change != null && w.prev_n
    ? `${w.avg.toFixed(1)} kg 7-day average, ${sign(w.change)} kg vs the 7 days before (${w.n} and ${w.prev_n} weigh-ins).`
    : `${w.avg.toFixed(1)} kg 7-day average (${w.n} weigh-ins; not enough the week before to compare).`;
  const word = (t) => (!t?.enough ? "not enough readings" : t.verdict);
  const comp = `Body fat (30 days): ${word(fat)}. Muscle mass (90 days): ${word(muscle)}.`;
  const clearComp = (fat?.enough && fat.verdict !== "no clear change") || (muscle?.enough && muscle.verdict !== "no clear change");
  const moved = w.change != null && Math.abs(w.change) >= 0.5;
  const meaning = !moved
    ? "Weight is steady week to week."
    : clearComp
      ? `The composition trends moved too (body fat ${fat.verdict}, muscle ${muscle?.enough ? muscle.verdict : "unclear"}); scale estimates of composition are rough, so read them as a direction, not an amount.`
      : `With no clear body-fat or muscle change, this doesn't show fat ${w.change > 0 ? "gain" : "loss"}. Week-to-week weight moves with water, glycogen, food in the gut, salt, training and measurement timing.`;
  const next = !moved ? "Nothing to act on." : "Watch the 7-day average for another week or two before reading anything into it.";
  return { finding: change, composition: comp, meaning, next, confidence: clearComp ? "moderate" : "low" };
}

