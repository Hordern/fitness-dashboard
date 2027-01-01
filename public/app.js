const HR_GUIDE = 148;

// ---------- Helpers ----------

const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const $ = (id) => document.getElementById(id);
const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const todayIso = () => new Date().toLocaleDateString("en-CA");
const asDate = (d) => new Date(d.slice(0, 10) + "T00:00:00");
const fmtDay = (d) => asDate(d).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });
const fmtShort = (d) => asDate(d).toLocaleDateString(undefined, { day: "numeric", month: "short" });

// "Today", "Yesterday" or "Fri 23 Oct" — like the time stamp on Apple Health cards.
function relDay(d) {
  const diff = Math.round((asDate(todayIso()) - asDate(d)) / 86_400_000);
  return diff === 0 ? "Today" : diff === 1 ? "Yesterday" : fmtDay(d);
}

// "12 min ago", "3 h ago", or a date — for the Data status panel.
function relTime(iso) {
  if (!iso) return "never";
  const mins = Math.round((Date.now() - new Date(iso)) / 60_000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  if (mins < 24 * 60) return `${Math.round(mins / 60)} h ago`;
  return fmtDay(new Date(iso).toLocaleDateString("en-CA"));
}
const clock = (iso) => new Date(iso).toLocaleTimeString(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" });

// A run's plan in minutes, with the km estimate as a guide ("24 min · ≈3.3 km").
const isRunDay = (d) => d.planned_min || d.planned_km || d.actual_km;
// A run Garmin has logged but the coach hasn't reviewed yet (reviews run at 7pm).
const runStatus = (d) => (d.status === "upcoming" && d.actual_min != null ? "logged" : d.status);
const isUpcomingRun = (d) => (d.planned_min || d.planned_km) && runStatus(d) === "upcoming";
const RUN_STATUS_COLOR = { done: "--ok", logged: "--ok", flag: "--warn", missed: "--bad" };
function planText(d) {
  if (d.planned_min) return `${d.planned_min} min${d.planned_km ? ` · ≈${d.planned_km} km` : ""}`;
  return d.planned_km ? `${d.planned_km} km` : "";
}

// Seconds → "7 hr 20 min" (or "0h32" style for the compact lists).
const hrMin = (s) => (s == null ? null : { h: Math.floor(s / 3600), m: Math.round((s % 3600) / 60) });
const hm = (s) => (s == null ? "—" : `${hrMin(s).h}h${String(hrMin(s).m).padStart(2, "0")}`);

// Stroke icons for card labels (24×24).
const ICONS = {
  heart: '<path d="M12 20s-7-4.4-8.8-8.6C1.9 8.2 3.8 5 7 5c2 0 3.4 1.1 5 3 1.6-1.9 3-3 5-3 3.2 0 5.1 3.2 3.8 6.4C19 15.6 12 20 12 20z"/>',
  wave: '<path d="M2 12h4l2.5-6 4 12 3-8 2 2h4.5"/>',
  gauge: '<path d="M4 17a8 8 0 1 1 16 0"/><path d="M12 17l4-5"/>',
  moon: '<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/>',
  scale: '<rect x="3" y="4" width="18" height="16" rx="4"/><path d="M8 10a4 4 0 0 1 8 0"/><path d="M12 10l1.5-2"/>',
  load: '<path d="M3 20h18"/><path d="M6 16v-4"/><path d="M11 16V8"/><path d="M16 16v-6"/>',
  run: '<circle cx="15" cy="4.5" r="1.8"/><path d="M8 21l3-6 3 2v4"/><path d="M6 11l3-3h4l2 3h3"/><path d="M11 15l2-5"/>',
  dumbbell: '<path d="M6 7v10M3 9.5v5M18 7v10M21 9.5v5M6 12h12"/>',
  spark: '<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/>',
};
const label = (text, icon, color) =>
  `<span class="label" style="--c: var(${color})"><svg viewBox="0 0 24 24">${ICONS[icon]}</svg>${esc(text)}</span>`;

// ---------- Gauges ----------

// Ring gauge: an arc showing value/max, used for readiness and sleep score.
// `text` goes in the centre (defaults to "/max").
function ring(value, max, color, text = `/${max}`, size = 76) {
  const r = size / 2 - 6, c = 2 * Math.PI * r, frac = Math.max(0, Math.min(1, (value ?? 0) / max));
  return `<svg class="viz" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
    <circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="var(--track)" stroke-width="8"/>
    <circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="var(${color})" stroke-width="8" stroke-linecap="round"
      stroke-dasharray="${frac * c} ${c}" transform="rotate(-90 ${size / 2} ${size / 2})"/>
    <text x="50%" y="50%" dy="0.35em" text-anchor="middle" class="ring-text">${value == null ? "" : esc(text)}</text>
  </svg>`;
}

// Sparkline: the last 14 days as a line, real values only. Each point has a
// title (hover, or tap-and-hold) with its date and value. Fewer than 7 readings:
// no line, rather than one drawn from too little data.
// A daily series over a fixed window (the last `days` days, so a missing day,
// even the latest, shows as a gap in the line). `daily: false` is for irregular
// series (e.g. one point per workout): the axis runs first to last, no gaps.
function spark(rows, key, color, fmt = (n) => n, { days = 14, min = 7, w = 132, h = 30, daily = true } = {}) {
  const DAY = 86_400_000;
  const since = new Date(Date.now() - days * DAY).toISOString().slice(0, 10);
  const pts = rows.filter((r) => String(r.date).slice(0, 10) > since && r[key] != null).map((r) => ({ date: String(r.date).slice(0, 10), v: Number(r[key]) }));
  if (pts.length < min) return `<div class="spark-none">Not enough readings for a ${days}-day trend</div>`;
  const lo = Math.min(...pts.map((p) => p.v)), hi = Math.max(...pts.map((p) => p.v)), span = hi - lo || 1;
  const t0 = daily ? Date.parse(since) + DAY : Date.parse(pts[0].date);
  const t1 = daily ? Date.parse(todayIso()) : Math.max(Date.parse(pts.at(-1).date), t0 + 1);
  const xy = pts.map((p) => [3 + ((Date.parse(p.date) - t0) / (t1 - t0 || 1)) * (w - 6), h - 4 - ((p.v - lo) / span) * (h - 8)]);
  // Break the line wherever a day is missing.
  const runs = [[]];
  xy.forEach((pt, i) => { if (daily && i && Date.parse(pts[i].date) - Date.parse(pts[i - 1].date) > 1.5 * DAY) runs.push([]); runs.at(-1).push(pt); });
  const missing = daily ? days - pts.length : 0;
  const summary = `${daily ? `Last ${days} days` : `Last ${pts.length}`}: ${pts.length} readings from ${fmt(lo)} to ${fmt(hi)}, latest ${fmt(pts.at(-1).v)} on ${fmtShort(pts.at(-1).date)}${missing > 0 ? `; ${missing} day${missing === 1 ? "" : "s"} missing` : ""}`;
  return `<svg class="spark" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(summary)}">
    ${runs.map((r) => r.length > 1 ? `<polyline points="${r.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ")}" fill="none" stroke="var(${color})" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"/>` : `<circle cx="${r[0][0].toFixed(1)}" cy="${r[0][1].toFixed(1)}" r="1.4" fill="var(${color})"/>`).join("")}
    ${xy.map(([x, y], i) => `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${i === xy.length - 1 ? 2.8 : 6}" fill="${i === xy.length - 1 ? `var(${color})` : "transparent"}"><title>${esc(fmtShort(pts[i].date))}: ${esc(fmt(pts[i].v))}</title></circle>`).join("")}
  </svg>`;
}

// Where today sits against Daniel's normal: the usual range shaded, a dot for
// today, a tick for the average. `band` [lo, hi]; the scale pads around it.
function rangeBar({ value, band, mark, color, fmt = (n) => n }, w = 132, h = 52) {
  if (value == null || !band) return "";
  const lo = Math.min(band[0], value, mark ?? Infinity), hi = Math.max(band[1], value, mark ?? -Infinity);
  const pad = Math.max((hi - lo) * 0.35, (band[1] - band[0]) * 0.5, 1e-9);
  const min = lo - pad, max = hi + pad;
  const x = (v) => 6 + ((v - min) / (max - min)) * (w - 12);
  const y = 22;
  return `<svg class="viz range" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(`${fmt(value)}, usual range ${fmt(band[0])} to ${fmt(band[1])}`)}">
    <rect x="6" y="${y - 3}" width="${w - 12}" height="6" rx="3" fill="var(--track)"/>
    <rect x="${x(band[0]).toFixed(1)}" y="${y - 3}" width="${Math.max(4, x(band[1]) - x(band[0])).toFixed(1)}" height="6" rx="3" fill="color-mix(in srgb, var(${color}) 35%, transparent)"/>
    ${mark != null ? `<line x1="${x(mark).toFixed(1)}" x2="${x(mark).toFixed(1)}" y1="${y + 6}" y2="${y + 11}" stroke="var(--muted)" stroke-width="1.5" stroke-linecap="round"/>` : ""}
    <circle cx="${x(value).toFixed(1)}" cy="${y}" r="6.5" fill="var(--card)" stroke="var(${color})" stroke-width="3"/>
    <text x="${x(band[0]).toFixed(1)}" y="${y + 24}" text-anchor="middle" class="range-text">${esc(fmt(band[0]))}</text>
    <text x="${x(band[1]).toFixed(1)}" y="${y + 24}" text-anchor="middle" class="range-text">${esc(fmt(band[1]))}</text>
  </svg>`;
}

// Colour for Garmin's status words (HIGH / BALANCED / LOW …).
function statusColor(word) {
  const w = String(word ?? "").toUpperCase();
  if (["HIGH", "PRIME", "BALANCED", "GOOD", "EXCELLENT"].includes(w)) return "--ok";
  if (["MODERATE", "FAIR", "UNBALANCED"].includes(w)) return "--warn";
  return w ? "--bad" : "--muted";
}
const chip = (word) => (word ? `<span class="chip" style="--c: var(${statusColor(word)})">${esc(word.replace(/_/g, " "))}</span>` : "");

// ---------- Health cards ----------

const TONE = { good: "--ok", watch: "--warn", low: "--bad" };
function metricCard({ title, icon, color, date, value, unit, viz, verdict, caption, trend }) {
  return `<div class="card">
    <div class="card-head">${label(title, icon, color)}<span class="when">${date && value != null && date.slice(0, 10) !== todayIso() ? relDay(date) : ""}</span></div>
    <div class="metric">
      <div><span class="big">${value ?? "—"}</span>${value != null && unit ? `<span class="unit">${unit}</span>` : ""}</div>
      ${viz || ""}
    </div>
    ${verdict ? `<div class="verdict" style="--c: var(${TONE[verdict.tone] ?? "--muted"})"><i></i>${esc(verdict.text)}</div>` : ""}
    <div class="caption">${caption ?? ""}</div>
    ${trend ? `<div class="trend-row"><span class="muted">14 days</span>${trend}</div>` : ""}
  </div>`;
}

// Fitness → Today's intelligence: what the data shows (rules, always there),
// then Claude's morning reading, labelled and dated, if there is one.
const TONE_VAR = { good: "--ok", watch: "--warn", attention: "--attention", info: "--info" };
// A topic's evidence on demand (v1.4 R14-03): the rule lines, unknowns, then
// Claude's interpretation of the same evidence if it's current.
function contextDetail(title, ctx) {
  if (!ctx?.rule_reading) return "";
  const ai = ctx.ai, when = ai && new Date(ai.interpreted_at).toLocaleString("en-AU", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
  return `<details class="ai-interp"><summary>${esc(title)}${ai?.current ? ` · Claude: ${esc(ai.confidence)} confidence` : ""}</summary>
    <ul>${(ctx.rule_reading.lines ?? []).map((l) => `<li>${esc(l.charAt(0).toUpperCase() + l.slice(1))}</li>`).join("")}</ul>
    ${ctx.unknown?.length ? `<div class="caption">Unknown: ${ctx.unknown.map(esc).join("; ")}.</div>` : ""}
    ${ai?.current ? `<div class="caption" style="margin-top:8px">Claude's interpretation (${esc(when)}), hypotheses, not causes:</div>
      <ul>${(ai.contributors ?? []).map((c) => `<li>${esc(c)}</li>`).join("")}</ul><p><b>Next:</b> ${esc(ai.next)}</p>${ai.question ? `<p class="caption">Worth knowing: ${esc(ai.question)}</p>` : ""}`
      : ai ? `<div class="caption ai-stale">Claude's interpretation (${esc(when)}) is out of date: the evidence has changed since. It updates on the next sync, budget permitting.</div>` : ""}
  </details>`;
}

function renderIntel(reading, today, context) {
  const lines = today?.lines ?? [];
  const current = reading?.date === todayIso();
  const body = reading && `<div class="reading-headline">${esc(reading.headline)}</div><p class="reading-body">${esc(reading.body)}</p>`;
  // Only today's reading is advice. An older one is dated history, collapsed,
  // so it can't compete with today's facts (v1.4 R14-01).
  // Today's reading: the headline stays visible, the analysis is one click away (v1.5).
  const readingHtml = !reading ? "" : current
    ? `<details class="intel-reading"><summary><span class="reading-headline">${esc(reading.headline)}</span>
        <span class="caption">Claude's reading, ${esc(new Date(reading.created_at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }))} · read more</span></summary>
        <p class="reading-body">${esc(reading.body)}</p><div class="caption">An interpretation of the numbers above, not a measurement.</div></details>`
    : `<details class="intel-history"><summary>Earlier reading · ${esc(fmtShort(reading.date))} <span class="caption">history, not today's advice</span></summary>${body}
        <div class="caption">Written ${esc(relDay(reading.date).toLowerCase())} from that day's data. Today's reading appears once today's readiness syncs.</div></details>`;
  $("intelCard").innerHTML = `<div class="card-head">${label("Today's intelligence", "spark", "--accent")}<span class="when">${today?.calculated_at ? `Calculated ${new Date(today.calculated_at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` : ""}</span></div>
    ${lines.length ? `<ul class="intel-lines">${lines.map((l) => `<li style="--c: var(${TONE_VAR[l.tone] ?? "--info"})"><i aria-hidden="true"></i><span>${l.href ? `<a href="${l.href}">${esc(l.text)}</a>` : esc(l.text)}</span></li>`).join("")}</ul>` : '<div class="empty">No readings for today yet.</div>'}
    ${contextDetail("Recovery detail", context?.recovery)}
    ${readingHtml}`;
}

// Fitness → Discovery: open findings, related ones together (a muscle's volume
// gap with the skipped exercises behind it), held exercises named as held.
function renderDiscoverySummary(findings = []) {
  const open = findings.filter((f) => f.status === "open");
  const volume = open.filter((f) => f.kind === "volume_divergence").map((v) => {
    const ev = v.evidence ?? {}, done = (ev.weeks ?? []).reduce((a, w) => a + w.done, 0);
    const pct = ev.planned_per_week ? Math.round((done / (ev.planned_per_week * (ev.weeks?.length || 4))) * 100) : null;
    const related = open.filter((f) => f.kind === "plan_divergence" && (ev.exercises_missing ?? []).some((x) => x.exercise === f.evidence?.exercise && x.session === f.evidence?.session));
    return { v, pct, related, held: ev.held ?? [] };
  }).sort((a, b) => (a.pct ?? 100) - (b.pct ?? 100));
  const grouped = new Set(volume.flatMap((g) => [g.v.key, ...g.related.map((r) => r.key)]));
  const rest = open.filter((f) => !grouped.has(f.key));
  const kinds = Object.entries(Object.groupBy(rest, (f) => ({ plan_divergence: "skipped", plateau: "plateau" })[f.kind] ?? "other")).map(([k, l]) => `${l.length} ${k}`).join(", ");
  $("discoverySummary").innerHTML = `<div class="card-head">${label("Discovery", "spark", "--info")}<a class="when" href="#discoveryCard">All findings ›</a></div>
    ${volume.length ? volume.slice(0, 3).map((g) => `<div class="finding-row">
        <div class="finding-top"><span>${esc(g.v.evidence?.muscle ?? g.v.title)}</span><b>${g.pct ?? "?"}% of planned sets</b></div>
        <div class="bar" role="img" aria-label="${g.pct}% of planned weekly sets, last 4 weeks"><span style="width: ${Math.min(100, g.pct ?? 0)}%"></span></div>
        <div class="caption">${[g.related.length ? `${g.related.map((r) => `${esc(r.evidence.exercise)} skipped (${esc(r.evidence.session)}, ${r.evidence.missed_on?.length} of 4)${r.hold_status ? ` · <b>${esc(r.hold_status)}</b>` : ""}`).join("; ")}` : "",
          g.held.length ? `${g.held.map((h) => esc(h.exercise)).join(", ")} held on purpose` : ""].filter(Boolean).join(" · ") || "Last 4 weeks, direct working sets"}</div>
      </div>`).join("") : '<div class="empty">No volume gaps found.</div>'}
    ${kinds ? `<div class="caption">Also open: ${kinds}. Findings are patterns in the data to review, not verified deficits.</div>` : ""}`;
}

// Fitness → Patterns & forecast: tomorrow morning's likely numbers (with the
// forecast's measured typical miss), the coach's read, and the strongest
// patterns from your own history. Unusual nights and the rest sit behind "Evidence".
function renderForecast(p) {
  const el = $("forecastCard");
  if (!p?.enough) { el.innerHTML = `<div class="card-head">${label("Recovery patterns & forecast", "spark", "--accent")}</div><div class="empty">${esc(p?.summary ?? "Not enough history yet.")}</div>`; return; }
  const ai = p.ai?.current ? p.ai : null;
  const fmt = (d) => new Date(d + "T00:00:00").toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short" });
  const tile = (f) => `<div class="forecast">
      <div class="caption">${esc(f.label)} tomorrow</div>
      <div><span class="big">~${Math.round(f.expected)}</span><span class="unit">${esc(f.unit)}</span></div>
      <div class="caption">usually within ±${f.typical_miss} ${esc(f.unit)}${f.last_night ? ` · last night ${f.last_night.value} (expected ${f.last_night.expected})` : ""}</div>
    </div>`;
  const shown = p.patterns.slice(0, 3), more = p.patterns.slice(3);
  el.innerHTML = `<div class="card-head">${label("Recovery patterns & forecast", "spark", "--accent")}<span class="when">from ${p.days} nights</span></div>
    <div class="forecasts">${p.forecast.map(tile).join("")}</div>
    ${ai ? `<p class="interp"><b>Try:</b> ${esc(ai.next)}</p>` : ""}
    ${shown.length ? `<ul class="pattern-list">${shown.map((x) => `<li>${esc(x.text)} <span class="caption">(${x.nights[0]} vs ${x.nights[1]} nights)</span></li>`).join("")}</ul>` : '<div class="empty">No clear patterns yet.</div>'}
    <details class="ai-interp"><summary>Evidence${ai ? ` · Claude: ${esc(ai.confidence)} confidence` : ""}</summary>
      ${ai ? `<div class="caption">Coach's read (${esc(new Date(ai.interpreted_at).toLocaleString("en-AU", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }))}):</div>
        <ul>${ai.contributors.map((c) => `<li>${esc(c)}</li>`).join("")}</ul>` : p.ai ? '<div class="caption ai-stale">The coach\'s read is from older data. It updates on the next sync.</div>' : ""}
      ${more.length ? `<div class="caption">Other patterns:</div><ul>${more.map((x) => `<li>${esc(x.text)} (${x.nights[0]} vs ${x.nights[1]} nights)</li>`).join("")}</ul>` : ""}
      ${p.trend.length ? `<div class="caption">Last 30 days vs the 30 before: ${p.trend.map((t) => `${esc(t.label)} ${t.prior} → ${t.recent} (${t.change > 0 ? "+" : ""}${t.change})`).join("; ")}.</div>` : ""}
      <div class="caption" style="margin-top:8px">Unusual nights, last 60 days (2+ signals well outside your usual):</div>
      ${p.unusual.length ? `<ul>${p.unusual.map((u) => `<li><b>${fmt(u.date)}</b>: ${u.signals.map(esc).join(", ")}; ${u.sleep_h ?? "?"} h sleep</li>`).join("")}</ul>` : '<div class="caption">None.</div>'}
      <div class="caption">Patterns come from your own history: 8+ nights in each group and a difference well beyond chance. They show what goes together, not what causes what. Not recorded: ${p.unknown.map(esc).join("; ")}.</div>
    </details>`;
}

// Fitness → Body composition: the rolling trends and what they can and can't show.
function renderBodySummary(b) {
  const el = $("bodySummary"), i = b?.interpretation, w = b?.weight_7d;
  el.innerHTML = `<div class="card-head">${label("Body composition", "scale", "--weight")}<a class="when" href="#trends">Trends ›</a></div>
    ${w?.avg != null ? `<div class="metric-line"><span class="big">${w.avg.toFixed(1)}</span><span class="unit">kg</span>
      ${w.change != null ? `<span class="delta">${w.change > 0 ? "+" : w.change < 0 ? "−" : "±"}${Math.abs(w.change).toFixed(1)} kg</span>` : ""}</div>
      <div class="caption">7-day average vs the 7 days before (${w.n} and ${w.prev_n} days weighed${w.readings > w.n || w.prev_readings > w.prev_n ? `; ${w.readings + w.prev_readings - w.n - w.prev_n} extra same-day reading${w.readings + w.prev_readings - w.n - w.prev_n === 1 ? "" : "s"} averaged into ${w.readings + w.prev_readings - w.n - w.prev_n === 1 ? "its" : "their"} day` : ""})</div>` : ""}
    ${i ? `<p class="interp"><b>${esc(i.conclusion)}</b></p>` : '<div class="empty">No weigh-ins yet.</div>'}
    ${i && w?.avg != null ? bodyDetail(b) : ""}`;
}

// The evidence behind the conclusion, on demand: composition, windows,
// training, unknowns, then Claude's reading of the same evidence if current.
function bodyDetail(b) {
  const i = b.interpretation, ai = b.ai;
  const when = ai && new Date(ai.interpreted_at).toLocaleString("en-AU", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
  const act = b.activity;
  const pair = (x, unit) => x ? `${Math.round(x.last_7_days)}${unit} in the last 7 days vs ${Math.round(x.weekly_avg_prior_21_days)}${unit}/week before` : "–";
  return `<details class="ai-interp"><summary>Detail${ai?.current ? ` · Claude: ${esc(ai.confidence)} confidence` : ""}</summary>
    <p>${esc(i.composition)}${i.meaning ? ` ${esc(i.meaning)}` : ""}</p>
    ${b.windows ? `<div class="caption">Averages: ${b.windows.filter((x) => x.avg != null).map((x) => `${x.days} d ${x.avg.toFixed(1)} kg (${x.days_weighed} days weighed)`).join(" · ")}</div>` : ""}
    ${act ? `<div class="caption">Training: gym ${pair(act.gym_working_sets, " sets")}; running ${pair(act.run_minutes, " min")}.${act.plan_changes_last_14_days?.length ? ` ${act.plan_changes_last_14_days.length} plan change${act.plan_changes_last_14_days.length === 1 ? "" : "s"} in 14 days.` : ""}</div>` : ""}
    ${b.unknown?.length ? `<div class="caption">Unknown: ${b.unknown.map(esc).join("; ")}.</div>` : ""}
    ${ai?.current ? `<div class="caption" style="margin-top:8px">Claude's interpretation (${esc(when)}), possible contributors, hypotheses not diagnoses:</div>
      <ul>${(ai.contributors ?? []).map((c) => `<li>${esc(c)}</li>`).join("")}</ul>
      <p><b>Next:</b> ${esc(ai.next)}</p>${ai.question ? `<p class="caption">Worth knowing: ${esc(ai.question)}</p>` : ""}`
      : ai ? `<div class="caption ai-stale">Claude's interpretation (${esc(when)}) is out of date: the evidence has changed since. It updates on the next sync, budget permitting.</div>`
      : `<p><b>Next:</b> ${esc(i.next)}</p>`}
  </details>`;
}

// Fitness → Training: today's and the next workout, done vs prescribed, active holds.
function renderTrainingSummary(lifting, context) {
  const el = $("trainingSummary");
  if (!lifting?.plan) return (el.innerHTML = `<div class="card-head">${label("Training", "dumbbell", "--gym")}</div><div class="empty">No lifting plan yet.</div>`);
  const t = todayIso();
  const today = lifting.week.find((w) => w.dates.includes(t)) ?? lifting.week.find((w) => w.date === t); // done today, else planned today
  const next = lifting.week.find((w) => w.date > t && !w.dates.length);
  const todayScore = today && lifting.sessions?.find((x) => today.dates.includes(x.date))?.coach_review;
  const holds = lifting.holds ?? [], suggested = lifting.suggested_holds ?? [];
  const provisional = lifting.plan.sessions.flatMap((ps) => ps.parts.flatMap((p) => p.exercises)).filter((e) => e.derived).length;
  el.innerHTML = `<div class="card-head">${label("Training", "dumbbell", "--gym")}<a class="when" href="#training">Training ›</a></div>
    <div class="summary-rows">
      <div><span class="muted">Today</span><b>${today ? esc(today.session) : "Rest day"}</b>${today ? `<span class="caption">${today.dates.length ? `${today.exercises_done} of ${today.exercises_total} exercises recorded${todayScore ? ` · coach ${todayScore.rating}/10${todayScore.state === "in_progress" ? " so far" : ""}` : ""}` : `Planned · not logged yet (${today.exercises_total} exercises)`}</span>` : ""}</div>
      <div><span class="muted">Next</span><b>${next ? esc(next.session) : "Next week"}</b>${next ? `<span class="caption">${esc(relDay(next.date))}</span>` : ""}</div>
    </div>
    ${holds.length ? `<div class="caption hold-note">Suspended on purpose: ${holds.map((h) => esc(h.exercise)).join(", ")}</div>` : ""}
    ${suggested.length ? `<div class="caption hold-note">Hold suggested, not confirmed: ${suggested.map((h) => esc(h.exercise)).join(", ")} (still in the plan until you review it in the <a href="#actionCentre">action centre</a>)</div>` : ""}
    ${provisional ? `<div class="caption">${provisional} prescription${provisional === 1 ? " is" : "s are"} provisional (derived, not confirmed by you).</div>` : ""}
    ${contextDetail("Training detail", context?.training)}`;
}

function renderHealth({ health, weights, insights }) {
  const latest = (key) => [...health].reverse().find((h) => h[key] != null);
  const waiting = health.length ? "No reading yet today" : "Waiting for the first Garmin sync";
  // A missing value today doesn't erase history: the last known value, dated,
  // and the 14-day trend stay visible (v1.4 R14-05).
  const lastKnown = (key, unit = "") => {
    const h = [...health].reverse().find((x) => x[key] != null);
    return h ? `No reading yet today · last ${h[key]}${unit} on ${fmtShort(h.date)}` : waiting;
  };
  // Only today's numbers get a verdict and a gauge. Before today's sync the cards
  // show the last known value, dated, with its trend, and make no recovery claim
  // (v1.5 A3: missing HRV/readiness means no current recovery claim).
  const { readiness: rd, hrv, resting_hr: rhr, load } = insights?.date === todayIso() ? insights : {};
  const sleep = latest("sleep_s");
  const battery = latest("body_battery");
  const w = weights.at(-1);
  const weekAgo = w && [...weights].reverse().find((x) => new Date(x.measured_at) <= new Date(new Date(w.measured_at) - 6 * 86_400_000));

  const sleepTime = sleep && hrMin(sleep.sleep_s);
  const stages = sleep && [["Deep", sleep.deep_s, "--sleep"], ["Light", sleep.light_s, "--hrv"], ["REM", sleep.rem_s, "--ready"], ["Awake", sleep.awake_s, "--weight"]];
  const stageTotal = stages ? stages.reduce((s, [, v]) => s + (v ?? 0), 0) : 0;
  // Readiness factors, weakest first (Garmin's percentages).
  const factors = rd ? [...rd.factors].sort((a, b) => a.pct - b.pct).slice(0, 3) : [];

  // Fitness: how ready you are to train, each number against your own normal.
  $("fitnessCards").innerHTML = [
    metricCard({
      title: "Readiness", icon: "gauge", color: "--ready", date: insights?.date,
      value: rd?.score, viz: rd && ring(rd.score, 100, "--ready", rd.level?.toLowerCase() ?? ""),
      verdict: rd?.verdict,
      caption: rd ? factors.map((f) => `${esc(f.label)} ${f.pct}`).join(" · ") : lastKnown("readiness_score"),
      trend: spark(health, "readiness_score", "--ready"),
    }),
    metricCard({
      title: "HRV", icon: "wave", color: "--hrv", date: insights?.date,
      value: hrv?.value, unit: "ms", viz: hrv && rangeBar({ value: hrv.value, band: hrv.band, mark: hrv.weekly_avg, color: "--hrv" }),
      verdict: hrv?.verdict,
      caption: hrv ? `Overnight${hrv.weekly_avg != null ? ` · 7-day average ${hrv.weekly_avg}` : ""}` : lastKnown("hrv_last_night", " ms"),
      trend: spark(health, "hrv_last_night", "--hrv", (n) => `${n} ms`),
    }),
    metricCard({
      title: "Resting HR", icon: "heart", color: "--heart", date: insights?.date,
      value: rhr?.value, unit: "bpm", viz: rhr && rangeBar({ value: rhr.value, band: rhr.band, mark: rhr.normal, color: "--heart" }),
      verdict: rhr?.verdict,
      caption: rhr?.normal != null ? `Normal ${rhr.normal} bpm, from the last 30 days` : rhr ? "" : lastKnown("resting_hr", " bpm"),
      trend: spark(health, "resting_hr", "--heart", (n) => `${n} bpm`),
    }),
    metricCard({
      title: "Training Load", icon: "load", color: "--load", date: insights?.date,
      value: load?.value, viz: load?.ratio != null && rangeBar({ value: load.ratio, band: load.band, mark: 1, color: "--load", fmt: (n) => `×${n}` }),
      verdict: load?.verdict,
      caption: load?.chronic ? `7-day load vs ${load.chronic} average over 4 weeks` : load ? "7-day load" : lastKnown("acute_load"),
      trend: spark(health, "acute_load", "--load"),
    }),
  ].join("");
  $("trendCards").innerHTML = [
    `<div class="card">
      <div class="card-head">${label("Sleep", "moon", "--sleep")}<span class="when">${sleep ? relDay(sleep.date) : ""}</span></div>
      <div class="metric">
        <div>${sleepTime ? `<span class="big">${sleepTime.h}</span><span class="unit">hr</span> <span class="big">${sleepTime.m}</span><span class="unit">min</span>` : '<span class="big">—</span>'}</div>
        ${sleep?.sleep_score != null ? ring(sleep.sleep_score, 100, "--sleep", `${sleep.sleep_score}`) : ""}
      </div>
      ${stageTotal ? `<div class="stages">${stages.map(([, v, c]) => `<span style="flex:${v ?? 0}; background: var(${c})"></span>`).join("")}</div>
        <div class="legend">${stages.map(([n, v, c]) => `<span><i style="background: var(${c})"></i>${n} ${hm(v)}</span>`).join("")}</div>`
        : `<div class="caption">${waiting}</div>`}
    </div>`,
    metricCard({
      title: "Weight", icon: "scale", color: "--weight", date: w?.measured_at, value: w?.weight_kg?.toFixed(1), unit: "kg",
      caption: weekAgo ? `${w.weight_kg - weekAgo.weight_kg >= 0 ? "+" : "−"}${Math.abs(w.weight_kg - weekAgo.weight_kg).toFixed(1)} kg vs a week earlier` : w ? "Withings scales" : "Waiting for the first Withings weigh-in",
    }),
    metricCard({
      title: "Body Battery", icon: "load", color: "--ready", date: battery?.date,
      value: battery?.body_battery, viz: battery && ring(battery.body_battery, 100, "--ready", `${battery.body_battery}`),
      caption: battery ? `Wake ${battery.body_battery_wake ?? "—"} · high ${battery.body_battery_high ?? "—"} · low ${battery.body_battery_low ?? "—"}` : waiting,
    }),
  ].join("");
}

// ---------- Coach's note (small markdown renderer: headings, bold, lists) ----------

function markdown(md) {
  const inline = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
  let html = "", list = null;
  const closeList = () => { if (list) { html += `</${list}>`; list = null; } };
  for (const raw of md.split("\n")) {
    const line = raw.trim();
    let m;
    if (!line) { closeList(); continue; }
    if ((m = line.match(/^#{1,4}\s+(.*)/))) { closeList(); html += `<h3>${inline(m[1])}</h3>`; continue; }
    if ((m = line.match(/^(?:[-*])\s+(.*)/)) || (m = line.match(/^\d+\.\s+(.*)/))) {
      const type = /^\d/.test(line) ? "ol" : "ul";
      if (list !== type) { closeList(); html += `<${type}>`; list = type; }
      html += `<li>${inline(m[1])}</li>`;
      continue;
    }
    closeList();
    html += `<p>${inline(line)}</p>`;
  }
  closeList();
  return html;
}

// Collapsed by default: the head shows a one-line preview, and opening it shows the full note.
// Summary first: the note's first line shows, the rest opens. A plan change made
// after the note was written is flagged, so old advice isn't taken as current.
function renderNote(note, planChanges = []) {
  if (!note) return;
  const body = note.body.replace(/^#\s.*\n/, ""); // drop Claude's own title line; the card head already says it
  const lines = body.split("\n");
  const first = lines.findIndex((l) => l.replace(/[#*]/g, "").trim().length > 20);
  const preview = first >= 0 ? lines.at(first).replace(/[#*]/g, "").trim().replace(/^(-|\d+\.)\s+/, "") : "";
  const rest = first >= 0 ? lines.filter((_, i) => i !== first).join("\n") : body;
  const later = planChanges.filter((c) => String(c.at).slice(0, 10) > note.date);
  $("note").innerHTML = `<details class="note-details">
    <summary>
      <div class="card-head">${label("Coach's note", "spark", "--coach")}<span class="when">${relDay(note.date)} <span class="chev">›</span></span></div>
      <div class="note-preview">${esc(preview)}</div>
      ${later.length ? `<div class="caption superseded-note">Written ${fmtShort(note.date)}. The plan has changed since (${later.length} change${later.length > 1 ? "s" : ""}, latest ${fmtShort(String(later.at(0).at).slice(0, 10))}), so parts of it may be out of date.</div>` : ""}
    </summary>
    <div class="note-body">${markdown(rest)}</div>
  </details>`;
}

// ---------- Training ----------

// This week is the calendar week (Mon–Sun) containing today, whatever the plan
// says: planned runs come from the plan where there is one, runs done from Garmin.
// While running is paused, planned days from the pause on aren't counted.
function calendarWeek(today) {
  const d = asDate(today), monday = new Date(d);
  monday.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return Array.from({ length: 7 }, (_, i) => { const x = new Date(monday); x.setDate(monday.getDate() + i); return x.toLocaleDateString("en-CA"); });
}

function renderWeek({ days, runs, blockProgress: bp, runningBlock: block }) {
  const today = todayIso();
  const dates = calendarWeek(today);
  const paused = block?.paused_at && block.paused_at <= today ? block : null;
  const isPaused = (date) => paused && date >= paused.paused_at;
  const planned = dates.map((date) => days.find((x) => x.date === date && (x.planned_min || x.planned_km)) ?? null);
  const minutesOn = (date) => Math.round(runs.filter((r) => String(r.date).slice(0, 10) === date).reduce((a, r) => a + Number(r.duration_s ?? 0), 0) / 60);
  const done = dates.reduce((a, date) => a + minutesOn(date), 0);
  const plannedMin = planned.reduce((a, d, i) => a + (d && !isPaused(dates.at(i)) ? Number(d.planned_min ?? 0) : 0), 0);
  const blockWeek = bp?.week && dates.some((date) => date >= block.start && date <= block.end);
  const title = paused ? `Running paused since ${fmtShort(paused.paused_at)}${paused.pause_reason ? ` · ${paused.pause_reason}` : ""}`
    : blockWeek ? `${bp.label} · Week ${bp.week} of ${bp.weeks_total} · ${bp.week_kind === "deload" ? "Deload" : "Build"}`
    : "No running plan this week";
  const dot = (date, d) => {
    if (d && isPaused(date)) return "paused";
    if (d) return runStatus(d);
    return minutesOn(date) ? "done" : "";
  };
  $("weekCard").innerHTML = `
    <div class="card-head">${label("This week", "run", "--run")}<span class="when">${fmtShort(dates.at(0))} – ${fmtShort(dates.at(-1))}</span></div>
    <div class="block-title">${esc(title)}</div>
    <div class="week-total"><span class="big">${done}</span><span class="unit">${plannedMin ? `of ${plannedMin} min` : "min run"}</span></div>
    ${plannedMin ? `<div class="progress"><span style="width:${Math.min(100, (done / plannedMin) * 100)}%"></span></div>` : ""}
    <div class="week">${dates.map((date, i) => { const d = planned.at(i); const ran = minutesOn(date); return `
      <div class="day${date === today ? " today" : ""}"${d ? ` title="${esc([d.gym, d.run_type].filter(Boolean).join(" · "))}"` : ""}>
        ${asDate(date).toLocaleDateString(undefined, { weekday: "short" })}
        <b>${asDate(date).getDate()}</b>
        <div class="km">${ran ? `${ran}′` : d?.planned_min && !isPaused(date) ? `${d.planned_min}′` : ""}</div>
        <div class="status ${dot(date, d)}"></div>
      </div>`; }).join("")}</div>`;

  const next = days.find((d) => d.date >= today && isUpcomingRun(d));
  // The one line shown while Running is collapsed.
  $("runningSummary").textContent = paused
    ? `Paused since ${fmtShort(paused.paused_at)}${done ? ` · ${done} min this week` : ""}`
    : [plannedMin ? `${done} of ${plannedMin} min this week` : `${done} min this week`, next ? `next ${relDay(next.date)}` : "nothing planned"].join(" · ");
  if (paused) return renderPaused(paused);
  $("nextCard").innerHTML = `
    <div class="card-head">${label("Next run", "run", "--run")}<span class="when">${next ? relDay(next.date) : ""}</span></div>
    ${next ? `
      <div class="big">${next.planned_min ?? next.planned_km}<span class="unit">${next.planned_min ? "min" : "km"}</span></div>
      <div class="caption" style="font-size:15px;color:var(--text);font-weight:600">${esc(next.run_type ?? "Run")}</div>
      <div class="caption">${esc([next.planned_min && next.planned_km ? `≈${next.planned_km} km` : "", next.hr_guide, next.shoe].filter(Boolean).join(" · "))}</div>
      ${next.notes ? `<div class="caption">${esc(next.notes)}</div>` : ""}
      <div class="caption">${esc(next.gym ? `Gym that morning: ${next.gym}` : "")}</div>`
    : '<div class="empty">No run planned yet.</div>'}
    ${block ? `<details class="pause-form"><summary class="muted">Pause running…</summary>
      <form id="pauseForm">
        <label>Why <input name="reason" required maxlength="300" placeholder="e.g. knee, waiting for it to settle after leg day"></label>
        <label>Review on <input name="review" type="date"></label>
        <button class="btn" type="submit">Pause</button>
      </form></details>` : ""}`;
  const form = $("pauseForm");
  if (form) form.onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(form);
    await coachApi("/running/pause", "POST", { from: todayIso(), reason: f.get("reason"), review: f.get("review") || null });
    location.reload();
  };
}

// While running is paused the Next run card says so, with the reason, the review
// date and a Resume button. Nothing is scored as missed until it's resumed.
function renderPaused(b) {
  $("nextCard").innerHTML = `
    <div class="card-head">${label("Running paused", "run", "--run")}<span class="when">since ${fmtShort(b.paused_at)}</span></div>
    <div class="caption" style="font-size:15px;color:var(--text);font-weight:600">${esc(b.pause_reason ?? "")}</div>
    <div class="caption">${b.pause_review ? `Review on ${fmtShort(b.pause_review)}. ` : ""}Planned runs from ${fmtShort(b.paused_at)} aren't counted as missed.</div>
    <button class="btn" id="resumeRunning" style="margin-top:10px">Resume running</button>`;
  $("resumeRunning").onclick = async () => { await coachApi("/running/resume", "POST"); location.reload(); };
}

// Coach → Running plan: the current block's rules, then week by week with the
// coach's comment under each run. Opens on the week containing today.
function renderPlan({ weeks, days, runningBlock }) {
  if (!weeks.length) return ($("planList").innerHTML = '<div class="empty">No plan imported yet.</div>');
  const today = todayIso();
  const b = runningBlock;
  if (b) {
    const day = Math.floor((asDate(today) - asDate(b.start)) / 86_400_000) + 1;
    const total = Math.floor((asDate(b.end) - asDate(b.start)) / 86_400_000) + 1;
    const next = days.find((d) => d.date >= today && isUpcomingRun(d));
    $("runPlanWhen").innerHTML = `${esc(b.name)} · day ${Math.min(day, total)} of ${total}${next ? ` · next ${asDate(next.date).toLocaleDateString(undefined, { weekday: "short" })} ${next.planned_min ? `${next.planned_min} min` : `${next.planned_km} km`}` : ""} <span class="chev">›</span>`;
    $("blockInfo").innerHTML = `
      <div class="block-info">
        <div class="row-title">${esc(b.name)} · ${fmtShort(b.start)} – ${fmtShort(b.end)}</div>
        ${b.summary ? `<p>${esc(b.summary)}</p>` : ""}
        ${b.success ? `<p><strong>Success measure:</strong> ${esc(b.success)}</p>` : ""}
        ${b.rules?.length ? `<details><summary>Block rules (${b.rules.length})</summary><ul>${b.rules.map((r) => `<li>${esc(r)}</li>`).join("")}</ul></details>` : ""}
      </div>`;
  }

  let i = weeks.findIndex((w) => today >= w.start_date && today <= w.end_date);
  if (i === -1) i = weeks.length - 1;
  const statusColor = { done: "--ok", flag: "--warn", missed: "--bad" };

  const show = () => {
    const w = weeks[i];
    $("weekTitle").textContent = `${w.block && w.block !== "Comeback" ? `${w.block} · ` : ""}${w.label} · ${fmtShort(w.start_date)} – ${fmtShort(w.end_date)}`;
    const weekMin = days.filter((d) => d.week_start === w.start_date).reduce((sum, d) => sum + (d.planned_min ?? 0), 0);
    $("weekSummary").textContent = [weekMin ? `${weekMin} min planned` : w.planned_total_km != null ? `${w.planned_total_km} km planned` : "", w.summary ?? ""].filter(Boolean).join(" · ");
    $("prevWeek").disabled = i === 0;
    $("nextWeek").disabled = i === weeks.length - 1;
    $("planList").innerHTML = days.filter((d) => d.week_start === w.start_date).map((d) => {
      const isRun = isRunDay(d);
      // On run days the coach's comment is the point, so it's shown in full;
      // on other days it sits behind a toggle.
      const comment = !d.notes ? "" : isRun
        ? `<div class="comment">${esc(d.notes)}</div>`
        : `<details><summary>Coach's note</summary><p>${esc(d.notes)}</p></details>`;
      return `
      <div class="row${d.date === today ? " row-today" : ""}">
        <div class="row-date"><b>${asDate(d.date).toLocaleDateString(undefined, { weekday: "short" })}</b>${fmtShort(d.date)}</div>
        <div class="row-main">
          <div class="row-title">${esc(isRun ? `${d.run_type ?? "Run"} · ${planText(d)}` : "No run")}
            ${isRun ? `<span class="chip" style="--c: var(${RUN_STATUS_COLOR[runStatus(d)] ?? "--muted"})">${runStatus(d)}</span>` : ""}</div>
          <div class="row-detail">${esc([d.gym && `Gym: ${d.gym}`, isRun && d.hr_guide, isRun && d.shoe].filter(Boolean).join(" · "))}</div>
          ${comment}
        </div>
        <div class="row-side">${d.actual_min != null ? `${d.actual_min} min` : ""}
          <div class="muted">${d.actual_km != null ? `${d.actual_km} km` : ""}${d.actual_hr ? ` · <span class="${d.actual_hr > HR_GUIDE ? "hot" : ""}">${d.actual_hr} bpm</span>` : ""}</div>
          ${d.actual_date && d.actual_date !== d.date ? `<div class="muted">done ${asDate(d.actual_date).toLocaleDateString(undefined, { weekday: "short" })}</div>` : ""}</div>
      </div>`;
    }).join("");
  };
  $("prevWeek").onclick = () => { i--; show(); };
  $("nextWeek").onclick = () => { i++; show(); };
  show();
}

