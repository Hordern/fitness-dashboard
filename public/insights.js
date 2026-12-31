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
  const startKg = c.since_start?.start_avg ?? pts.find((x) => x.t >= start)?.kg ?? pts[0].kg;
  const last = pts.at(-1), end = last.t + 8 * WEEK;
  const [slow, fast] = c.target.loss_per_week;
  const band = (t) => [startKg - ((t - start) / WEEK) * fast, startKg - ((t - start) / WEEK) * slow];
  const proj = p?.enough ? [{ t: last.t, kg: p.from }, { t: end, kg: p.current.in_8_weeks }] : [];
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
  <div class="legend"><span class="key corridor-key"></span>target pace · <span class="key avg-key"></span>7-day average · <span class="key proj-key"></span>current trend, 8 weeks</div>`;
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

function renderBoard(b) {
  const el = $("insightsBoard");
  if (!el) return;
  if (!b || b.error) { el.innerHTML = `<div class="empty">Insights unavailable${b?.error ? `: ${esc(b.error)}` : ""}.</div>`; return; }
  const h = b.headline, c = b.cut, p = b.projection, a = b.adherence, s = b.strength, sl = b.sleep, o = b.overreach, m = b.muscles, sc = b.scorecard;

  const headlineHtml = `<article class="card headline-card">
    <p class="headline-sentence">${esc(h.sentence)}</p>
    <div class="headline-stats">${h.stats.map((x) => `<div class="hstat" style="--tone: ${toneVar(x.tone)}"><div><span class="big">${esc(x.value)}</span><span class="unit">${esc(x.unit)}</span></div><div class="caption">${esc(x.caption)}</div></div>`).join("")}</div>
  </article>`;

  const cutHtml = insightCard("cutCard", "Cut progress", "scale", "--weight", c,
    `${weightCorridor(c, p)}${c.detail ? `<p class="sub">${esc(c.detail)}</p>` : ""}${p?.enough ? `<p class="sub">${esc(p.summary)}</p>` : ""}`,
    `<span class="when">since ${esc(fmtShort(c.target.start))}</span>`);

  const fmtCell = (v, key) => (v == null ? "–" : key === "steps" ? Number(v).toLocaleString() : v);
  const arrow = (r) => { if (r.last_week == null || r.prior_4 == null || r.prior_4 === 0) return ""; const d = (r.last_week - r.prior_4) / Math.abs(r.prior_4); return Math.abs(d) < 0.05 ? '<span class="flat">→</span>' : d > 0 ? '<span class="up">↑</span>' : '<span class="down">↓</span>'; };
  const scoreHtml = insightCard("scorecardCard", "Weekly scorecard", "load", "--load", sc,
    `<table class="scorecard"><thead><tr><th></th><th>This week<br><span class="caption">so far</span></th><th>Last week</th><th>4-week avg</th></tr></thead>
      <tbody>${sc.rows.map((r) => `<tr><th>${esc(r.label)}</th><td>${fmtCell(r.this_week, r.key)}</td><td><b>${fmtCell(r.last_week, r.key)}</b> ${arrow(r)}</td><td>${fmtCell(r.prior_4, r.key)}</td></tr>`).join("")}</tbody></table>`);

  const adherenceHtml = insightCard("adherenceCard", "Plan adherence", "dumbbell", "--gym", a,
    a.enough ? `${weekBars(a.weeks.map((w) => ({ label: fmtShort(w.from), value: w.pct })), { ref: 85 })}
      ${a.skipped.length ? `<p class="sub">Rarely done: ${a.skipped.slice(0, 4).map((x) => `${esc(x.exercise)} (${esc(x.session)}, ${x.done_in_weeks} of 4 weeks)`).join(", ")}.</p>` : ""}` : "");

  const strengthHtml = insightCard("strengthCard", "Strength progression", "dumbbell", "--gym", s,
    `<ul class="lifts">${(s.lifts ?? []).map((l) => `<li><span class="lift-name">${esc(l.name)}</span>${miniLine(l.series.map((q) => q.e1rm))}<span class="lift-pct ${l.pct > 2.5 ? "up" : l.pct < -2.5 ? "down" : "flat"}">${l.pct == null ? "–" : `${sgn(l.pct)}%`}</span></li>`).join("")}</ul>
     <div class="caption">Estimated 1-rep max per week, 12 weeks.</div>`);

  const prHtml = insightCard("prCard", "New bests", "spark", "--accent", b.prs,
    b.prs.list.length ? `<ul class="pr-list">${b.prs.list.map((x) => `<li><span class="pr-date">${esc(fmtShort(x.date))}</span><span>${esc(x.exercise)}</span><b>${x.value} kg</b><span class="caption">${esc(x.kind)}, was ${x.previous}</span></li>`).join("")}</ul>` : "");

  const recoveryHtml = insightCard("recoveryCard", "What drives your recovery", "gauge", "--ready", b.recovery,
    b.recovery.enough ? `${diffBars(b.recovery.drivers)}<div class="caption">Readiness points; grey line is the margin. Faded bars aren't clear yet.</div>` : "");

  const badHtml = insightCard("badDaysCard", "Low-readiness days", "gauge", "--ready", b.bad_days,
    b.bad_days.enough ? weekBars([{ label: "Readiness < 70", value: b.bad_days.low.avg_pct }, { label: "70 or more", value: b.bad_days.high.avg_pct }].map((x) => ({ ...x, value: x.value })), { max: Math.max(10, Math.abs(b.bad_days.low.avg_pct), Math.abs(b.bad_days.high.avg_pct)) * 1.3, fmt: (v) => `${sgn(v)}%`, color: "--ready" }) + `<div class="caption">Average change in session volume vs the previous same session (${b.bad_days.low.n} and ${b.bad_days.high.n} sessions).</div>` : "");

  const sleepHtml = insightCard("sleepConsistencyCard", "Sleep consistency", "moon", "--sleep", sl, sl.enough ? bedtimeStrip(sl) : "");

  const overHtml = insightCard("overreachCard", "Overreach check", "wave", "--hrv", o, o.enough ? strainStrip(o) : "",
    o.enough ? `<span class="pill" style="--tone: ${toneVar(o.tone)}">${esc(o.status)}</span>` : "");

  const muscleHtml = insightCard("muscleRangeCard", "Sets per muscle", "dumbbell", "--gym", m,
    m.enough ? `${rangeBars(m.muscles, m.range)}<div class="caption">Shaded: ${m.range[0]}–${m.range[1]} sets a week, a general guide.</div>` : "");

  const r = b.running;
  const runHtml = insightCard("runningGapCard", "Running", "run", "--run", r,
    r.enough ? `<div class="metric-line"><span class="big">${r.days_since}</span><span class="unit">days since a run</span></div>` : "");

  el.innerHTML = `${headlineHtml}
    <div class="cards cards-2 wide-left">${cutHtml}${scoreHtml}</div>
    <div class="cards cards-3">${adherenceHtml}${strengthHtml}${prHtml}</div>
    <div class="cards cards-3">${recoveryHtml}${sleepHtml}${overHtml}</div>
    <div class="cards cards-3">${muscleHtml}${badHtml}${runHtml}</div>`;
}
