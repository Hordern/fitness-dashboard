// Insights board (top of the page): twelve "so what?" answers from
// src/insights/board.js, each a verdict in words, one small visual and, on
// demand, how it was worked out. Loaded before app.js; uses its helpers
// (esc, $, label, fmtShort) at call time.

const TONE = { ok: "--ok", warn: "--warn", attention: "--attention", info: "--info" };
const toneVar = (t) => `var(${TONE[t] ?? "--info"})`;
const sgn = (v, dp = 1) => `${v > 0 ? "+" : v < 0 ? "−" : "±"}${Math.abs(v).toFixed(dp)}`;

// A card: label, the verdict as the first thing read, a visual, then the method.
function insightCard(id, title, icon, color, x, visual = "", extra = "") {
  const verdict = x?.summary ?? "No data yet.";
  return `<article class="card insight" id="${id}" style="--tone: ${toneVar(x?.tone)}">
    <div class="card-head">${label(title, icon, color)}${extra}</div>
    <p class="verdict">${esc(verdict)}</p>
    ${x?.enough === false ? "" : visual}
    ${x?.method ? `<details class="how"><summary>How this is worked out</summary><p>${esc(x.method)}</p></details>` : ""}
  </article>`;
}

// ---------- Visuals ----------

// Weight since the cut started: daily weights as dots, the target corridor
// (0.4–0.5 kg a week from the starting average) shaded, and the projection at
// the current trend dashed for 8 weeks ahead.
function weightCorridor(c, p, w = 560, h = 190) {
  const pts = (c.series ?? []).map((s) => ({ t: Date.parse(s.date + "T12:00:00Z"), kg: s.kg }));
  if (pts.length < 3) return "";
  const start = Date.parse(c.target.start + "T12:00:00Z"), WEEK = 7 * 86_400_000;
  const startKg = c.since_start?.start_avg ?? c.baseline_kg ?? pts.find((x) => x.t >= start)?.kg ?? pts[0].kg;
  const last = pts.at(-1), end = Math.max(last.t, start) + 8 * WEEK;
  const [slow, fast] = c.target.loss_per_week;
  const band = (t) => [startKg - ((t - start) / WEEK) * fast, startKg - ((t - start) / WEEK) * slow];
  const proj = p?.enough && p.current?.in_8_weeks != null ? [{ t: last.t, kg: p.from }, { t: end, kg: p.current.in_8_weeks }] : [];
  const kgs = [...pts.map((x) => x.kg), ...band(end), ...proj.map((x) => x.kg), c.target.target_kg].filter((v) => v != null);
  const lo = Math.floor(Math.min(...kgs) - 0.5), hi = Math.ceil(Math.max(...kgs) + 0.5);
  const t0 = pts[0].t, L = 34, R = 8, T = 8, Bm = 22;
  const x = (t) => L + ((t - t0) / (end - t0)) * (w - L - R), y = (kg) => T + ((hi - kg) / (hi - lo)) * (h - T - Bm);
  const bandPath = `M${x(start)},${y(band(start)[1])} L${x(end)},${y(band(end)[1])} L${x(end)},${y(band(end)[0])} L${x(start)},${y(band(start)[0])} Z`;
  const ticks = []; for (let k = lo; k <= hi; k += Math.max(1, Math.round((hi - lo) / 4))) ticks.push(k);
  const months = []; for (let t = t0; t <= end; t += 14 * 86_400_000) months.push(t);
  // 7-day rolling mean, drawn once 3 days are weighed.
  const roll = pts.map((p0, i) => { const win = pts.filter((q) => q.t <= p0.t && q.t > p0.t - 7 * 86_400_000); return win.length >= 3 ? { t: p0.t, kg: win.reduce((a, q) => a + q.kg, 0) / win.length } : null; }).filter(Boolean);
  return `<svg class="chart-svg" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(`Weight since ${c.target.start}, against a ${slow} to ${fast} kg a week loss corridor`)}">
    ${ticks.map((k) => `<line x1="${L}" x2="${w - R}" y1="${y(k)}" y2="${y(k)}" class="grid"/><text x="${L - 6}" y="${y(k) + 4}" text-anchor="end" class="axis">${k}</text>`).join("")}
    ${months.map((t) => `<text x="${x(t)}" y="${h - 6}" text-anchor="middle" class="axis">${esc(fmtShort(new Date(t).toISOString().slice(0, 10)))}</text>`).join("")}
    <path d="${bandPath}" class="corridor"/>
    <line x1="${x(start)}" x2="${x(start)}" y1="${T}" y2="${h - Bm}" class="marker"/>
    <text x="${x(start) + 4}" y="${T + 10}" class="axis">cut starts</text>
    ${c.target.target_kg != null ? `<line x1="${L}" x2="${w - R}" y1="${y(c.target.target_kg)}" y2="${y(c.target.target_kg)}" class="target"/><text x="${w - R}" y="${y(c.target.target_kg) - 4}" text-anchor="end" class="axis">target ${c.target.target_kg} kg</text>` : ""}
    ${pts.map((q) => `<circle cx="${x(q.t).toFixed(1)}" cy="${y(q.kg).toFixed(1)}" r="2.6" class="dot"><title>${esc(fmtShort(new Date(q.t).toISOString().slice(0, 10)))}: ${q.kg.toFixed(1)} kg</title></circle>`).join("")}
    ${roll.length > 1 ? `<polyline points="${roll.map((q) => `${x(q.t).toFixed(1)},${y(q.kg).toFixed(1)}`).join(" ")}" class="avg"/>` : ""}
    ${proj.length ? `<line x1="${x(proj[0].t)}" y1="${y(proj[0].kg)}" x2="${x(proj[1].t)}" y2="${y(proj[1].kg)}" class="proj"/>` : ""}
  </svg>
  <div class="legend"><span class="key corridor-key"></span>target pace · <span class="key avg-key"></span>7-day average · ${proj.length ? '<span class="key proj-key"></span>current trend, 8 weeks' : ""}</div>`;
}