// Who changed the plan, what and why (from plan_changes), newest first.
function renderPlanChanges(changes) {
  const fmtVal = (o) => Object.entries(o ?? {}).map(([k, v]) => `${k.replace(/_/g, " ")}: ${v ?? "—"}`).join(", ");
  $("changesSummary").textContent = `Plan change log${changes.length ? ` (${changes.length} recent)` : ""}`;
  $("planChanges").innerHTML = changes.length ? changes.map((c) => `
    <div class="row">
      <div class="row-date"><b>${relDay(c.at.slice(0, 10))}</b>${new Date(c.at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}</div>
      <div class="row-main">
        <div class="row-title">${esc(c.action.replace(/_/g, " "))} · ${esc(c.target)}</div>
        <div class="row-detail">${esc(c.reason)} — ${esc(c.author)}</div>
        ${c.action === "create_block" ? "" : `<div class="row-detail">${c.before ? `${esc(fmtVal(c.before))} → ` : ""}${esc(fmtVal(c.after))}</div>`}
      </div>
    </div>`).join("") : '<div class="empty">No edits since the plan moved online.</div>';
}

// ---------- Lifting (plan vs JEFIT sessions, from src/lifting/analysis.js) ----------

const LIFT_STATUS = {
  on_plan: ["on plan", "--ok"], progress_ready: ["ready to add load", "--run"],
  below_range: ["below range", "--warn"], under_load: ["under load", "--warn"], missed: ["missed", "--bad"],
  fewer_sets: ["fewer sets", "--muted"],
};
const liftChip = (status) => { const [t, c] = LIFT_STATUS[status] ?? [status, "--muted"]; return `<span class="chip" style="--c: var(${c})">${t}</span>`; };
const progressText = (p) => (!p ? "" : `<span class="${["load_up", "reps_up"].includes(p.kind) ? "up" : ["load_down", "reps_down"].includes(p.kind) ? "down" : "muted"}">${esc(p.text)}</span>`);
const prescription = (e) => `${e.load_kg != null ? `${e.load_note && /about/.test(e.load_note) ? "~" : ""}${e.load_kg} kg ` : ""}${e.sets_min === e.sets_max ? e.sets_min : `${e.sets_min}–${e.sets_max}`} × ${e.reps_min}–${e.reps_max}${e.load_note && !/about/.test(e.load_note) ? ` (${e.load_note})` : ""}`;

