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

const TZ = process.env.TZ ?? "Australia/Melbourne";
const localDay = (t) => new Date(t).toLocaleDateString("en-CA", { timeZone: TZ });

// One reading per local day: the mean of that day's weigh-ins, so a day with
// three weigh-ins doesn't count three times (v1.4 R14-02). `n` is how many
// readings the day had. `t` is noon of that day, for trends.
export function dailyMeans(weights) {
  const days = new Map();
  for (const w of weights) {
    const d = localDay(Date.parse(w.measured_at));
    days.set(d, [...(days.get(d) ?? []), w]);
  }
  const mean = (ws, k) => { const v = ws.map((w) => w[k]).filter((x) => x != null).map(Number); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
  return [...days].sort(([a], [b]) => (a < b ? -1 : 1)).map(([date, ws]) => ({
    date, t: Date.parse(date + "T12:00:00Z"), n: ws.length,
    weight_kg: mean(ws, "weight_kg"), fat_ratio: mean(ws, "fat_ratio"), muscle_kg: mean(ws, "muscle_kg"),
  }));
}

function periodTrend(days, key, span, now, unit) {
  const since = now - span * DAY;
  const pts = days.filter((d) => d[key] != null && d.t >= since).map((d) => ({ x: (d.t - since) / DAY, y: d[key] }));
  const t = trend(pts);
  if (!t) return { days: span, n: pts.length, unit, enough: false };
  const change = t.slope * span, margin = 2 * t.se * span;
  return {
    days: span, n: t.n, unit, enough: true, change: r(change, 2), margin: r(margin, 2), reading_sd: r(t.sd, 2),
    verdict: Math.abs(change) <= margin ? "no clear change" : change > 0 ? "rising" : "falling",
  };
}

// Weight averages are rounded to 0.1 kg first and changes are the difference of
// the rounded averages, so every view shows the same numbers.
export function bodyComposition(weights, now = Date.now()) {
  const days = dailyMeans(weights);
  const inDays = (from, to) => days.filter((d) => d.t > now - from * DAY && d.t <= now - to * DAY);
  const avg = (ds) => (ds.length ? r(ds.reduce((a, d) => a + d.weight_kg, 0) / ds.length, 1) : null);
  const last7 = inDays(7, 0), prev7 = inDays(14, 7);
  return {
    weight_7d: { avg: avg(last7), n: last7.length, prev_avg: avg(prev7), prev_n: prev7.length, unit: "kg", counted: "days weighed (daily mean)",
      readings: last7.reduce((a, d) => a + d.n, 0), prev_readings: prev7.reduce((a, d) => a + d.n, 0),
      change: avg(last7) != null && avg(prev7) != null ? r(avg(last7) - avg(prev7), 1) : null },
    fat_30d: periodTrend(days, "fat_ratio", 30, now, "percentage points"),
    muscle_90d: periodTrend(days, "muscle_kg", 90, now, "kg"),
  };
}

// What the numbers mean, in words (feedback v1.3): what changed, what it can and
// can't show, and what would help. Rule-based; weight alone never reads as fat
// gain or loss, and explanations are possibilities, not diagnoses.
export function bodyInterpretation(b) {
  const w = b?.weight_7d, fat = b?.fat_30d, muscle = b?.muscle_90d;
  if (!w || w.avg == null) return { conclusion: "No weigh-ins in the last 7 days.", finding: "No weigh-ins in the last 7 days.", next: "Weigh in to see the trend.", confidence: null };
  const sign = (v) => `${v > 0 ? "+" : v < 0 ? "−" : "±"}${Math.abs(v).toFixed(1)}`;
  const finding = w.change != null && w.prev_n
    ? `${w.avg.toFixed(1)} kg 7-day average, ${sign(w.change)} kg vs the 7 days before (${w.n} and ${w.prev_n} days weighed).`
    : `${w.avg.toFixed(1)} kg 7-day average (${w.n} days weighed; not enough the week before to compare).`;
  const word = (t) => (!t?.enough ? "not enough readings" : t.verdict);
  const composition = `Body fat (30 days): ${word(fat)}. Muscle mass (90 days): ${word(muscle)}. Scale estimates are rough: "no clear change" means no change bigger than their noise, not proof of none.`;
  const clearComp = (fat?.enough && fat.verdict !== "no clear change") || (muscle?.enough && muscle.verdict !== "no clear change");
  const moved = w.change != null && Math.abs(w.change) >= 0.5;
  const conclusion = !moved
    ? "Weight is steady week to week."
    : clearComp
      ? `Weight ${w.change > 0 ? "up" : "down"} and the composition estimates moved too (body fat ${fat.verdict}); read them as a direction, not an amount.`
      : `Weight ${w.change > 0 ? "up" : "down"} ${Math.abs(w.change).toFixed(1)} kg on the week; this alone doesn't show fat ${w.change > 0 ? "gain" : "loss"}.`;
  const meaning = moved && !clearComp ? "Week-to-week weight moves with water, glycogen, food in the gut, salt, training and measurement timing." : null;
  const next = !moved ? "Nothing to act on." : "Watch the 7-day average for another week or two before reading anything into it.";
  return { conclusion, finding, composition, meaning, next, confidence: clearComp ? "moderate" : "low" };
}