// Weekly bars (e.g. adherence %), with a reference line.
function weekBars(items, { max = 100, ref = null, fmt = (v) => `${v}%`, color = "--gym" } = {}, w = 260, h = 92) {
  const n = items.length, bw = (w - 10) / n - 10, base = h - 18;
  const y = (v) => base - (Math.min(v, max) / max) * (base - 14);
  return `<svg class="chart-svg" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(items.map((i) => `${i.label} ${fmt(i.value)}`).join(", "))}">
    ${ref != null ? `<line x1="0" x2="${w}" y1="${y(ref)}" y2="${y(ref)}" class="marker"/>` : ""}
    ${items.map((it, i) => { const x = 8 + i * (bw + 10); return `<rect x="${x}" y="${y(it.value)}" width="${bw}" height="${base - y(it.value)}" rx="4" fill="var(${color})" opacity="${i === n - 1 ? 1 : 0.55}"/>
      <text x="${x + bw / 2}" y="${y(it.value) - 4}" text-anchor="middle" class="axis strong">${esc(fmt(it.value))}</text>
      <text x="${x + bw / 2}" y="${h - 4}" text-anchor="middle" class="axis">${esc(it.label)}</text>`; }).join("")}
  </svg>`;
}

// Small line for one series (no axes): used for lift sparklines.
function miniLine(values, color = "--gym", w = 90, h = 26) {
  if (values.length < 2) return "";
  const lo = Math.min(...values), hi = Math.max(...values), span = hi - lo || 1;
  const pts = values.map((v, i) => `${(3 + (i / (values.length - 1)) * (w - 6)).toFixed(1)},${(h - 3 - ((v - lo) / span) * (h - 6)).toFixed(1)}`);
  return `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" aria-hidden="true"><polyline points="${pts.join(" ")}" fill="none" stroke="var(${color})" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"/><circle cx="${pts.at(-1).split(",")[0]}" cy="${pts.at(-1).split(",")[1]}" r="2.6" fill="var(${color})"/></svg>`;
}