// The most recent time an exercise was done in a plan session (sessions are newest first).
function lastTimeFor(sessions, sessionName, exName) {
  for (const s of sessions) {
    if (s.plan_session !== sessionName) continue;
    const e = s.exercises.find((x) => x.exercise === exName);
    if (e) return { ...e, date: s.date };
  }
  return null;
}

// Training → Next gym workout: the first session this week not trained yet
// (today's counts once it's logged), else next week's first. Each exercise
// shows its next target from last time, or the prescription.
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
// Hold status comes from the server on each plan exercise (src/memory/store.js
// holdFor, by name or alias): e.held = confirmed (suspended), e.suggested_hold =
// suggested and not confirmed (shown, changes nothing), e.derived = provisional.
const exerciseNote = (e) => e.held ? "" : e.suggested_hold
  ? `<span class="chip" style="--c: var(--attention)" title="${esc(e.suggested_hold.text)}">hold suggested</span>`
  : e.derived ? `<span class="chip" style="--c: var(--warn)" title="${esc(e.derived)}">provisional</span>` : "";

// Gym comments on workouts from this date on were written (or rewritten) with the
// current set definition (src/lifting/totals.js: drops counted separately).
// Earlier ones are kept as written and labelled, not rewritten (v1.4 QA-02).
const CURRENT_SET_COUNT_FROM = "2026-11-28";

function renderNextGym(lifting) {
  const card = $("nextGymCard");
  const head = (when = "") => `<div class="card-head">${label("Next gym workout", "dumbbell", "--gym")}<span class="when">${when}</span></div>`;
  if (!lifting?.plan) return (card.innerHTML = `${head()}<div class="empty">No lifting plan yet.</div>`);
  const { plan, week, sessions } = lifting;
  const today = asDate(todayIso());
  const todayIdx = today.getDay() || 7; // Sunday ends the week
  const monday = new Date(today); monday.setDate(today.getDate() - todayIdx + 1);
  const idx = (wd) => WEEKDAYS.indexOf(wd) || 7;
  const todays = week.find((w) => idx(w.weekday) === todayIdx && w.dates.length);
  const upcoming = week.find((w) => idx(w.weekday) >= todayIdx && !w.dates.length);
  const name = upcoming?.session ?? plan.sessions[0].name;
  const ps = plan.sessions.find((x) => x.name === name);
  const date = new Date(monday); date.setDate(monday.getDate() + idx(ps.weekday) - 1 + (upcoming ? 0 : 7));
  const iso = date.toLocaleDateString("en-CA");
  card.innerHTML = `${head(relDay(iso))}
    <div class="block-title">${esc(ps.name)}</div>
    ${ps.parts.flatMap((part) => part.exercises).map((e) => {
      const last = lastTimeFor(sessions, ps.name, e.name);
      return `<div class="next-ex${e.held ? " suspended" : ""}"><span>${esc(e.name)} ${exerciseNote(e)}</span><span class="muted">${esc(e.held ? e.held.text_shown : last ? last.next.text : prescription(e))}</span></div>`;
    }).join("")}
    ${ps.parts.some((p) => p.exercises.some((e) => e.suggested_hold)) ? `<div class="caption hold-note">Hold suggested, not confirmed: ${ps.parts.flatMap((p) => p.exercises.filter((e) => e.suggested_hold)).map((e) => esc(e.suggested_hold.text.replace(/\.\s*$/, ""))).join("; ")}. <a href="#actionCentre">Review it in the action centre</a>. Until then the plan applies as written.</div>` : ""}
    ${ps.parts.some((p) => p.exercises.some((e) => e.derived)) ? `<div class="caption">Provisional: derived from your latest sessions and not yet confirmed by you.</div>` : ""}
    ${todays ? `<div class="caption">Today: ${esc(todays.session)}, ${todays.state === "done" ? "done" : `${todays.exercises_done} of ${todays.exercises_total} exercises done`}</div>` : ""}`;
}

// Coach → Lifting plan: the block, key lifts, this week vs the template, and each
// session's prescriptions with the last result and the next target.
function renderLiftingPlan(lifting) {
  if (!lifting?.plan) return;
  const { plan, block, week, sessions } = lifting;
  $("liftingWhen").innerHTML = `${esc(block?.name ?? "Lifting")} · week ${block?.week ?? "–"} <span class="chev">›</span>`;
  const latestFor = (sessionName, exName) => lastTimeFor(sessions, sessionName, exName);
  const stateColor = { done: "--ok", in_progress: "--run", partial: "--warn", missed: "--bad", not_yet: "--muted" };
  const stateText = (w) => ({ done: "done", in_progress: `in progress ${w.exercises_done}/${w.exercises_total}`, partial: `${w.exercises_done}/${w.exercises_total}`, missed: "missed" })[w.state] ?? "";
  const draw = (name) => {
    const ps = plan.sessions.find((s) => s.name === name);
    $("liftingPlan").innerHTML = `
      ${block ? `<div class="block-info">
        <div class="row-title">${esc(block.name)} · week ${block.week} · since ${fmtShort(block.start)}</div>
        <p>${esc(block.method ?? "")}</p>
        <div class="tiles">${block.key_lifts.map((k) => `<div class="tile"><div class="tile-title">${esc(k.name)}</div>
          <div class="tile-value">${k.latest.kg}<span class="unit">kg</span></div>
          <span class="delta" style="--c: var(${k.change_pct > 0 ? "--ok" : "--muted"})">${k.change_pct > 0 ? "▲" : ""} ${k.change_pct}% since ${fmtShort(k.first.date)} (${k.first.kg} kg)</span></div>`).join("")}</div>
        <details><summary>How this block was worked out</summary><p>${esc(block.detected_from_history ?? "")}</p></details>
      </div>` : ""}
      <div class="caption">This week</div>
      <div class="lift-week">${week.map((w) => `<button class="lift-day${w.session === name ? " on" : ""}" data-s="${esc(w.session)}">
        <b>${esc(w.weekday)}</b>${esc(w.session)}<span class="dot" style="--c: var(${stateColor[w.state]})"></span>
        <small>${stateText(w)}</small></button>`).join("")}</div>
      <div class="row-title" style="margin-top:12px">${esc(ps.name)} · ${esc(ps.variation ?? "")}</div>
      ${ps.parts.map((part) => `
        ${ps.parts.length > 1 ? `<div class="caption"><strong>${esc(part.name)}</strong></div>` : ""}
        <div class="table-scroll"><table class="weeks lift-table">
          <tr><th>Exercise</th><th>Prescription</th><th>Last time</th><th>Next</th></tr>
          ${part.exercises.map((e) => {
            const last = latestFor(ps.name, e.name);
            return `<tr><td>${esc(e.name)} ${exerciseNote(e)}</td>
              <td>${esc(prescription(e))}</td>
              <td>${last ? `${esc(last.done)}<br>${liftChip(last.status)}` : '<span class="muted">—</span>'}</td>
              <td>${e.held ? esc(e.held.text_shown) : last ? esc(last.next.text) : ""}</td></tr>`;
          }).join("")}
        </table></div>`).join("")}
      ${plan.sessions.some((s) => s.parts.some((p) => p.exercises.some((e) => e.derived))) ? '<div class="caption"><span class="chip" style="--c: var(--warn)">provisional</span> prescriptions were derived from your latest session and aren\'t confirmed: confirm them in Coach › Action centre, or change them through Claude.</div>' : ""}
      <div class="caption">Updated ${relDay(plan.updated_at.slice(0, 10))} by ${esc(plan.updated_by)} · rest day: ${esc(plan.rest_day?.note ?? "Sunday")}</div>
      <a class="btn" href="/api/lifting.xlsx">Download program spreadsheet (.xlsx)</a>
      ${lifting.changes?.length ? `<details class="changes"><summary>Plan change history (${lifting.changes.length})</summary>${lifting.changes.map((c) => `
        <div class="change"><b>${fmtShort(String(c.at).slice(0, 10))}</b> ${esc(c.target)}: ${esc(changeText(c))} <span class="muted">· ${esc(c.author)}${c.reason ? ` · ${esc(c.reason)}` : ""}</span></div>`).join("")}</details>` : ""}`;
    $("liftingPlan").querySelectorAll(".lift-day").forEach((b) => (b.onclick = () => draw(b.dataset.s)));
  };
  // Open on today's planned session, or the first one.
  const todayWd = asDate(todayIso()).toLocaleDateString("en-AU", { weekday: "short" }).slice(0, 3);
  draw((plan.sessions.find((s) => s.weekday === todayWd) ?? plan.sessions[0]).name);
}

// "load_kg 60 → 62.5" from a plan change's before/after.
const changeText = (c) => Object.keys(c.after ?? {}).filter((k) => !Array.isArray(c.after[k])).map((k) => `${k.replace(/_/g, " ")} ${c.before?.[k] ?? "–"} → ${c.after[k]}`).join(", ") || c.action.replace(/_/g, " ");

// "2 parts, 06:59 and 11:26" or "part 1 Tue, part 2 Wed".
const partsText = (parts) => parts.every((p) => p.date === parts[0].date)
  ? `${parts.length} parts, ${parts.map((p) => p.time).join(" and ")}`
  : parts.map((p, i) => `part ${i + 1} ${asDate(p.date).toLocaleDateString("en-AU", { weekday: "short" })}`).join(", ");
const isoDaysAgo = (n) => { const d = asDate(todayIso()); d.setDate(d.getDate() - n); return d.toLocaleDateString("en-CA"); };

// Gym → Sets this week: working sets per muscle, done so far (solid) and still
// to come in the plan sessions not done yet (light).
function renderWeekVolume(wv) {
  const card = $("weekVolume");
  if (!wv?.muscles?.length) return (card.hidden = true);
  card.hidden = false;
  const max = Math.max(...wv.muscles.map((m) => m.total), 1);
  const done = wv.muscles.reduce((a, m) => a + m.done, 0);
  const planned = wv.muscles.reduce((a, m) => a + m.planned, 0);
  card.innerHTML = `
    <div class="card-head">${label("Sets this week", "dumbbell", "--gym")}<span class="when">since Mon ${fmtShort(wv.from)}</span></div>
    ${wv.muscles.map((m) => `<div class="vol-row">
      <span class="vol-name">${esc(m.muscle)}</span>
      <span class="vol-bar"><span class="vol-done" style="width:${(m.done / max) * 100}%"></span><span class="vol-planned" style="width:${(m.planned / max) * 100}%"></span></span>
      <span class="vol-num"><b>${m.done}</b>${m.planned ? `<span class="muted"> + ${m.planned}</span>` : ""}${m.done_secondary ? `<span class="vol-sec" title="Secondary work this week, counted at ${wv.secondary_weight} of a set">+${m.done_secondary} sec.</span>` : ""}</span>
    </div>`).join("")}
    <div class="caption"><b>${done}</b> working sets done${wv.sessions_left.length ? `, ${planned} still to come in ${esc(wv.sessions_left.join(", "))}` : ""}. Warm-ups and drop sets aren't counted.
      "sec." is secondary work (e.g. chest on close-grip bench), counted as ${wv.secondary_weight} of a set: an estimate, not a measurement, and kept out of the main count.</div>`;
}

// Gym: each workout as its plan session (two-part workouts joined), every exercise against the plan,
// progress since last time, and the coach's comment. Latest 4, rest behind a toggle.
function renderLiftSessions(lifting) {
  if (!lifting?.sessions?.length) return;
  renderWeekVolume(lifting.week_volume);
  const nf = (n) => Math.round(n).toLocaleString("en-AU");
  const signed = (n) => `${n > 0 ? "+" : ""}${n}%`;
  // A session reads like a coach's summary: the headline numbers, the coach's
  // overall take, then each lift today against the last time this session was done.
  const stats = (s) => {
    const t = s.totals;
    if (!t) return "";
    const v = t.vs_last;
    return `<div class="lift-stats">
      ${score(s)}
      <div><span class="stat-label">Working volume</span><b>${nf(t.working_volume_kg ?? t.volume_kg)} kg</b>${v ? `<span class="${v.volume_pct >= 0 ? "up" : "down"}">${signed(v.volume_pct)} vs ${fmtShort(v.date)}</span>${v.same_exercises_pct != null && Math.abs(v.same_exercises_pct - v.volume_pct) >= 5 ? `<span class="muted">${signed(v.same_exercises_pct)} on the same exercises</span>` : ""}` : ""}</div>
      <div><span class="stat-label">Working sets</span><b>${t.working_sets}</b>${t.drop_sets ? `<span class="muted">+ ${t.drop_sets} drop set${t.drop_sets > 1 ? "s" : ""}${t.drop_volume_kg != null ? `, ${nf(t.drop_volume_kg)} kg` : ""}</span>` : ""}${t.drop_sets && t.drop_volume_kg != null ? `<span class="muted">total ${nf((t.working_volume_kg ?? t.volume_kg) + t.drop_volume_kg)} kg with drops</span>` : ""}</div>
      ${t.working_reps ? `<div><span class="stat-label">Reps</span><b>${t.working_reps}</b><span class="muted">in working sets</span></div>` : ""}
      ${t.minutes ? `<div><span class="stat-label">Duration</span><b>${t.minutes} min</b></div>` : ""}
    </div>`;
  };
  // The coach's score sits first in the stats row; "so far" while in progress.
  const score = (s) => {
    const r = s.coach_review;
    if (!r) return "";
    return `<div class="lift-score"><span class="stat-label">Coach's score</span><b>${r.rating}<span class="unit">/10</span></b>${r.state === "in_progress" ? '<span class="muted">so far</span>' : ""}</div>`;
  };
  // The coach's discussion, what's left to do today, and next time.
  const review = (s) => {
    const r = s.coach_review;
    if (!r) return (s.coach_comments ?? []).map((c, i, all) => `<div class="comment lift-comment">${all.length > 1 ? `<strong>Part ${i + 1}${i ? "" : " on its own"}</strong>` : ""}${markdown(c)}</div>`).join("")
      + (s.coach_comments?.length && s.date < CURRENT_SET_COUNT_FROM ? `<div class="caption">This comment was written at the time, before 2 Dec 2026, when drop sets were still counted as working sets. Its set counts can differ from the totals above, which use the current definition.</div>` : "");
    const when = new Date(r.reviewed_at).toLocaleString("en-AU", { weekday: "short", hour: "numeric", minute: "2-digit" });
    return `<div class="comment lift-comment">
        <p class="review-headline"><b>${esc(r.headline)}</b></p>
        ${markdown(r.discussion)}
        ${r.still_to_do?.length ? `<div class="still-to-do"><b>Still to do${s.state === "in_progress" ? " today" : ""}</b><ul>${r.still_to_do.map((x) => `<li><b>${esc(x.exercise)}</b>: ${esc(x.target)}</li>`).join("")}</ul></div>` : ""}
        ${r.next_time ? `<p><b>Next time:</b> ${esc(r.next_time)}</p>` : ""}
        <div class="caption">Coach's review, ${esc(when)}${r.state === "in_progress" ? ", written mid-workout; it updates as more sets sync" : ""}.</div>
      </div>`;
  };
  const verdictFor = (s, name) => s.coach_review?.assessments?.find((a) => a.exercise === name)?.verdict;
  const summaryLine = (s) => {
    const m = s.summary;
    const vs = s.totals?.vs_last ? ` vs ${fmtShort(s.totals.vs_last.date)}` : "";
    if (!m) return "";
    return [m.improved && `${m.improved} up`, m.same && `${m.same} same`, m.down && `${m.down} lighter`].filter(Boolean).join(" · ") + (m.improved || m.same || m.down ? vs : "");
  };
  // Name what's not done rather than a bare "partial": most workouts skip one or two lines.
  const notDone = (s) => { const m = (s.missing ?? []).map((x) => x.exercise); return m.length <= 2 ? `${m.join(", ")} not done` : `${m.length} planned exercises not done`; };
  const stateBadge = (s) => s.state === "in_progress" ? `<span class="chip" style="--c: var(--run)">in progress</span> ${esc(notDone(s))} · `
    : s.state === "partial" ? `<span class="muted">${esc(notDone(s))}</span> · ` : "";
  const card = (s) => `
    <details class="lift-session"${s === lifting.sessions[0] ? " open" : ""}>
      <summary>
        <div class="row-date"><b>${relDay(s.date)}</b>${fmtShort(s.date)}</div>
        <div class="row-main">
          <div class="row-title">${esc(s.plan_session ?? s.jefit_name ?? "Workout")}${s.plan_session && s.planned_weekday && asDate(s.date).toLocaleDateString("en-AU", { weekday: "short" }).slice(0, 3) !== s.planned_weekday ? ` <span class="muted">(planned ${s.planned_weekday})</span>` : ""}</div>
          <div class="row-detail">${s.coach_review ? `<b>${s.coach_review.rating}/10</b> · ` : ""}${stateBadge(s)}${s.parts ? `${esc(partsText(s.parts))} · ` : ""}${summaryLine(s)}${s.totals?.minutes ? ` · ${s.totals.minutes} min` : ""}</div>
        </div>
        <span class="chev">›</span>
      </summary>
      ${stats(s)}
      ${review(s)}
      <div class="table-scroll"><table class="weeks lift-table">
        <tr><th>Exercise</th><th>Today</th><th>${s.totals?.vs_last ? `vs ${fmtShort(s.totals.vs_last.date)}` : "vs last time"}</th><th>${s.superseded_by ? `Next time <span class="muted">(superseded ${fmtShort(s.superseded_by)})</span>` : "Next time"}</th></tr>
        ${s.exercises.map((e) => `<tr><td><button class="linkish" data-exercise="${esc(e.exercise)}">${esc(e.exercise)}</button>${verdictFor(s, e.exercise) ? `<div class="verdict">${esc(verdictFor(s, e.exercise))}</div>` : ""}</td>
          <td>${esc(e.done)}${e.drops ? `<div class="muted">drop ${esc(e.drops)}</div>` : ""}</td>
          <td>${progressText(e.progress && { ...e.progress, text: e.progress.text.replace(/ vs \d+ \w+$/, "") })}</td>
          <td class="${s.superseded_by ? "superseded" : ""}">${e.status === "progress_ready" ? liftChip(e.status) + " " : ""}${esc(e.next.text)}${e.next.suspended ? "" : ` ${exerciseNote({ derived: e.provisional, suggested_hold: e.suggested_hold })}`}${e.next.clarify && !s.superseded_by ? `<div class="clarify">${esc(e.next.clarify)}</div>` : ""}</td></tr>`).join("")}
      </table></div>
      ${s.missing?.length ? `<div class="caption">Not done: ${esc(s.missing.map((m) => m.exercise).join(", "))}${s === lifting.sessions[0] && !s.parts && s.date >= isoDaysAgo(1) ? ". If you do these as a part 2 today or tomorrow, it joins this workout." : ""}</div>` : ""}
      ${s.extra?.length ? `<div class="caption">Also done: ${esc(s.extra.join(", "))}</div>` : ""}
    </details>`;
  const rest = lifting.sessions.slice(4);
  const anyProvisional = lifting.sessions.some((s) => s.exercises.some((e) => e.provisional));
  $("gymList").innerHTML = `<div class="card-head">${label("Sessions", "dumbbell", "--gym")}<span class="when">JEFIT · last 14 days · <a href="/api/lifting.xlsx">spreadsheet</a></span></div>`
    + `<div class="caption gym-key">"Next time" targets come from your approved plan${anyProvisional ? '; those marked <span class="chip" style="--c: var(--warn)">provisional</span> were inferred from past sessions and wait for you to confirm them in the <a href="#actionCentre">action centre</a>' : ""}. Drop sets are listed under each exercise and kept out of working sets and working volume.</div>`
    + lifting.sessions.slice(0, 4).map(card).join("")
    + (rest.length ? `<details class="more"><summary>Show ${rest.length} more</summary>${rest.map(card).join("")}</details>` : "");
}

// Latest 4 activities, with a toggle for the rest.
const ACTIVITY_PREVIEW = 4;
function renderActivities(recent) {
  if (!recent.length) return ($("activityList").innerHTML = '<div class="empty">No activities yet. They come from Garmin.</div>');
  const row = (a) => `
    <div class="row">
      <div class="row-date"><b>${relDay(a.date)}</b>${a.start_local.slice(11, 16)}</div>
      <div class="row-main">
        <div class="row-title">${esc(a.name ?? a.type)}</div>
        <div class="row-detail">${esc(a.type.replace(/_/g, " "))}${a.training_effect_label ? ` · ${esc(a.training_effect_label.replace(/_/g, " ").toLowerCase())}` : ""}</div>
      </div>
      <div class="row-side">${a.distance_km ? `${a.distance_km} km` : hm(a.duration_s)}
        <div class="muted">${a.avg_hr ? `<span class="${/running/.test(a.type) && a.avg_hr > HR_GUIDE ? "hot" : ""}">${a.avg_hr} bpm</span>` : ""}</div></div>
    </div>`;
  const rest = recent.slice(ACTIVITY_PREVIEW);
  $("activityList").innerHTML = recent.slice(0, ACTIVITY_PREVIEW).map(row).join("")
    + (rest.length ? `<details class="more"><summary>Show ${rest.length} more</summary>${rest.map(row).join("")}</details>` : "");
}

function renderGym(gym) {
  $("gymList").innerHTML = `<div class="card-head">${label("Sessions", "dumbbell", "--gym")}<span class="when">JEFIT · last 14 days</span></div>` + (gym.length ? gym.map((g) => {
    const sets = g.exercises.reduce((s, e) => s + (e.sets?.length ?? 0), 0);
    return `<div class="row">
      <div class="row-date"><b>${relDay(g.date)}</b></div>
      <div class="row-main">
        <div class="row-title">${esc(g.name ?? "Workout")}</div>
        <div class="tags">${g.exercises.map((e) => `<span class="tag">${esc(e.name)} ×${e.sets?.length ?? 0}</span>`).join("")}</div>
      </div>
      <div class="row-side">${sets}<div class="muted">sets</div></div>
    </div>`;
  }).join("") : '<div class="empty">No JEFIT sessions in the last 14 days.</div>');
}

// ---------- Block review: is the current block working? ----------

// One tile: a value, an optional "of N" target, and the change vs the previous
// 4 weeks. `better` says which direction is good ("up", "down" or null).
function tile(title, value, { of, unit = "", delta, better, dp = 0 } = {}) {
  let change = "";
  if (delta != null && Math.abs(delta) >= 10 ** -dp / 2) {
    const good = better === "up" ? delta > 0 : better === "down" ? delta < 0 : null;
    const color = good == null ? "--muted" : good ? "--ok" : "--attention"; // a worse number is worth a look, not a warning
    change = `<span class="delta" style="--c: var(${color})">${delta > 0 ? "▲" : "▼"} ${Math.abs(delta).toFixed(dp)}</span>`;
  }
  return `<div class="tile">
    <div class="tile-title">${title}</div>
    <div class="tile-value">${value ?? "—"}${value != null && unit ? `<span class="unit">${unit}</span>` : ""}${of != null ? `<span class="unit"> of ${of}</span>` : ""}</div>
    ${change || '<span class="delta">&nbsp;</span>'}
  </div>`;
}

// Block status chip + one cell per block week (runs done / planned). A finished
// week with fewer than half its runs done is "stalled"; two in a row, or the
// block ending, means it's time to plan the next block.
const BLOCK_STATES = {
  on_track: ["On track", "--ok"], at_risk: ["At risk", "--warn"],
  stalled: ["Stalled · new plan due", "--bad"], ended: ["Ended · new plan due", "--bad"],
};
function blockWeeks(status) {
  const [text, color] = BLOCK_STATES[status.state];
  return `
    <div class="caption"><span class="chip" style="--c: var(${color})">${text}</span> ${esc(status.reason ?? "")}</div>
    <div class="block-weeks">${status.weeks.map((w) => `
      <div class="bw ${w.stalled ? "stalled" : w.complete ? "complete" : ""}" title="${esc(`${w.label}: ${fmtShort(w.start)} – ${fmtShort(w.end)}`)}">
        <b>${esc(w.label)}</b>${w.done}/${w.planned}
      </div>`).join("")}</div>`;
}

// One bar pair per block week: planned vs run minutes.
let blockChart;
function drawBlockChart(p) {
  blockChart?.destroy();
  blockChart = new Chart($("blockChart"), {
    type: "bar",
    data: {
      labels: p.weeks.map((w) => `${w.label}${w.kind === "deload" ? " (deload)" : ""}`),
      datasets: [
        { label: "Planned min", data: p.weeks.map((w) => w.planned_min), backgroundColor: css("--track"), borderRadius: 6 },
        { label: "Run min", data: p.weeks.map((w) => w.done_min), backgroundColor: css("--run"), borderRadius: 6 },
      ],
    },
    options: { scales: axes({ y: { beginAtZero: true } }) },
  });
  describeChart($("blockChart"), blockChart, $("blockChart").closest(".card"));
}