// Horizontal bars with a shaded target range (sets per muscle).
function rangeBars(rows, [lo, hi], w = 300) {
  const max = Math.max(hi + 4, ...rows.map((r) => r.per_week));
  const rowH = 22, L = 86, h = rows.length * rowH + 8;
  const x = (v) => L + (v / max) * (w - L - 30);
  return `<svg class="chart-svg" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(rows.map((r) => `${r.muscle} ${r.per_week} sets a week`).join(", "))}">
    <rect x="${x(lo)}" y="0" width="${x(hi) - x(lo)}" height="${h}" class="corridor"/>
    ${rows.map((r, i) => { const yy = 4 + i * rowH; const c = r.status === "under" ? "--warn" : r.status === "over" ? "--attention" : "--ok";
      return `<text x="${L - 6}" y="${yy + 13}" text-anchor="end" class="axis">${esc(r.muscle)}</text>
        <rect x="${L}" y="${yy + 4}" width="${Math.max(2, x(r.per_week) - L)}" height="11" rx="3" fill="var(${c})"/>
        <text x="${x(r.per_week) + 4}" y="${yy + 13}" class="axis strong">${r.per_week}</text>`; }).join("")}
  </svg>`;
}

// One dot per night at bedtime (y) across the last 4 weeks.
function bedtimeStrip(s, w = 300, h = 96) {
  const nights = s.nights_list ?? [];
  if (!nights.length) return "";
  const beds = nights.map((n) => n.bed), lo = Math.min(...beds) - 20, hi = Math.max(...beds) + 20;
  const usual = (() => { const [hh, mm] = s.usual_bedtime.split(":").map(Number); return ((hh * 60 + mm) - 720 + 1440) % 1440; })();
  const x = (i) => 8 + (i / Math.max(1, nights.length - 1)) * (w - 16), y = (m) => 6 + ((m - lo) / (hi - lo)) * (h - 22);
  const clock = (m) => { const t = (m + 720) % 1440; return `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(Math.round(t % 60)).padStart(2, "0")}`; };
  return `<svg class="chart-svg" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(`Bedtimes over ${nights.length} nights, usually ${s.usual_bedtime}`)}">
    <rect x="0" y="${y(usual - 30)}" width="${w}" height="${y(usual + 30) - y(usual - 30)}" class="corridor"/>
    <text x="${w - 4}" y="${y(usual) + 4}" text-anchor="end" class="axis">${esc(s.usual_bedtime)} ±30 min</text>
    ${nights.map((n, i) => `<circle cx="${x(i).toFixed(1)}" cy="${y(n.bed).toFixed(1)}" r="3.4" fill="var(--sleep)" opacity="${Math.abs(n.bed - usual) > 30 ? 1 : 0.45}"><title>${esc(fmtShort(n.date))}: ${clock(n.bed)}</title></circle>`).join("")}
    <text x="4" y="${h - 4}" class="axis">later ↓</text>
  </svg>`;
}

// 21 days of HRV dots; strained days (low HRV and high load) filled.
function strainStrip(o, w = 300, h = 70) {
  const days = o.days ?? [];
  const vals = days.map((d) => d.hrv).filter((v) => v != null);
  if (!vals.length) return "";
  const lo = Math.min(...vals, o.hrv_floor) - 3, hi = Math.max(...vals) + 3;
  const x = (i) => 8 + (i / Math.max(1, days.length - 1)) * (w - 16), y = (v) => 6 + ((hi - v) / (hi - lo)) * (h - 22);
  return `<svg class="chart-svg" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(`HRV over 21 days; ${o.strained_days_21} strained days`)}">
    <line x1="0" x2="${w}" y1="${y(o.hrv_floor)}" y2="${y(o.hrv_floor)}" class="marker"/>
    <text x="${w - 4}" y="${y(o.hrv_floor) - 4}" text-anchor="end" class="axis">usual floor ${o.hrv_floor} ms</text>
    ${days.map((d, i) => d.hrv == null ? "" : `<circle cx="${x(i).toFixed(1)}" cy="${y(d.hrv).toFixed(1)}" r="3.6" fill="${d.strained ? "var(--warn)" : "var(--card)"}" stroke="var(${d.strained ? "--warn" : "--hrv"})" stroke-width="1.6"><title>${esc(fmtShort(d.date))}: HRV ${d.hrv} ms, load ×${d.load_ratio ?? "?"}</title></circle>`).join("")}
    <text x="4" y="${h - 4}" class="axis">filled = low HRV and high load</text>
  </svg>`;
}