function renderBlock(block, progress) {
  const card = $("blockCard");
  const draw = (view) => {
    const b = { current: block.current, last4: block.last4, since: block.sinceStart }[view];
    const prev = view === "last4" ? block.prev4 : null; // deltas only make sense against an equal-length window
    const d = (key) => (prev && b[key] != null && prev[key] != null ? b[key] - prev[key] : null);
    const pct = (a, n) => (n ? `${Math.round((a / n) * 100)}%` : "—");
    card.innerHTML = `
      <div class="card-head">${label("Block review", "spark", "--run")}
        <div class="segmented" id="blockRange">
          ${block.current ? `<button data-v="current" class="${view === "current" ? "on" : ""}">This block</button>` : ""}
          <button data-v="last4" class="${view === "last4" ? "on" : ""}">Last 4 weeks</button>
          <button data-v="since" class="${view === "since" ? "on" : ""}">Since ${fmtShort(block.sinceStart.start)}</button>
        </div>
      </div>
      <div class="tiles">
        ${tile("Planned runs done", b.runs_done, { of: b.runs_planned, delta: d("runs_done"), better: "up" })}
        ${tile("Distance", b.km, { of: `${b.km_planned} km`, delta: d("km"), better: "up", dp: 1 })}
        ${tile("Runs under HR guide", b.runs_under_guide, { of: b.runs, delta: d("runs_under_guide"), better: "up" })}
        ${tile("Avg run HR", b.avg_run_hr, { unit: "bpm", delta: d("avg_run_hr"), better: "down" })}
        ${tile("Gym sessions / week", b.gym_per_week, { delta: d("gym_per_week"), better: null, dp: 1 })}
        ${tile("Readiness", b.readiness, { delta: d("readiness"), better: "up" })}
        ${tile("HRV", b.hrv, { unit: "ms", delta: d("hrv"), better: "up", dp: 1 })}
        ${tile("Resting HR", b.resting_hr, { unit: "bpm", delta: d("resting_hr"), better: "down", dp: 1 })}
        ${tile("Sleep score", b.sleep_score, { delta: d("sleep_score"), better: "up" })}
        ${tile("Weight change", b.weight_change_kg != null ? `${b.weight_change_kg > 0 ? "+" : ""}${b.weight_change_kg}` : null, { unit: "kg" })}
      </div>
      ${view === "current" ? `
        <div class="caption"><strong>${esc(progress?.label ?? b.name)}</strong>${progress?.week ? ` · Week ${progress.week} of ${progress.weeks_total} (${progress.week_kind})` : ""} · day ${Math.min(b.day, b.total_days)} of ${b.total_days} · ${b.runs_done} of ${b.runs_in_block} runs done so far</div>
        <div class="progress"><span style="width:${Math.min(100, (b.runs_done / (b.runs_in_block || 1)) * 100)}%"></span></div>
        <div class="chart chart-small"><canvas id="blockChart"></canvas></div>
        ${b.status ? blockWeeks(b.status) : ""}
        ${b.success ? `<div class="caption">Success measure: ${esc(b.success)}</div>` : ""}`
      : `<div class="caption">Run adherence ${pct(b.runs_done, b.runs_planned)} · ${b.runs} runs logged in total${prev ? " · ▲▼ vs the 4 weeks before" : ""}</div>`}`;
    card.querySelectorAll("#blockRange button").forEach((btn) => (btn.onclick = () => draw(btn.dataset.v)));
    if (view === "current" && progress) drawBlockChart(progress);
  };
  if (block?.sinceStart) draw(block.current ? "current" : "last4");
  else card.innerHTML = `${label("Block review", "spark", "--run")}<div class="empty">No plan imported yet.</div>`;
}

// ---------- Gym plan (current JEFIT routine) ----------

// Sets → "1×12 @ 20 kg · 5×6 @ 30 kg": consecutive identical sets are grouped.
function setSummary(sets) {
  const groups = [];
  for (const st of sets) {
    const last = groups.at(-1);
    if (last && last.reps === st.reps && last.weight_kg === st.weight_kg) last.n++;
    else groups.push({ ...st, n: 1 });
  }
  return groups.map((g) => `${g.n}×${g.reps ?? "?"}${g.weight_kg ? ` @ ${g.weight_kg} kg` : ""}`).join(" · ");
}

function renderGymPlan(plan, lastDone) {
  const card = $("gymPlan");
  if (!plan) {
    $("gymPlanHead").innerHTML = '<span class="label muted">Old JEFIT routine</span>';
    return (card.innerHTML = '<div class="empty">Appears after the next JEFIT sync.</div>');
  }
  // JEFIT's routine from before the lifting plan: kept for reference, not used for any check.
  const oldest = [...plan.days].sort((a, b) => (lastDone[a.name] ?? "").localeCompare(lastDone[b.name] ?? ""))[0];
  $("gymPlanHead").innerHTML = `<span class="label muted">Old JEFIT routine · ${esc(plan.name)}</span>
    <span class="when">reference only, not the current plan <span class="chev">›</span></span>`;
  const draw = (dayName) => {
    const day = plan.days.find((d) => d.name === dayName);
    card.innerHTML = `
      <div class="caption" style="margin: 0 0 8px">${esc(dayName)}: ${lastDone[dayName] ? `last done ${relDay(lastDone[dayName])}` : "not done recently"}</div>
      <div class="pills">${plan.days.map((d) => `<button class="pill${d.name === dayName ? " on" : ""}" data-day="${esc(d.name)}">${esc(d.name)}</button>`).join("")}</div>
      ${day.exercises.map((e, i) => `
        <div class="row">
          <div class="row-date"><b>${i + 1}</b></div>
          <div class="row-main"><div class="row-title">${esc(e.name)}</div><div class="row-detail">${esc(setSummary(e.sets))}</div></div>
          <div class="row-side">${e.sets.length}<div class="muted">sets</div></div>
        </div>`).join("")}`;
    card.querySelectorAll(".pill").forEach((p) => (p.onclick = () => draw(p.dataset.day)));
  };
  draw(oldest.name);
}

// ---------- Charts (Chart.js, styled to match the cards) ----------

function chartDefaults() {
  Chart.defaults.font.family = css("--sans");
  Chart.defaults.color = css("--muted");
  Chart.defaults.borderColor = css("--line");
  Chart.defaults.plugins.legend.labels.usePointStyle = true;
  Chart.defaults.plugins.legend.labels.boxWidth = 6;
  Chart.defaults.plugins.legend.labels.boxHeight = 6;
  Chart.defaults.elements.line.tension = 0.35;
  Chart.defaults.elements.line.borderWidth = 2.2;
  Chart.defaults.elements.point.radius = 0;
  Chart.defaults.elements.point.hoverRadius = 5;
  Chart.defaults.maintainAspectRatio = false;
  Chart.defaults.interaction = { mode: "index", intersect: false };
}

const axes = (extra = {}) => ({
  x: { grid: { display: false }, ticks: { maxTicksLimit: 7 } },
  y: { grid: { color: css("--line") }, border: { display: false }, ...extra.y },
  ...(extra.y1 && { y1: { position: "right", grid: { display: false }, border: { display: false }, ...extra.y1 } }),
});

// Swap a chart's canvas for a short message when there's nothing to plot yet.
function noData(id, datasets, message) {
  if (datasets.some((d) => d.data.some((v) => v != null && v !== 0))) return false;
  $(id).parentElement.innerHTML = `<div class="chart-empty">${message}</div>`;
  return true;
}

// Every chart has the period pills from the dashboard config (src/dashboard-config.js)
// under it. `draw(since)` builds the chart for dates after `since` and returns it.
function rangeChart(id, config, draw) {
  const card = $(id).closest(".card");
  $(id).closest(".chart").insertAdjacentHTML("afterend", `<div class="chart-range"><div class="segmented">${config.chart_ranges
    .map((r) => `<button data-days="${r.days}"${r.days === config.default_range_days ? ' class="on"' : ""}>${esc(r.label)}</button>`).join("")}</div></div>`);
  const buttons = [...card.querySelectorAll(".chart-range button")];
  let chart;
  const show = (days) => { chart?.destroy(); chart = draw(isoDaysAgo(days), days); describeChart($(id), chart, card); };
  for (const b of buttons) b.onclick = () => { buttons.forEach((x) => x.classList.toggle("on", x === b)); show(Number(b.dataset.days)); };
  show(config.default_range_days);
}

// A text description of what a chart shows, for screen readers (v1.4 gate 3):
// the period, and each series' range and latest value.
function describeChart(canvas, chart, card) {
  if (!canvas || !chart?.data) return;
  const title = card?.querySelector(".card-head .label")?.textContent.trim() || "Chart";
  const labels = chart.data.labels ?? [];
  const series = chart.data.datasets.map((d) => {
    if (d.describe) return d.describe;
    const v = d.data.filter((x) => x != null && Number.isFinite(Number(x))).map(Number);
    if (!v.length) return `${d.label}: no data`;
    const r = (x) => Math.round(x * 10) / 10;
    return `${d.label ?? "values"} from ${r(Math.min(...v))} to ${r(Math.max(...v))}, latest ${r(v.at(-1))}`;
  });
  canvas.setAttribute("role", "img");
  canvas.setAttribute("aria-label", `${title}, ${labels[0] ?? ""} to ${labels.at(-1) ?? ""}: ${series.join("; ")}.`);
}

const lineChart = (id, labels, datasets, scales, extra = {}) => new Chart($(id), {
  type: "line",
  data: { labels, datasets: datasets.map((d) => ({ backgroundColor: "transparent", spanGaps: true, ...d })) },
  options: { scales: scales ?? axes(), ...extra },
});
// Rows on local dates after `since` (dates are "YYYY-MM-DD"; timestamps are converted to the local date).
const localDate = (v) => (String(v).length > 10 ? new Date(v).toLocaleDateString("en-CA") : String(v));
const after = (rows, since, key = "date") => rows.filter((r) => localDate(r[key]) > since);
const hours = (s) => (s == null ? null : +(s / 3600).toFixed(2));
const kg = (n) => `${n >= 0 ? "+" : "−"}${Math.abs(n).toFixed(1)} kg`;

// Every local day after `since` up to today, so a missing day shows as a gap.
function calendar(since) {
  const out = [], d = asDate(since), today = todayIso();
  for (d.setDate(d.getDate() + 1); d.toLocaleDateString("en-CA") <= today; d.setDate(d.getDate() + 1)) out.push(d.toLocaleDateString("en-CA"));
  return out;
}
// One value per calendar day: the mean of that day's readings, or null.
function perDay(days, rows, key, dateKey = "date") {
  const by = new Map();
  for (const r of rows) if (r[key] != null) { const d = localDate(r[dateKey]); by.set(d, [...(by.get(d) ?? []), Number(r[key])]); }
  return days.map((d) => (by.has(d) ? by.get(d).reduce((a, v) => a + v, 0) / by.get(d).length : null));
}
// Usual range: mean ± 1 SD of the days 8–90 before today, needing 14 days
// (the same baseline window as the recovery evidence).
function usualRange(rows, key) {
  const from = isoDaysAgo(90), to = isoDaysAgo(7);
  const v = rows.filter((r) => r[key] != null && localDate(r.date) > from && localDate(r.date) <= to).map((r) => Number(r[key]));
  if (v.length < 14) return null;
  const mean = v.reduce((a, x) => a + x, 0) / v.length, sd = Math.sqrt(v.reduce((a, x) => a + (x - mean) ** 2, 0) / v.length);
  const r1 = (x) => Math.round(x * 10) / 10;
  return { lo: r1(mean - sd), hi: r1(mean + sd), mean: r1(mean), n: v.length };
}
// The usual range as a shaded band (a flat line at the top, filled down to the bottom).
const band = (days, u, color, unit) => (u ? [{ label: "Usual range", band: true, describe: `usual range ${u.lo}–${u.hi}${unit ? ` ${unit}` : ""}`,
  data: days.map(() => u.hi), borderWidth: 0, pointRadius: 0, pointHoverRadius: 0, tension: 0, backgroundColor: css(color) + "26",
  fill: { target: { value: u.lo }, above: css(color) + "26" } }] : []);
const BAND_OPTIONS = { plugins: { tooltip: { filter: (i) => !i.dataset.band } } };
const unitTitle = (text) => ({ display: true, text });
function usualNote(id, u, unit) {
  const el = $(id); if (!el) return;
  el.textContent = u ? `Shaded: your usual range, ${u.lo}–${u.hi}${unit ? ` ${unit}` : ""} (mean ± 1 SD of ${u.n} days, 8–90 days ago). Gaps are days with no reading.`
    : "Not enough earlier days for a usual range yet (needs 14). Gaps are days with no reading.";
}

function renderCharts({ weeks, days, health, weights, runs, config }) {
  chartDefaults();
  const garmin = "Waiting for the first Garmin sync";
  // Health charts on a daily calendar (v1.5 A2: genuine time series): a day
  // with no reading is a gap, not skipped, with the usual range shaded.
  const healthChart = (id, sets, scales) => {
    if (noData(id, sets(health.map((x) => x.date)), garmin)) return;
    rangeChart(id, config, (since, span) => {
      const days = calendar(since);
      return lineChart(id, days.map(fmtShort), sets(days, span), scales, BAND_OPTIONS);
    });
  };
  const daily = (days, key, span) => ({ data: perDay(days, health, key), spanGaps: false, pointRadius: span <= 31 ? 2 : 0 });
  const rhrUsual = usualRange(health, "resting_hr"), hrvUsual = usualRange(health, "hrv_last_night"), readyUsual = usualRange(health, "readiness_score");
  healthChart("rhrChart", (days, span) => [
    { label: "Resting HR (bpm)", ...daily(days, "resting_hr", span), borderColor: css("--heart") },
    ...band(days, rhrUsual, "--heart", "bpm"),
  ], axes({ y: { title: unitTitle("bpm") } }));
  healthChart("hrvChart", (days, span) => [
    { label: "HRV (ms)", ...daily(days, "hrv_last_night", span), borderColor: css("--hrv") },
    ...band(days, hrvUsual, "--hrv", "ms"),
  ], axes({ y: { title: unitTitle("ms") } }));
  healthChart("readinessChart", (days, span) => [
    { label: "Readiness", ...daily(days, "readiness_score", span), borderColor: css("--ready") },
    ...band(days, readyUsual, "--ready", ""),
    { label: "Acute load", ...daily(days, "acute_load", span), borderColor: css("--load"), borderDash: [4, 4], yAxisID: "y1" },
  ], axes({ y: { min: 0, max: 100, title: unitTitle("score") }, y1: { title: unitTitle("Garmin load") } }));
  usualNote("rhrNote", rhrUsual, "bpm"); usualNote("hrvNote", hrvUsual, "ms"); usualNote("readinessNote", readyUsual, "");

  // Weight: one mean per day (same-day readings averaged, as in the body
  // evidence) as dots, and the 7-day average as the line.
  if (!noData("weightChart", [{ data: weights.map((w) => w.weight_kg) }], "Waiting for the first Withings weigh-in")) {
    rangeChart("weightChart", config, (since, span) => {
      const days = calendar(since);
      const all = calendar(isoDaysAgo(span + 7));
      const means = perDay(all, weights, "weight_kg", "measured_at");
      const avg7 = all.map((_, i) => { const w = means.slice(Math.max(0, i - 6), i + 1).filter((v) => v != null); return w.length >= 3 ? Math.round((w.reduce((a, v) => a + v, 0) / w.length) * 10) / 10 : null; }).slice(-days.length);
      const shown = means.slice(-days.length);
      const firstLast = avg7.filter((v) => v != null);
      $("weightWhen").textContent = firstLast.length > 1 ? `${kg(firstLast.at(-1) - firstLast[0])} (7-day average)` : "";
      return lineChart("weightChart", days.map(fmtShort), [
        { label: "Daily mean (kg)", data: shown.map((v) => (v == null ? null : Math.round(v * 10) / 10)), showLine: false, pointRadius: span <= 31 ? 2.5 : 1.5, pointBackgroundColor: css("--weight"), borderColor: css("--weight") },
        { label: "7-day average (kg)", data: avg7, borderColor: css("--weight"), borderWidth: 2, spanGaps: false },
      ], axes({ y: { title: unitTitle("kg") } }));
    });
  }

  if (!noData("hrTrendChart", [{ data: runs.map((r) => r.avg_hr) }], "Runs appear here once Garmin is connected")) {
    rangeChart("hrTrendChart", config, (since) => {
      const r = after(runs, since);
      return lineChart("hrTrendChart", r.map((x) => fmtShort(x.date)), [
        { label: "Avg HR", data: r.map((x) => x.avg_hr), borderColor: css("--heart"), pointRadius: 3 },
        { label: "Easy guide", data: r.map(() => HR_GUIDE), borderColor: css("--ok"), borderDash: [3, 4], borderWidth: 1.5 },
      ]);
    });
  }

  // Plan weeks that overlap the period, up to the current week.
  rangeChart("volumeChart", config, (since) => {
    const shown = weeks.filter((w) => String(w.end_date).slice(0, 10) > since && String(w.start_date).slice(0, 10) <= todayIso());
    const actual = shown.map((w) => days.filter((d) => d.week_start === w.start_date).reduce((s, d) => s + (d.actual_km ?? 0), 0));
    return new Chart($("volumeChart"), {
      type: "bar",
      data: {
        labels: shown.map((w) => w.label.replace("Week ", "W")),
        datasets: [
          { label: "Planned", data: shown.map((w) => w.planned_total_km), backgroundColor: css("--track"), borderRadius: 6 },
          { label: "Actual", data: actual, backgroundColor: css("--run"), borderRadius: 6 },
        ],
      },
      options: { scales: axes({ y: { beginAtZero: true } }) },
    });
  });

  const sleepSets = (nights) => [["Deep", "deep_s", "--sleep"], ["Light", "light_s", "--hrv"], ["REM", "rem_s", "--ready"], ["Awake", "awake_s", "--weight"]]
    .map(([l, k, c]) => ({ label: l, data: nights.map((h) => hours(h[k])), backgroundColor: css(c), borderRadius: 4 }));
  if (noData("sleepChart", sleepSets(health), garmin)) return;
  rangeChart("sleepChart", config, (since) => {
    const nights = after(health, since);
    return new Chart($("sleepChart"), {
      type: "bar",
      data: { labels: nights.map((h) => fmtShort(h.date)), datasets: sleepSets(nights) },
      options: { scales: { x: { stacked: true, grid: { display: false } }, y: { stacked: true, border: { display: false }, title: { display: true, text: "hours" } } } },
    });
  });
}

// ---------- Status, alerts, navigation ----------

// Data status: each source's last successful update and any error, the next
// scheduled sync, when the plan was last edited, and a Sync now button.
const SOURCE_LABELS = { garmin: "Garmin", withings: "Withings", jefit: "JEFIT", rules: "Rules engine", review: "Block review", coach: "Coach note", reading: "Morning reading", lifting: "Lifting check", "lift-review": "Gym review" };
const STALE_HOURS = { garmin: 8, withings: 26, jefit: 26 };
let dataStatus = null; // the last /api/status, also shown as Ask's dated sources
function renderStatus(status) {
  dataStatus = status;
  renderAskSources();
  const latest = status.sources.reduce((a, s) => (!a || s.last_ok > a ? s.last_ok : a), null);
  $("lastSync").textContent = latest ? `Updated ${relTime(latest)}` : "Not synced yet";

  let problems = 0;
  const rows = Object.keys(SOURCE_LABELS).map((key) => {
    const s = status.sources.find((x) => x.source === key);
    if (!s) return "";
    const stale = STALE_HOURS[key] && s.last_ok && Date.now() - new Date(s.last_ok) > STALE_HOURS[key] * 3_600_000;
    const color = !s.last_ok_flag ? "--bad" : stale ? "--warn" : "--ok";
    if (color !== "--ok") problems++;
    return `<div class="status-row" title="${esc(s.last_message ?? "")}">
      <span class="dot" style="--c: var(${color})"></span>
      <span class="status-name">${SOURCE_LABELS[key]}</span>
      <span class="muted">${s.last_ok ? relTime(s.last_ok) : "never"}${!s.last_ok_flag ? ` · last try failed: ${esc((s.last_message ?? "").slice(0, 80))}` : stale ? " · stale" : ""}</span>
    </div>`;
  }).join("");
  const edit = status.plan_last_edit;
  // Collapsed: one line with the overall state, the next sync and Sync now. Open: each source.
  $("dataStatus").innerHTML = `
    <summary class="card-head status-line">
      <span class="status-row"><span class="dot" style="--c: var(${problems ? "--warn" : "--ok"})"></span>
        <span class="status-name">Data</span>
        <span class="muted">${problems ? `${problems} source${problems > 1 ? "s" : ""} need${problems > 1 ? "" : "s"} attention` : `up to date${latest ? ` · ${relTime(latest)}` : ""}`}<span class="hide-narrow"> · next sync ${status.next_sync ? clock(status.next_sync) : "—"}</span></span></span>
      <span><button class="btn" id="syncNow" ${status.syncing ? "disabled" : ""}>${status.syncing ? "Syncing…" : "Sync now"}</button><span class="chev">›</span></span>
    </summary>
    <div class="collapsible-body">
      <div class="status-grid">${rows}
        <div class="status-row"><span class="dot" style="--c: var(--run)"></span><span class="status-name">Running plan</span>
          <span class="muted">${edit ? `edited ${relTime(edit.at)} by ${esc(edit.author)}` : "no edits yet"}</span></div>
      </div>
      <div class="caption">Syncs at 6am, 9am, 3pm, 7pm (with the coach) and 10pm</div>
    </div>`;
  // The button sits in the summary, so stop it opening/closing the panel.
  $("syncNow").onclick = (e) => { e.preventDefault(); syncNow(); };
}

// Sync now (needs sign-in), then poll until it's done and reload.
async function syncNow() {
  try {
    const r = await coachApi("/sync", "POST");
    if (!r.started) return alert(r.reason);
    $("syncNow").disabled = true;
    $("syncNow").textContent = "Syncing…";
    const poll = setInterval(async () => {
      const d = await (await fetch("/api/dashboard")).json();
      if (!d.status.syncing) { clearInterval(poll); location.reload(); }
    }, 8000);
  } catch (err) {
    alert(err.message);
  }
}

// Today's check-in: pain during the run and next morning (0–10), RPE (1–10).
// Collapsed to one line: what's logged today, or a prompt; it opens into the form.
function renderCheckin(checkins) {
  const today = todayIso();
  const c = checkins.find((x) => x.date === today) ?? {};
  const pick = (name, max, min = 0) => `<select name="${name}"><option value="">–</option>${Array.from({ length: max - min + 1 }, (_, i) => i + min)
    .map((v) => `<option ${c[name] === v ? "selected" : ""}>${v}</option>`).join("")}</select>`;
  const v = (n) => (n == null || n === "" ? "–" : n); // blank selects come back as ""
  const summary = (x) => `pain ${v(x.pain_during)} during, ${v(x.pain_next_morning)} next morning · RPE ${v(x.rpe)}`;
  const recent = checkins.filter((x) => x.date !== today).slice(0, 5);
  $("checkin").innerHTML = `
    <summary class="card-head">${label("Check-in", "heart", "--coach")}
      <span class="when" id="checkinWhen">${c.date ? `Today: ${summary(c)}` : "Log pain and effort"} <span class="chev">›</span></span></summary>
    <div class="collapsible-body">
      <form id="checkinForm" class="checkin-form">
        <label>Pain during run ${pick("pain_during", 10)}</label>
        <label>Pain this morning ${pick("pain_next_morning", 10)}</label>
        <label>Session RPE ${pick("rpe", 10, 1)}</label>
        <input name="note" placeholder="Note (optional)" value="${esc(c.note ?? "")}">
        <button class="btn" type="submit">Save</button>
      </form>
      <div class="caption">The pain flag in the recovery check depends on this; Garmin doesn't record pain.</div>
      ${recent.length ? `<div class="caption">${recent.map((r) => `${fmtShort(r.date)}: ${summary(r)}`).join("<br>")}</div>` : ""}
    </div>`;
  $("checkinForm").onsubmit = async (e) => {
    e.preventDefault();
    try {
      const values = Object.fromEntries(new FormData(e.target));
      await coachApi("/checkin", "POST", { date: today, ...values });
      $("checkinWhen").innerHTML = `Today: ${summary(values)} <span class="chev">›</span>`;
      $("checkin").open = false;
    } catch (err) { alert(err.message); }
  };
}

// Banner for anything Daniel has to fix himself (expired Garmin session, Withings not connected…).
function renderAlerts(alerts) {
  $("alerts").innerHTML = alerts.map((a, i) => `
    <div class="alert">
      <div class="alert-title">${esc(a.title)}</div>
      <div>${esc(a.detail)}</div>
      ${a.command ? `<div class="alert-cmd"><code id="cmd${i}">${esc(a.command)}</code>
        <button class="btn" onclick="navigator.clipboard.writeText(document.getElementById('cmd${i}').textContent); this.textContent='Copied'">Copy</button></div>` : ""}
      ${a.link ? `<a class="btn" href="${esc(a.link.href)}">${esc(a.link.text)}</a>` : ""}
      ${a.action ? `<button class="btn" data-action="${esc(a.action.id)}">${esc(a.action.text)}</button>` : ""}
    </div>`).join("");
}

// ---------- Sign-in ----------
// Chats, Sync now and check-ins need a signed-in session: a passkey (Face ID /
// Touch ID) or the coach PIN. The server keeps the session in an httpOnly cookie
// for 30 days; the page never stores the PIN.

const storage = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch {} },
};
const webauthn = window.SimpleWebAuthnBrowser;
const canPasskey = () => Boolean(webauthn?.browserSupportsWebAuthn());

async function postJson(url, body) {
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body ?? {}) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error ?? `Request failed (${res.status})`), { status: res.status });
  return data;
}

async function authStatus() {
  const s = await (await fetch("/api/auth/status")).json();
  $("authState").textContent = s.signed_in ? "signed in" : "";
  document.body.classList.toggle("signed-in", !!s.signed_in); // shows the working parts (.owner-only)
  return s;
}

// Resolves once signed in; rejects if Daniel closes the dialog.
let signInWaiters = [];
async function ensureSignedIn(message) {
  const status = await authStatus();
  if (status.signed_in) return;
  return new Promise((resolve, reject) => {
    signInWaiters.push({ resolve, reject });
    $("signInMsg").textContent = message ?? "Chats, Sync now and check-ins need you to sign in.";
    $("passkeyLogin").hidden = !(canPasskey() && status.passkeys.length);
    $("pinLogin").hidden = false;
    $("addPasskeyBox").hidden = true;
    if (!$("signIn").open) $("signIn").showModal();
  });
}
function signedIn() {
  authStatus();
  signInWaiters.forEach((w) => w.resolve());
  signInWaiters = [];
}

function setupSignIn() {
  $("signInClose").onclick = () => {
    $("signIn").close();
    signInWaiters.forEach((w) => w.reject(new Error("Not signed in")));
    signInWaiters = [];
  };
  $("passkeyLogin").onclick = async () => {
    try {
      const optionsJSON = await postJson("/api/auth/passkey/login/options");
      const response = await webauthn.startAuthentication({ optionsJSON });
      await postJson("/api/auth/passkey/login/verify", { response });
      $("signIn").close();
      signedIn();
    } catch (err) { $("signInMsg").textContent = err.message; }
  };
  $("pinLogin").onsubmit = async (e) => {
    e.preventDefault();
    try {
      await postJson("/api/auth/pin", { pin: $("pinInput").value.trim() });
      $("pinInput").value = "";
      // Offer a passkey for next time, unless this device already declined.
      if (canPasskey() && !storage.get("passkeyDeclined")) {
        $("passkeyLogin").hidden = $("pinLogin").hidden = true;
        $("signInMsg").textContent = "";
        $("addPasskeyBox").hidden = false;
      } else $("signIn").close();
      signedIn();
    } catch (err) { $("signInMsg").textContent = err.message; }
  };
  $("addPasskey").onclick = async () => {
    try {
      const optionsJSON = await postJson("/api/auth/passkey/register/options");
      const response = await webauthn.startRegistration({ optionsJSON });
      const name = /iPhone/.test(navigator.userAgent) ? "iPhone" : /iPad/.test(navigator.userAgent) ? "iPad" : /Mac/.test(navigator.userAgent) ? "Mac" : "This device";
      await postJson("/api/auth/passkey/register/verify", { response, name });
      $("signIn").close();
    } catch (err) { $("signInMsg").textContent = err.message; }
  };
  $("skipPasskey").onclick = () => { storage.set("passkeyDeclined", "1"); $("signIn").close(); };
}