// Two-sided bars around zero (e.g. readiness points per factor).
function diffBars(rows, unit = "pts", w = 300) {
  const max = Math.max(...rows.map((r) => Math.abs(r.diff) + r.margin), 1);
  const rowH = 30, mid = w / 2 + 40, half = w - mid - 10, h = rows.length * rowH + 6;
  const x = (v) => mid + (v / max) * half;
  return `<svg class="chart-svg" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(rows.map((r) => `${r.factor}: ${sgn(r.diff)} ${unit}`).join(", "))}">
    <line x1="${mid}" x2="${mid}" y1="0" y2="${h}" class="marker"/>
    ${rows.map((r, i) => { const yy = 6 + i * rowH; return `<text x="${mid - half - 6}" y="${yy + 14}" class="axis">${esc(r.factor)}</text>
      <line x1="${x(r.diff - r.margin)}" x2="${x(r.diff + r.margin)}" y1="${yy + 10}" y2="${yy + 10}" stroke="var(--muted)" stroke-width="1.2"/>
      <rect x="${Math.min(mid, x(r.diff))}" y="${yy + 4}" width="${Math.abs(x(r.diff) - mid)}" height="12" rx="3" fill="var(${r.clear ? "--sleep" : "--track"})"/>
      <text x="${x(r.diff) + (r.diff >= 0 ? 4 : -4)}" y="${yy + 14}" text-anchor="${r.diff >= 0 ? "start" : "end"}" class="axis strong">${sgn(r.diff)}</text>`; }).join("")}
  </svg>`;
}

// ---------- The board ----------

// ---------- The board ----------
//
// Laid out like a good KPI dashboard: the headline and four key numbers, each
// against its target with a trend; then the insights that stand out most as
// large cards; this week at a glance; and everything else as compact tiles
// that open to their chart and method.

const fmtCell = (v, key) => (v == null ? "–" : key === "steps" ? Number(v).toLocaleString() : v);

// One key number: label, value, the target it's judged against, its change,
// a small trend, and a status colour along the top.
function kpi({ title, value, unit, target, delta, deltaTone, spark: sp, tone, href }) {
  return `<a class="kpi" href="${href ?? "#insights"}" style="--tone: ${toneVar(tone)}">
    <div class="kpi-title">${esc(title)}</div>
    <div class="kpi-value"><span class="big">${esc(value)}</span>${unit ? `<span class="unit">${esc(unit)}</span>` : ""}</div>
    ${target ? `<div class="kpi-target">${esc(target)}</div>` : ""}
    <div class="kpi-foot">${delta ? `<span class="chip" style="--tone: ${toneVar(deltaTone ?? "info")}">${esc(delta)}</span>` : "<span></span>"}${sp ?? ""}</div>
  </a>`;
}