// Calls an API that needs sign-in; asks Daniel to sign in and retries once on 401.
async function api(url, method = "GET", body) {
  const call = () => fetch(url, { method, headers: { "Content-Type": "application/json" }, body: body && JSON.stringify(body) });
  let res = await call();
  if (res.status === 401) {
    await ensureSignedIn();
    res = await call();
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status})`);
  return data;
}
const coachApi = (path, method, body) => api(`/api/coach${path}`, method, body);

// ---------- Evidence, in words ----------
// What a finding or action rests on, readable: targets, what was done and when,
// comparable sessions, the reason. The raw record sits behind "Technical detail".

function evidenceLines(type, ev) {
  if (!ev) return [];
  const L = [];
  if (ev.exercise && ev.session) L.push(`${ev.exercise}, ${ev.session}`);
  if (ev.unconfirmed) L.push(...ev.unconfirmed.map((u) => `${u.session}: ${u.exercise}, ${u.load_kg != null ? `${u.load_kg} kg, ` : ""}${u.sets} sets × ${u.reps}`));
  if (ev.prescribed) L.push(`Plan at the time: ${ev.prescribed.load_kg != null ? `${ev.prescribed.load_kg} kg, ` : ""}${ev.prescribed.sets} sets × ${ev.prescribed.reps}`);
  if (ev.workout && ev.done) L.push(`Done ${fmtShort(ev.workout)}: ${ev.done}`);
  if (ev.from && type === "progression") L.push(`Raised on ${fmtShort(ev.from)}`);
  if (ev.best_before) L.push(`Best before: ${ev.best_before}`);
  if (ev.recent) L.push(...ev.recent.map((r) => `${fmtShort(r.date)}: ${r.sets}`));
  if (ev.missed_on) L.push(`Missed on ${ev.missed_on.map(fmtShort).join(", ")} (of ${ev.workouts.map(fmtShort).join(", ")})`);
  if (ev.weeks && ev.planned_per_week != null) L.push(`Plan: ${ev.planned_per_week} sets a week`, ...ev.weeks.map((w) => `Week of ${fmtShort(w.from)}: ${w.done} sets`));
  if (ev.exercises_missing?.length) L.push(`Not done every week: ${ev.exercises_missing.map((x) => `${x.exercise} (${x.session}, ${x.done_in_weeks} of 4 weeks)`).join(", ")}`);
  if (ev.diff != null && ev.margin != null) L.push(`Difference ${ev.diff > 0 ? "+" : ""}${ev.diff} bpm ± ${ev.margin}, from ${ev.recent_n} recent and ${ev.before_n} earlier runs`);
  if (ev.workouts && type === "outcome_review") L.push(...ev.workouts.map((w, i) => `Workout ${i + 1} since: ${w}`));
  if (ev.last_ok !== undefined) L.push(`Last successful sync: ${ev.last_ok ? relTime(ev.last_ok) : "never"}`);
  return L;
}

function evidenceView(type, ev, extra = "") {
  if (!ev) return extra ? `<details class="evidence"><summary class="muted">Evidence</summary>${extra}</details>` : "";
  const lines = evidenceLines(type, ev);
  return `<details class="evidence"><summary class="muted">Evidence</summary>${extra}
    ${lines.length ? `<ul>${lines.map((l) => `<li>${esc(l)}</li>`).join("")}</ul>` : ""}
    <details class="tech"><summary class="muted">Technical detail</summary><pre>${esc(JSON.stringify(ev, null, 1))}</pre></details></details>`;
}

// ---------- Action centre ----------
// Decisions and questions waiting on Daniel, changes being watched, and recent
// decisions with their outcomes. A summary sits at the top of Fitness; the
// detail is in Coach. Approving a change goes through the logged plan store.

const ACTION_BUTTONS = {
  clarification: [["approve", "Change the plan"], ["reject", "Keep the plan"], ["defer", "Ask me next week"]],
  observation: [["approve", "Confirm"], ["reject", "Drop"]],
  planning: [["defer", "Remind me in a week"], ["close", "Done"]],
  investigation: [["close", "Resolved"], ["defer", "Later"]],
  outcome_review: [["close", "Noted"]],
  progression: [["close", "Stop watching"]],
};
const ACTION_LABEL = { clarification: "Question", observation: "Memory", planning: "Planning", investigation: "Data", outcome_review: "Outcome", progression: "Progression" };

function actionItem(a, { buttons = true } = {}) {
  const extra = a.type === "planning" && /next running block/.test(a.title) ? `<button class="btn small" data-action="planNextBlock">Plan with the coach</button>` : "";
  const evidence = a.type === "observation" ? "" : evidenceView(a.type, a.evidence,
    a.review_criteria ? `<p><strong>Success looks like:</strong> ${esc(a.review_criteria)}${a.review_on ? ` (review by ${fmtShort(a.review_on)})` : ""}</p>` : "");
  return `
    <div class="action-item">
      <div class="action-head"><span class="chip" style="--c: var(--muted)">${ACTION_LABEL[a.type] ?? a.type}</span> <b>${esc(a.title)}</b></div>
      ${a.detail ? `<div class="caption">${esc(a.detail)}</div>` : ""}
      ${a.outcome_note && a.status !== "awaiting" ? `<div class="caption">${esc(a.outcome_note)}</div>` : ""}
      ${evidence}
      ${buttons ? `<div class="action-buttons">${extra}${(ACTION_BUTTONS[a.type] ?? []).map(([d, t], i) =>
        `<button class="btn small${i ? " ghost" : ""}" data-decide="${d}" data-id="${a.id}">${t}</button>`).join("")}</div>` : ""}
    </div>`;
}

function renderActions(c, memoryEntries = []) {
  if (!c) return;
  const waiting = [...c.clarifications, ...c.decisions];
  // Grouped by what kind of decision it is, most urgent first; memory confirmations
  // are batched (they inform coaches, they don't change the plan).
  const memory = c.decisions.filter((a) => a.type === "observation");
  const planning = c.decisions.filter((a) => a.type === "planning" || a.type === "investigation");
  const outcomes = c.decisions.filter((a) => a.type === "outcome_review");
  const needs = $("needsYou");
  const count = (n, one, many) => (n ? `<li>${n} ${n === 1 ? one : many}</li>` : "");
  needs.innerHTML = `<div class="card-head">${label("Action centre", "spark", "--accent")}<a class="when" href="#actionCentre">${waiting.length ? `${waiting.length} waiting · ` : ""}Open ›</a></div>
    ${!waiting.length ? '<div class="empty">Nothing needs you right now.</div>' : ""}
    <ul class="needs-list">${planning.map((a) => `<li><b>${esc(a.title)}</b></li>`).join("")}
      ${count(c.clarifications.length, "question about a plan load", "questions about plan loads")}
      ${count(outcomes.length, "result of a change to look at", "results of changes to look at")}
      ${count(memory.length, "memory entry to confirm", "memory entries to confirm")}</ul>`;
  const section = (title, list, opts) => list.length ? `<h4 class="memory-kind">${title}</h4>${list.map((a) => actionItem(a, opts)).join("")}` : "";
  // A group of similar items collapsed to one line: what it is, how many, and a hint.
  const group = (title, list, hint, body = list.map((a) => actionItem(a)).join("")) => list.length ? `<details class="action-group">
      <summary><span class="group-title">${title} (${list.length})</span><span class="group-hint">${hint}</span></summary>${body}</details>` : "";
  // Memory: tick the ones to confirm (selective), or edit one before confirming it.
  const entryFor = (a) => memoryEntries.find((m) => m.id === a.memory_id);
  const memoryItem = (a) => { const m = entryFor(a); return `<div class="memory-pick">
      <label class="pick"><input type="checkbox" class="memory-check" value="${a.id}"> <span class="sr-only">Select: ${esc(a.title)}</span></label>
      <div>${actionItem(a)}${m ? `<details class="pause-form"><summary class="muted">Edit, then confirm…</summary>
        <form data-edit-memory="${m.id}">
          <label>Text <textarea name="text" maxlength="500" rows="2">${esc(m.text)}</textarea></label>
          ${m.kind === "constraint" ? `<label>Holds exercises matching <input name="exercise" maxlength="80" value="${esc(m.exercise ?? "")}" placeholder="leave empty to hold nothing"></label>` : ""}
          <label>Review on <input name="review_on" type="date" value="${esc(m.review_on ?? "")}"></label>
          <button class="btn small" type="submit">Save and confirm</button>
        </form></details>` : ""}</div></div>`; };
  const memorySection = memory.length ? `<details class="action-group memory-batch"><summary><span class="group-title">Memory to confirm (${memory.length})</span><span class="group-hint">tick the ones that are right, or edit one first</span></summary>
      <div class="action-buttons"><button class="btn small" id="confirmSelectedMemory" disabled>Confirm selected</button>
        <button class="btn small ghost" id="selectAllMemory">Select all ${memory.length}</button></div>
      ${memory.map(memoryItem).join("")}</details>` : "";
  const recent = c.recent.map((a) => `<div class="change"><b>${esc(a.title)}</b> · ${esc(a.outcome ? a.outcome.replace("_", " ") : a.status)}${a.outcome_note ? ` · ${esc(a.outcome_note)}` : ""}</div>`).join("");
  $("actionCentre").innerHTML = `
    <div class="card-head">${label("Action centre", "spark", "--accent")}<span class="when">${waiting.length ? `${waiting.length} waiting` : "nothing waiting"}</span></div>
    ${section("Planning", planning)}
    ${section("Results of changes", outcomes)}
    ${group("Questions about plan loads", c.clarifications, c.clarifications.map((a) => esc(a.evidence?.exercise ?? a.title.split(":")[0])).join(", "))}
    ${memorySection}
    ${group("Watching", c.monitoring, "raised loads being checked over the next workouts")}
    ${!waiting.length && !c.monitoring.length ? '<div class="empty">Nothing needs you right now.</div>' : ""}
    ${recent ? `<details class="changes"><summary>Recently decided (${c.recent.length})</summary>${recent}</details>` : ""}`;
  const checks = () => [...document.querySelectorAll(".memory-check")];
  const confirmSel = $("confirmSelectedMemory"), selAll = $("selectAllMemory");
  const refresh = () => { const n = checks().filter((c) => c.checked).length; if (confirmSel) { confirmSel.disabled = !n; confirmSel.textContent = n ? `Confirm ${n} selected` : "Confirm selected"; } };
  checks().forEach((c) => (c.onchange = refresh));
  if (selAll) selAll.onclick = () => { const on = !checks().every((c) => c.checked); checks().forEach((c) => (c.checked = on)); refresh(); };
  if (confirmSel) confirmSel.onclick = async () => {
    confirmSel.disabled = true;
    const ids = checks().filter((c) => c.checked).map((c) => Number(c.value));
    try { const r = await coachApi("/actions/confirm-memory", "POST", { ids }); if (r.held?.length) alert(`${r.held.length} constraint(s) that hold an exercise were left to confirm one by one.`); location.reload(); }
    catch (err) { alert(err.message); refresh(); }
  };
  $("actionCentre").onsubmit = async (e) => {
    const f = e.target.closest("[data-edit-memory]");
    if (!f) return;
    e.preventDefault();
    try { await coachApi(`/memory/${f.dataset.editMemory}/edit-confirm`, "POST", Object.fromEntries(new FormData(f))); location.reload(); }
    catch (err) { alert(err.message); }
  };
  $("actionCentre").onclick = async (e) => {
    const b = e.target.closest("[data-decide]");
    if (!b) return;
    b.disabled = true;
    try { await coachApi(`/actions/${b.dataset.id}`, "POST", { decision: b.dataset.decide }); location.reload(); }
    catch (err) { b.disabled = false; alert(err.message); }
  };
}

// ---------- Goals (Fitness) ----------
// Confirmed goals from the shared memory, with the target, baseline and
// success measure Daniel sets. Nothing is assumed: no target means none shown.

function renderGoals(memory = [], { values = {}, measures = {}, areas = {}, numeric = [] } = {}) {
  // The homepage shows each goal's progress; Coach › Goals holds the same goals
  // with the revise and close forms (v1.5: compact summary, detail one click away).
  const goals = memory.filter((m) => m.kind === "goal" && m.confirmed_at);
  const card = $("goalsCard"), editor = $("coachGoalsBody");
  $("coachGoalsWhen").innerHTML = `${goals.length ? `${goals.length} active` : "none yet"} <span class="chev">›</span>`;
  // No confirmed goal: a prompt, not an empty card or an invented target.
  if (!goals.length) {
    const suggested = memory.filter((m) => m.kind === "goal" && !m.confirmed_at).length;
    const prompt = `No measurable goals yet.${suggested ? ` ${suggested} suggested goal${suggested === 1 ? " is" : "s are"} waiting in the <a href="#actionCentre">action centre</a>: confirm, then set a target and a review date in <a href="#coachGoals">Coach › Goals</a>.` : ' Add one in <a href="#memoryCard">Shared memory</a>.'}`;
    card.innerHTML = `<div class="card-head">${label("Goals", "spark", "--accent")}</div><div class="caption">${prompt}</div>`;
    editor.innerHTML = `<div class="empty">${prompt}</div>`;
    return;
  }
  // Body composition, strength, running and recovery goals kept apart.
  const byArea = new Map();
  for (const g of goals) { const a = areas[g.measure] ?? "Other"; byArea.set(a, [...(byArea.get(a) ?? []), g]); }
  const goalHtml = (g, editable) => {
    const now = values[g.id], isNum = numeric.includes(g.measure), pct = now?.progress_pct;
    return `<div class="goal">
      <div>${esc(g.text)}</div>
      ${g.measure ? `<div class="goal-now"><span class="muted">${esc(measures[g.measure] ?? g.measure)}</span> <b>${now ? esc(now.value) : "no data yet"}</b></div>` : ""}
      ${pct != null ? `<div class="bar" role="img" aria-label="${pct}% of the way from baseline ${esc(g.baseline)} to target ${esc(g.target)}"><span style="width: ${Math.max(0, Math.min(100, pct))}%"></span></div>
        <div class="caption">${pct}% of the way from ${esc(g.baseline)} to ${esc(g.target)}${pct < 0 ? " (moved away from the target)" : ""}</div>` : ""}
      <div class="caption">${[g.target && `Target: ${esc(g.target)}`, g.baseline && `Baseline: ${esc(g.baseline)}`, g.success_criteria && `Success: ${esc(g.success_criteria)}`, g.review_on && `Review ${fmtShort(g.review_on)}${g.review_on <= todayIso() ? " (due)" : ""}`].filter(Boolean).join(" · ") || "No measurable target set"}</div>
      ${editable ? `<details class="pause-form"><summary class="muted">${g.target ? "Revise" : "Set a target"}…</summary>
        <form data-goal="${g.id}">
          <label>Measured by <select name="measure"><option value="">(none)</option>${Object.entries(measures).map(([k, l]) => `<option value="${k}"${g.measure === k ? " selected" : ""}>${esc(l)}</option>`).join("")}</select></label>
          <label>Target <input name="target" maxlength="200" value="${esc(g.target ?? "")}" ${isNum ? 'inputmode="decimal" placeholder="a number in the measure\'s unit"' : 'placeholder="e.g. 3 runs a week for 8 weeks"'}></label>
          <label>Baseline <input name="baseline" maxlength="200" value="${esc(g.baseline ?? "")}" ${isNum ? 'inputmode="decimal" placeholder="where it stands now, as a number"' : 'placeholder="where it stands now"'}></label>
          <label>Success looks like <input name="success_criteria" maxlength="200" value="${esc(g.success_criteria ?? "")}"></label>
          <label>Review on <input name="review_on" type="date" value="${esc(g.review_on ?? "")}"></label>
          <div class="caption">Numeric measures need numbers for target and baseline, so progress is calculated.</div>
          <button class="btn" type="submit">Save</button>
        </form></details>
      <details class="pause-form"><summary class="muted">Close goal…</summary>
        <form data-close="${g.id}">
          <label>Outcome <select name="outcome"><option value="achieved">Achieved</option><option value="not_achieved">Not achieved</option><option value="dropped">Dropped</option></select></label>
          <label>Note <input name="note" maxlength="200" placeholder="optional"></label>
          <button class="btn" type="submit">Close goal</button>
        </form></details>` : ""}
    </div>`;
  };
  const grouped = (editable) => [...byArea].map(([area, list]) => `<h4 class="memory-kind">${esc(area)}</h4>${list.map((g) => goalHtml(g, editable)).join("")}`).join("");
  card.innerHTML = `<div class="card-head">${label("Goals", "spark", "--accent")}<a class="when" href="#coachGoals">${goals.length} · Manage ›</a></div>${grouped(false)}`;
  editor.innerHTML = grouped(true);
  editor.onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target, data = Object.fromEntries(new FormData(f));
    try {
      if (f.dataset.close) await coachApi(`/memory/${f.dataset.close}/close`, "POST", data);
      else await coachApi(`/memory/${f.dataset.goal}/goal`, "POST", data);
      location.reload();
    } catch (err) { alert(err.message); }
  };
}

// ---------- Body composition and patterns (Trends) ----------

function renderBody(b) {
  if (!b) return;
  const t = (x, unit, what) => !x?.enough ? `<div class="caption">${what}: not enough readings (${x?.n ?? 0})</div>`
    : `<div class="body-row"><span>${what}</span><b>${x.verdict}</b><span class="muted">${x.change > 0 ? "+" : ""}${x.change} ${unit} ± ${x.margin} · ${x.n} readings</span></div>`;
  const w = b.weight_7d;
  $("bodyCard").innerHTML = `<div class="card-head">${label("Body composition", "scale", "--weight")}<span class="when">Withings</span></div>
    ${w.avg != null ? `<div class="metric"><div><span class="big">${w.avg.toFixed(1)}</span><span class="unit">kg 7-day average</span></div></div>
      <div class="caption">${w.change != null ? `${w.change > 0 ? "+" : ""}${w.change.toFixed(1)} kg vs the 7 days before (${w.n} and ${w.prev_n} weigh-ins)` : `${w.n} weigh-ins this week`}</div>` : '<div class="empty">No weigh-ins this week.</div>'}
    ${t(b.fat_30d, "pts", "Body fat, 30 days")}
    ${t(b.muscle_90d, "kg", "Muscle mass, 90 days")}
    <div class="caption">Single readings swing with water and food, so these are fitted trends with their uncertainty (±2 standard errors). A change inside it is "no clear change".</div>`;
}

function renderPatterns(c) {
  if (!c) return;
  const item = (x) => `<div class="pattern">
    <div class="row-title">${esc(x.question)}</div>
    <p>${esc(x.summary)}</p>
    ${x.knee ? `<p class="caption">${esc(x.knee)}</p>` : ""}
    <details class="evidence"><summary class="muted">How this was worked out</summary>
      <p>${esc(x.method)}</p>
      ${x.caveats ? `<p><strong>Other explanations:</strong> ${esc(x.caveats.join("; "))}.</p>` : ""}
      ${x.exercises ? `<ul>${x.exercises.map((e) => `<li>${esc(e.name)}: ${e.before} → ${e.recent} kg (${e.pct > 0 ? "+" : ""}${e.pct}%)</li>`).join("")}</ul>` : ""}
    </details></div>`;
  $("patternsCard").innerHTML = `<div class="card-head">${label("Patterns", "spark", "--coach")}<span class="when">exploratory</span></div>
    ${item(c.strength)}${item(c.legs)}
    <div class="caption">Personal correlations with their sample sizes, not proof of cause.</div>`;
}

// ---------- Exercise drill-down (Gym) ----------

async function openExercise(name) {
  const card = $("exerciseCard");
  card.hidden = false;
  card.innerHTML = `<div class="empty">Loading ${esc(name)}…</div>`;
  card.scrollIntoView({ behavior: "smooth", block: "start" });
  const d = await (await fetch(`/api/lifting/exercise?name=${encodeURIComponent(name)}`)).json();
  const e1 = d.history.filter((h) => h.best_e1rm_kg).slice(0, 14).reverse();
  card.innerHTML = `<div class="card-head">${label(d.exercise, "dumbbell", "--gym")}<button class="icon-btn" id="closeExercise" aria-label="Close">×</button></div>
    ${d.prescriptions.length ? `<div class="caption">Plan: ${d.prescriptions.map((p) => `${esc(p.session)} ${p.load_kg != null ? `${p.load_kg} kg ` : ""}${p.sets} × ${p.reps}`).join(" · ")}</div>` : ""}
    ${d.plateaus.map((p) => `<div class="clarify">Possible plateau. ${esc(p.text)} Best before: ${esc(p.best_before)}.</div>`).join("")}
    ${e1.length >= 3 ? `<div class="trend-row"><span class="muted">Estimated 1RM, last ${e1.length}</span>${spark(e1.map((h) => ({ date: h.date, v: h.best_e1rm_kg })), "v", "--gym", (n) => `${n} kg`, { days: 400, min: 3, w: 180, h: 34, daily: false })}</div>` : ""}
    <div class="table-wrap"><table class="lift-table">
      <tr><th>Date</th><th>Session</th><th>Working sets</th><th>e1RM</th><th>Volume</th><th>Drop-off</th><th>Rest</th></tr>
      ${d.history.slice(0, 20).map((h) => `<tr><td>${fmtShort(h.date)}</td><td>${esc(h.session ?? "")}</td>
        <td>${esc(h.sets)}${h.drops ? `<div class="muted">drop ${esc(h.drops)}</div>` : ""}</td>
        <td>${h.best_e1rm_kg ?? "—"}</td><td>${h.volume_kg.toLocaleString()}</td><td>${h.rep_dropoff ?? "—"}</td><td>${h.avg_rest_s ? `${Math.floor(h.avg_rest_s / 60)}:${String(h.avg_rest_s % 60).padStart(2, "0")}` : "—"}</td></tr>`).join("")}
    </table></div>
    <div class="caption">${esc(d.method)}</div>`;
  $("closeExercise").onclick = () => (card.hidden = true);
}

// ---------- Discovery (Coach) ----------
// Findings the weekly discovery found, with evidence, sample size and
// uncertainty, and Daniel's experiments. He judges findings and approves or
// stops experiments; nothing here changes the plan.

function renderDiscovery(findings = [], experiments = { list: [], measures: {} }) {
  const running = experiments.list.filter((x) => x.status === "running").length;
  $("discoveryWhen").innerHTML = `${findings.length} finding${findings.length === 1 ? "" : "s"}${running ? ` · ${running} experiment running` : ""} <span class="chev">›</span>`;
  const finding = (f) => `<div class="action-item">
      <div class="action-head"><b>${esc(f.title)}</b>${f.status === "supported" ? ' <span class="chip" style="--c: var(--ok)">useful</span>' : ""}</div>
      ${f.interpretation ? `<div>${esc(f.interpretation)}</div>` : ""}
      ${f.proposed_action ? `<div class="caption"><strong>Worth considering:</strong> ${esc(f.proposed_action)}</div>` : ""}
      <div class="caption">${f.sample_size != null ? `${f.sample_size} observations · ` : ""}${esc(f.uncertainty ?? "")}</div>
      ${evidenceView(f.kind, f.evidence)}
      ${f.status === "open" ? `<div class="action-buttons"><button class="btn small" data-finding="supported" data-id="${f.id}">Useful</button><button class="btn small ghost" data-finding="disproven" data-id="${f.id}">Not right</button></div>` : ""}
    </div>`;
  const exp = (x) => `<div class="action-item">
      <div class="action-head"><span class="chip" style="--c: var(--muted)">${esc(x.status)}</span> <b>${esc(x.title)}</b></div>
      <div class="caption">${esc(x.hypothesis)} · ${esc(x.intervention)} · ${x.weeks} weeks from ${fmtShort(x.start_date)}, review ${fmtShort(x.review_on)} · baseline ${fmtShort(x.baseline_from)}–${fmtShort(x.baseline_to)}</div>
      <div class="caption">Measures: ${x.measures.map((m) => esc(experiments.measures[m] ?? m)).join(", ")}${x.stop_conditions ? ` · stop if ${esc(x.stop_conditions)}` : ""}</div>
      ${x.conclusion ? `<div>${esc(x.conclusion)}</div>` : ""}
      <div class="action-buttons">${x.status === "proposed" ? `<button class="btn small" data-exp="approve" data-id="${x.id}">Approve and start</button>` : ""}${["proposed", "running"].includes(x.status) ? `<button class="btn small ghost" data-exp="stop" data-id="${x.id}">Stop</button>` : ""}</div>
    </div>`;
  const today = todayIso();
  $("discoveryBody").innerHTML = `
    <p class="caption">Found by code from your data each Sunday (or now). Personal correlations with sample sizes, not proof of cause.</p>
    <button class="btn small" id="runDiscovery">Look for findings now</button>
    ${findings.length ? findings.map(finding).join("") : '<div class="empty">No findings at the moment.</div>'}
    <h4 class="memory-kind">Experiments</h4>
    ${experiments.list.map(exp).join("") || '<div class="caption">None yet.</div>'}
    <details class="pause-form"><summary class="muted">Propose an experiment…</summary>
      <form id="experimentForm">
        <label>Title <input name="title" required maxlength="120" placeholder="e.g. Fewer working sets"></label>
        <label>Hypothesis <input name="hypothesis" required maxlength="300" placeholder="e.g. 20% fewer sets improves HRV without losing strength"></label>
        <label>What you'll do <input name="intervention" required maxlength="300"></label>
        <label>Baseline from <input name="baseline_from" type="date" required value="${addDaysIso(today, -28)}"></label>
        <label>Baseline to <input name="baseline_to" type="date" required value="${addDaysIso(today, -1)}"></label>
        <label>Start <input name="start_date" type="date" required value="${today}"></label>
        <label>Weeks <input name="weeks" type="number" min="1" max="26" value="4" required></label>
        <label>Measures ${Object.entries(experiments.measures).map(([k, l]) => `<span><input type="checkbox" name="measures" value="${k}"> ${esc(l)}</span>`).join(" ")}</label>
        <label>Other things that could explain a change <input name="confounders" maxlength="300"></label>
        <label>Stop if <input name="stop_conditions" maxlength="300" placeholder="e.g. any knee pain"></label>
        <button class="btn" type="submit">Propose</button>
      </form></details>`;
  $("runDiscovery").onclick = async (e) => { e.target.disabled = true; e.target.textContent = "Looking…"; try { await coachApi("/discovery/run", "POST"); location.reload(); } catch (err) { alert(err.message); e.target.disabled = false; } };
  $("experimentForm").onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    try { await coachApi("/experiments", "POST", { ...Object.fromEntries(f), measures: f.getAll("measures") }); location.reload(); } catch (err) { alert(err.message); }
  };
  $("discoveryBody").onclick = async (e) => {
    const f = e.target.closest("[data-finding]"), x = e.target.closest("[data-exp]");
    if (!f && !x) return;
    (f ?? x).disabled = true;
    try {
      if (f) await coachApi(`/findings/${f.dataset.id}`, "POST", { status: f.dataset.finding });
      else await coachApi(`/experiments/${x.dataset.id}/${x.dataset.exp}`, "POST");
      location.reload();
    } catch (err) { alert(err.message); (f ?? x).disabled = false; }
  };
}
const addDaysIso = (iso, n) => new Date(Date.parse(iso) + n * 86_400_000).toISOString().slice(0, 10);

// ---------- Shared memory ----------
// Goals, constraints, observations, preferences and decisions every coach reads.
// Daniel's entries are confirmed; a coach's suggestion shows "suggested" until
// he confirms it. Retiring keeps the entry in the database for history.

const MEMORY_KINDS = [["goal", "Goals"], ["constraint", "Constraints"], ["observation", "Observations"], ["preference", "Preferences"], ["decision", "Decisions"]];
const MEMORY_AREAS = ["all", "running", "lifting", "health"];

function renderMemory(memory = []) {
  const pending = memory.filter((m) => !m.confirmed_at).length;
  $("memoryWhen").innerHTML = `${memory.length ? `${memory.length} ${memory.length === 1 ? "entry" : "entries"}` : "nothing yet"}${pending ? ` · ${pending} to confirm` : ""} <span class="chev">›</span>`;
  const row = (m) => `
    <div class="memory-row${m.confirmed_at ? "" : " suggested"}">
      <div>${esc(m.text)}</div>
      <div class="caption">${esc([m.applies_to === "all" ? "" : m.applies_to, m.event_date ? `happened ${fmtShort(m.event_date)}` : "", m.observed_on && m.observed_on !== m.event_date ? `reported ${fmtShort(m.observed_on)}` : "",
        m.exercise ? `holds "${m.exercise}"${m.confirmed_at ? "" : " once confirmed"}` : "", m.confirmed_at ? "" : `suggested by ${m.source}`, m.review_on ? `review ${fmtShort(m.review_on)}` : ""].filter(Boolean).join(" · "))}</div>
      <div class="memory-actions">
        ${m.confirmed_at ? "" : `<button class="btn small" data-memory="confirm" data-id="${m.id}">Confirm</button>`}
        <button class="btn small ghost" data-memory="retire" data-id="${m.id}">${m.confirmed_at ? "Retire" : "Drop"}</button>
      </div>
    </div>`;
  $("memoryBody").innerHTML = `
    <p class="caption">Every coach reads this: the nightly note, the gym review, the Ask chats, the planning chat and the claude.ai connector. It informs their advice; it never changes the plan.</p>
    ${MEMORY_KINDS.map(([kind, title]) => { const rows = memory.filter((m) => m.kind === kind); return rows.length ? `<h4 class="memory-kind">${title}</h4>${rows.map(row).join("")}` : ""; }).join("")}
    <details class="pause-form"><summary class="muted">Add something…</summary>
      <form id="memoryForm">
        <label>Kind <select name="kind">${MEMORY_KINDS.map(([k, t]) => `<option value="${k}">${t.slice(0, -1)}</option>`).join("")}</select></label>
        <label>For <select name="applies_to">${MEMORY_AREAS.map((a) => `<option>${a}</option>`).join("")}</select></label>
        <label>What <input name="text" required maxlength="500" placeholder="e.g. Knee flares the day after heavy leg press"></label>
        <label>When it happened <input name="event_date" type="date"></label>
        <label>Holds plan exercises named (constraints only) <input name="exercise" maxlength="80" placeholder="e.g. leg extension: no automatic load increases while it stands"></label>
        <label>Review on <input name="review_on" type="date"></label>
        <button class="btn" type="submit">Add</button>
      </form></details>`;
  $("memoryForm").onsubmit = async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    await coachApi("/memory", "POST", { ...f, review_on: f.review_on || null, event_date: f.event_date || null, exercise: f.exercise || null, observed_on: todayIso() });
    location.reload();
  };
  $("memoryBody").onclick = async (e) => {
    const b = e.target.closest("[data-memory]");
    if (!b) return;
    b.disabled = true;
    await coachApi(`/memory/${b.dataset.id}/${b.dataset.memory}`, "POST");
    location.reload();
  };
}

// ---------- Planning chat ----------

let chatId = null;

function renderChat(chat) {
  chatId = chat.id;
  $("chatForm").hidden = false;
  $("chatLog").innerHTML = chat.turns.map((t) => `<div class="bubble ${t.role}">${t.role === "assistant" ? markdown(t.text) : esc(t.text)}</div>`).join("");
  renderProposal(chat.proposal);
  $("chatLog").scrollTop = $("chatLog").scrollHeight;
}

// The engine-generated block the coach prepared: minutes per run day per week.
function renderProposal(p) {
  if (!p?.generated) return ($("proposal").innerHTML = "");
  const g = p.generated;
  const days = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const wd = (iso) => days[(new Date(iso + "T00:00:00").getDay() + 6) % 7];
  const used = days.filter((d) => g.weeks.some((w) => w.days.some((x) => x.planned_min && wd(x.date) === d)));
  const cell = (w, d) => {
    const x = w.days.find((y) => y.planned_min && wd(y.date) === d);
    return x ? `${x.planned_min}′${x.session === "benchmark" ? " B" : x.session === "strides" ? " +s" : x.session === "long" ? " L" : x.session === "quality" ? " Q" : ""}` : "";
  };
  $("proposal").innerHTML = `
    <div class="proposal">
      <div class="row-title">${esc(p.name)} · ${esc(p.block_type.replace("FITNESS_", "").toLowerCase())} · ${fmtShort(g.start)} – ${fmtShort(g.end)} · ${g.weeks.length} weeks</div>
      <p>${esc(p.summary)}</p>
      <div class="table-scroll"><table class="weeks">
        <tr><th>Week</th>${used.map((d) => `<th>${d}</th>`).join("")}<th>Total</th></tr>
        ${g.weeks.map((w) => `<tr><td>${esc(w.label)}${w.kind === "deload" ? " (deload)" : ""}</td>${used.map((d) => `<td>${cell(w, d)}</td>`).join("")}<td><b>${w.total_min}′</b></td></tr>`).join("")}
      </table></div>
      <div class="caption">L long run · +s strides · B ${esc(g.weeks.flatMap((w) => w.days).find((x) => x.session === "benchmark")?.run_type ?? "benchmark")} · Q quality. Minutes; ≈km at ${g.pace_min_per_km} min/km.${g.options?.pre_run_check ? " Knee check before every run." : ""}</div>
      <details><summary>Rules (${p.rules.length}) · success measure</summary><ul>${p.rules.map((r) => `<li>${esc(r)}</li>`).join("")}</ul><p><strong>Success:</strong> ${esc(p.success)}</p></details>
      <button class="btn" id="lockIn">Lock in this block</button>
    </div>`;
  $("lockIn").onclick = async () => {
    if (!confirm(`Lock in "${p.name}"? It becomes the plan from ${fmtShort(g.start)}.`)) return;
    try {
      await coachApi(`/chat/${chatId}/lock`, "POST");
      location.reload();
    } catch (err) { alert(err.message); }
  };
}

async function withThinking(fn) {
  $("chatLog").insertAdjacentHTML("beforeend", '<div class="bubble assistant thinking">Coach is thinking…</div>');
  $("chatLog").scrollTop = $("chatLog").scrollHeight;
  try {
    renderChat(await fn());
  } catch (err) {
    document.querySelector(".thinking")?.remove();
    $("chatLog").insertAdjacentHTML("beforeend", `<div class="bubble error">${esc(err.message)}</div>`);
  }
}

async function openPlanner() {
  $("planner").hidden = false;
  $("planner").scrollIntoView({ behavior: "smooth", block: "start" });
  try {
    await ensureSignedIn("Sign in to plan the next block with the coach.");
    const open = await coachApi("/chat");
    if (open) return renderChat(open);
  } catch (err) {
    $("chatLog").innerHTML = `<div class="empty">${esc(err.message)}</div>`;
    return;
  }
  $("chatLog").innerHTML = "";
  withThinking(() => coachApi("/chat", "POST")); // the coach reviews the history and opens with a proposal
}

function setupPlanner() {
  document.addEventListener("click", (e) => { if (e.target.closest('[data-action="planNextBlock"]')) openPlanner(); });
  $("plannerClose").onclick = () => ($("planner").hidden = true);
  $("plannerRestart").onclick = () => {
    if (!confirm("Start a new planning chat? The current one will be closed.")) return;
    $("chatLog").innerHTML = "";
    $("proposal").innerHTML = "";
    withThinking(() => coachApi("/chat", "POST"));
  };
  $("chatForm").onsubmit = (e) => {
    e.preventDefault();
    const text = $("chatInput").value.trim();
    if (!text || !chatId) return;
    $("chatInput").value = "";
    $("chatLog").insertAdjacentHTML("beforeend", `<div class="bubble user">${esc(text)}</div>`);
    withThinking(() => coachApi(`/chat/${chatId}/messages`, "POST", { text }));
  };
  $("chatInput").onkeydown = (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); $("chatForm").requestSubmit(); } };
}

// ---------- Ask: running coach, lifting coach, Health Insights ----------
// One open chat per persona, kept on the server. Screenshots are shrunk in the
// browser (max 1600 px JPEG) before sending.

const ASK_INTRO = {
  running: "Your running coach, with every run in full (laps, HR zones, decoupling, strides, form, RPE, weather) and the block.",
  lifting: "Your lifting coach, with every set, rest time and e1RM trend, your plan and block, and Garmin HR from the gym.",
  health: "A GP-style look at recovery, sleep, weight and load. Not a doctor; it'll tell you when to see yours.",
};
const ask = { topic: storage.get("askTopic") ?? "running", id: null, images: [] };

// Which data each coach reads, with the date each source last synced (v1.5 A2:
// dated sources and context), and when this chat's data snapshot was taken.
const ASK_SOURCES = { running: ["garmin"], lifting: ["jefit", "garmin"], health: ["garmin", "withings"] };
function renderAskSources() {
  const el = $("askSources"); if (!el) return;
  const when = (iso) => new Date(iso).toLocaleString("en-AU", { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
  const srcs = (ASK_SOURCES[ask.topic] ?? []).map((k) => { const s = dataStatus?.sources.find((x) => x.source === k);
    return `${SOURCE_LABELS[k] ?? k} ${s?.last_ok ? `to ${when(s.last_ok)}` : "not synced yet"}`; });
  el.innerHTML = `Data: ${esc(srcs.join(" · "))}.${ask.started ? ` This chat started ${esc(when(ask.started))} with a snapshot from then; the coach looks up anything newer.` : ""} Shared memory and the current plans are included.`;
}

function renderAsk(chat) {
  ask.id = chat?.id ?? null;
  ask.started = chat?.started_at ?? null;
  renderAskSources();
  $("askLog").innerHTML = chat?.turns?.length
    ? chat.turns.map((t) => `<div class="bubble ${t.role}">${t.role === "assistant" ? markdown(t.text) : esc(t.text)}${t.images ? `<div class="img-note">${t.images} screenshot${t.images > 1 ? "s" : ""}</div>` : ""}</div>`).join("")
    : '<div class="empty">Ask anything, e.g. "How was Tuesday\'s run?" or attach screenshots.</div>';
  $("askLog").scrollTop = $("askLog").scrollHeight;
}

async function loadAsk(topic) {
  ask.topic = topic;
  storage.set("askTopic", topic);
  document.querySelectorAll("#askTabs button").forEach((b) => b.classList.toggle("active", b.dataset.topic === topic));
  $("askIntro").textContent = ASK_INTRO[topic];
  const status = await authStatus().catch(() => ({}));
  if (!status.signed_in) return renderAsk(null); // signs in on first send
  try { renderAsk(await api(`/api/ask/${topic}`)); } catch (err) { $("askLog").innerHTML = `<div class="bubble error">${esc(err.message)}</div>`; }
}

// Resizes an image file to a JPEG data URL no wider/taller than `max` px.
function shrinkImage(file, max = 1600) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement("canvas");
      c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
      c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(img.src);
      resolve(c.toDataURL("image/jpeg", 0.85));
    };
    img.onerror = reject;
    img.src = URL.createObjectURL(file);
  });
}
function renderThumbs() {
  $("askThumbs").innerHTML = ask.images.map((src, i) => `<img src="${src}" data-i="${i}" title="Remove" alt="Screenshot ${i + 1}">`).join("");
}

function setupAsk() {
  $("askTabs").onclick = (e) => { const b = e.target.closest("button"); if (b) loadAsk(b.dataset.topic); };
  $("askNew").onclick = async () => {
    if (!ask.id || !confirm("Start a new chat? This one will be closed.")) return;
    await api(`/api/ask/${ask.topic}/close`, "POST").catch(() => {});
    renderAsk(null);
  };
  $("askFiles").onchange = async (e) => {
    for (const f of [...e.target.files].slice(0, 4 - ask.images.length)) ask.images.push(await shrinkImage(f));
    e.target.value = "";
    renderThumbs();
  };
  $("askThumbs").onclick = (e) => { if (e.target.dataset.i) { ask.images.splice(Number(e.target.dataset.i), 1); renderThumbs(); } };
  $("askForm").onsubmit = async (e) => {
    e.preventDefault();
    const text = $("askInput").value.trim();
    if (!text && !ask.images.length) return;
    const images = ask.images;
    $("askLog").querySelector(".empty")?.remove();
    $("askLog").insertAdjacentHTML("beforeend", `<div class="bubble user">${esc(text)}${images.length ? `<div class="img-note">${images.length} screenshot${images.length > 1 ? "s" : ""}</div>` : ""}</div>
      <div class="bubble assistant thinking">Looking at your data…</div>`);
    $("askLog").scrollTop = $("askLog").scrollHeight;
    $("askInput").value = ""; ask.images = []; renderThumbs();
    try {
      renderAsk(await api(`/api/ask/${ask.topic}`, "POST", { id: ask.id, text, images }));
    } catch (err) {
      $("askLog").querySelector(".thinking")?.remove();
      $("askLog").insertAdjacentHTML("beforeend", `<div class="bubble error">${esc(err.message)}</div>`);
    }
  };
  $("askInput").onkeydown = (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); $("askForm").requestSubmit(); } };
  loadAsk(ask.topic);
}

// Highlight the sidebar link for the section currently on screen.
function trackSections() {
  const links = [...document.querySelectorAll("#nav a")];
  // At the top of the page the first section is current, whatever else is in view.
  const atTop = () => { if (scrollY < 80) links.forEach((a, i) => a.classList.toggle("active", i === 0)); };
  const observer = new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (e.isIntersecting) links.forEach((a) => a.classList.toggle("active", a.getAttribute("href") === `#${e.target.id}`));
    }
    atTop();
  }, { rootMargin: "-30% 0px -60% 0px" });
  document.querySelectorAll("main section").forEach((s) => observer.observe(s));
  addEventListener("scroll", atTop, { passive: true });
}

async function main() {
  trackSections();
  setupSignIn();
  authStatus().catch(() => {}); // signed in: show the owner-only parts
  setupPlanner();
  setupAsk();
  const res = await fetch("/api/dashboard");
  if (!res.ok) throw new Error(`API returned ${res.status}`);
  const data = await res.json();
  renderStatus(data.status);
  renderBoard(data.board);
  renderCheckin(data.checkins ?? []);
  renderAlerts(data.alerts);
  renderIntel(data.reading, data.today, data.context);
  renderForecast(data.context?.patterns);
  renderDiscoverySummary(data.findings);
  renderBodySummary(data.body);
  renderTrainingSummary(data.lifting, data.context);
  renderHealth(data);
  renderNote(data.note, data.planChanges ?? []);
  renderMemory(data.memory);
  renderActions(data.actions, data.memory);
  renderGoals(data.memory, data.goals);
  renderDiscovery(data.findings, data.experiments);
  renderBody(data.body);
  renderPatterns(data.cross);
  $("gymList").addEventListener("click", (e) => { const b = e.target.closest("[data-exercise]"); if (b) openExercise(b.dataset.exercise); });
  renderWeek(data);
  renderPlan(data);
  renderPlanChanges(data.planChanges ?? []);
  renderLiftingPlan(data.lifting);
  renderNextGym(data.lifting);
  renderActivities(data.recent);
  renderBlock(data.block, data.blockProgress);
  renderGymPlan(data.gymPlan, data.gymLastDone ?? {});
  renderGym(data.gym);
  renderLiftSessions(data.lifting); // replaces the plain list when the lifting plan exists
  renderCharts(data);
  document.body.classList.remove("loading");
  openTarget(); // a page opened at #someCard lands on it once it exists
}

// Loading and error states (v1.5 Gate A): cards say "Loading…" until the data
// arrives; if it can't load, every card says so and one notice offers a retry.
main().catch((err) => {
  document.body.classList.replace("loading", "load-failed");
  $("lastSync").textContent = "Couldn't load the latest data";
  $("alerts").innerHTML = `<div class="alert alert-bad" role="alert"><div class="alert-title">The dashboard data didn't load</div>
    <div class="caption">${esc(err.message)}. Nothing has changed in your data or plans.</div>
    <button class="btn" onclick="location.reload()">Try again</button></div>`;
});

// A link to a collapsed card (e.g. #discoveryCard) opens it, so every link
// lands on the detail it names (v1.4 R14-05).
function openTarget() {
  const el = location.hash && document.getElementById(location.hash.slice(1));
  if (!el) return;
  for (let d = el; d; d = d.parentElement) if (d.tagName === "DETAILS") d.open = true;
  el.scrollIntoView({ block: "start" });
}
window.addEventListener("hashchange", openTarget);