function kpis(b) {
  const c = b.cut, a = b.adherence, s = b.strength, sc = b.scorecard;
  const row = (k) => sc?.rows.find((r) => r.key === k);
  const out = [];
  if (c?.enough) out.push(c.phase === "before"
    ? kpi({ title: "Cut starts", value: fmtShort(c.target.start), unit: "", target: `target −${c.target.loss_per_week.join(" to −")} kg a week`, delta: `now ${sgn(c.rate_per_week, 2)} kg/wk`, deltaTone: c.rate_per_week > 0 ? "attention" : "ok", spark: miniLine(c.series.slice(-21).map((x) => x.kg), "--weight"), tone: c.tone, href: "#cutCard" })
    : kpi({ title: "Weight trend", value: sgn(c.rate_per_week, 2), unit: "kg/wk", target: `target −${c.target.loss_per_week.join(" to −")}`, delta: c.verdict, deltaTone: c.tone, spark: miniLine(c.series.slice(-21).map((x) => x.kg), "--weight"), tone: c.tone, href: "#cutCard" }));
  if (a?.enough) out.push(kpi({ title: "Plan adherence", value: `${a.avg_pct}`, unit: "%", target: "target 85% of planned sets", delta: a.trend, deltaTone: a.trend === "slipping" ? "warn" : a.trend === "improving" ? "ok" : "info", spark: miniLine(a.weeks.map((w) => w.pct), "--gym"), tone: a.tone, href: "#adherenceCard" }));
  if (s?.enough) out.push(kpi({ title: "Strength", value: `${s.up}/${s.up + s.flat + s.down}`, unit: "lifts up", target: "12 weeks, estimated 1-rep max", delta: s.down ? `${s.down} down` : "none down", deltaTone: s.down ? "attention" : "ok", tone: s.tone, href: "#strengthCard" }));
  const rd = row("readiness"), sl = row("sleep_h");
  if (rd?.last_week != null) out.push(kpi({ title: "Recovery", value: `${rd.last_week}`, unit: "readiness", target: sl?.last_week != null ? `${sl.last_week} h sleep a night, last week` : "last week's average", delta: rd.prior_4 != null ? `${sgn(rd.last_week - rd.prior_4, 0)} vs 4 weeks` : null, deltaTone: rd.prior_4 != null && rd.last_week < rd.prior_4 - 2 ? "attention" : "ok", tone: b.overreach?.tone ?? "info", href: "#overreachCard" }));
  return out.join("");
}

// The visual and extra lines for each insight, used in big cards and tiles alike.
function insightBody(key, b) {
  const x = b[key];
  if (!x?.enough) return "";
  switch (key) {
    case "cut": return `${weightCorridor(x, b.projection)}${x.detail ? `<p class="sub">${esc(x.detail)}</p>` : ""}${b.projection?.enough ? `<p class="sub">${esc(b.projection.summary)}</p>` : ""}`;
    case "adherence": return `${weekBars(x.weeks.map((w) => ({ label: fmtShort(w.from), value: w.pct })), { ref: 85 })}${x.skipped.length ? `<p class="sub">Rarely done: ${x.skipped.slice(0, 4).map((s) => `${esc(s.exercise)} (${s.done_in_weeks} of 4 weeks)`).join(", ")}.</p>` : ""}`;
    case "strength": return `<ul class="lifts">${(x.lifts ?? []).map((l) => `<li><span class="lift-name">${esc(l.name)}</span>${miniLine(l.series.map((q) => q.e1rm))}<span class="lift-pct ${l.pct > 2.5 ? "up" : l.pct < -2.5 ? "down" : "flat"}">${l.pct == null ? "–" : `${sgn(l.pct)}%`}</span></li>`).join("")}</ul>`;
    case "prs": return x.list.length ? `<ul class="pr-list">${x.list.map((p) => `<li><span class="pr-date">${esc(fmtShort(p.date))}</span><span>${esc(p.exercise)}</span><b>${p.value} kg</b><span class="caption">${esc(p.kind)}, was ${p.previous}</span></li>`).join("")}</ul>` : "";
    case "recovery": return `${diffBars(x.drivers)}<div class="caption">Readiness points; the grey line is the margin.</div>`;
    case "bad_days": return `${weekBars([{ label: "Readiness < 70", value: x.low.avg_pct }, { label: "70 or more", value: x.high.avg_pct }], { max: Math.max(10, Math.abs(x.low.avg_pct), Math.abs(x.high.avg_pct)) * 1.3, fmt: (v) => `${sgn(v)}%`, color: "--ready" })}<div class="caption">Volume change vs the previous same session (${x.low.n} and ${x.high.n} sessions).</div>`;
    case "sleep": return bedtimeStrip(x);
    case "overreach": return strainStrip(x);
    case "muscles": return `${rangeBars(x.muscles, x.range)}<div class="caption">Shaded: ${x.range[0]}–${x.range[1]} sets a week, a general guide.</div>`;
    case "running": return `<div class="metric-line"><span class="big">${x.days_since}</span><span class="unit">days since a run</span></div>`;
    default: return "";
  }
}

const META = {
  cut: ["Cut progress", "scale", "--weight", "cutCard"], adherence: ["Plan adherence", "dumbbell", "--gym", "adherenceCard"],
  strength: ["Strength progression", "dumbbell", "--gym", "strengthCard"], prs: ["New bests", "spark", "--accent", "prCard"],
  recovery: ["What drives your recovery", "gauge", "--ready", "recoveryCard"], bad_days: ["Low-readiness days", "gauge", "--ready", "badDaysCard"],
  sleep: ["Sleep consistency", "moon", "--sleep", "sleepConsistencyCard"], overreach: ["Overreach check", "wave", "--hrv", "overreachCard"],
  muscles: ["Sets per muscle", "dumbbell", "--gym", "muscleRangeCard"], running: ["Running", "run", "--run", "runningGapCard"],
};

// A compact tile: status dot, title and verdict; opens to the chart and method.
function tile(key, b) {
  const x = b[key], [title, icon, color, id] = META[key];
  return `<details class="tile" id="${id}" style="--tone: ${toneVar(x?.tone)}">
    <summary><span class="tile-head">${label(title, icon, color)}<i class="tone-dot" aria-hidden="true"></i></span><span class="tile-verdict">${esc(x?.summary ?? "No data yet.")}</span></summary>
    <div class="tile-body">${insightBody(key, b)}${x?.method ? `<p class="caption">${esc(x.method)}</p>` : ""}</div>
  </details>`;
}

function renderBoard(b) {
  const el = $("insightsBoard");
  if (!el) return;
  if (!b || b.error) { el.innerHTML = `<div class="empty">Insights unavailable${b?.error ? `: ${esc(b.error)}` : ""}.</div>`; return; }
  const featured = b.standouts?.featured ?? ["cut", "adherence", "strength"];
  const rest = b.standouts?.rest ?? Object.keys(META).filter((k) => !featured.includes(k));
  const sc = b.scorecard;
  const arrow = (r) => { if (r.last_week == null || r.prior_4 == null || r.prior_4 === 0) return ""; const d = (r.last_week - r.prior_4) / Math.abs(r.prior_4); return Math.abs(d) < 0.05 ? '<span class="flat">→</span>' : d > 0 ? '<span class="up">↑</span>' : '<span class="down">↓</span>'; };
  el.innerHTML = `
    <article class="card hero">
      <p class="headline-sentence">${esc(b.headline.sentence)}</p>
      <div class="kpis">${kpis(b)}</div>
    </article>
    <h3 class="board-h">What stands out</h3>
    <div class="featured">${featured.map((k, i) => { const [title, icon, color, id] = META[k];
      return insightCard(id, title, icon, color, b[k], insightBody(k, b), k === "cut" ? `<span class="when">${b.cut?.phase === "before" ? "starts" : "since"} ${esc(fmtShort(b.cut.target.start))}</span>` : k === "overreach" && b.overreach?.enough ? `<span class="pill" style="--tone: ${toneVar(b.overreach.tone)}">${esc(b.overreach.status)}</span>` : "").replace('class="card insight"', `class="card insight${i === 0 ? " lead" : ""}"`); }).join("")}</div>
    <h3 class="board-h">This week at a glance</h3>
    <article class="card glance" id="scorecardCard">
      <table class="scorecard"><thead><tr><th></th><th>This week<br><span class="caption">so far</span></th><th>Last week</th><th>4-week avg</th></tr></thead>
        <tbody>${sc.rows.map((r) => `<tr><th>${esc(r.label)}</th><td>${fmtCell(r.this_week, r.key)}</td><td><b>${fmtCell(r.last_week, r.key)}</b> ${arrow(r)}</td><td>${fmtCell(r.prior_4, r.key)}</td></tr>`).join("")}</tbody></table>
    </article>
    <h3 class="board-h">More insights <span class="caption">tap one to see the chart</span></h3>
    <div class="tiles">${rest.map((k) => tile(k, b)).join("")}</div>`;
}
