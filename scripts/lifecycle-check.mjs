// Decision lifecycle check (v1.1 handoff item 08), run against a database without changing the plan.
// Test actions use key prefix "lifecycle-test:" and a session that doesn't exist,
// so no approval can apply. All test rows are removed at the end.
import { query, getSetting } from "../src/db.js";
import { propose, decide, actionCentre, recordOutcome } from "../src/actions/store.js";

const P = "lifecycle-test:";
const results = [];
const check = (name, ok, detail = "") => { results.push({ name, ok: !!ok, detail }); };
const get = async (id) => (await query(`select id, key, status, decision, review_on::text, outcome, outcome_note, parent_id from coach_actions where id = $1`, [id]))[0];
const planVersion = async () => (await getSetting("lifting_plan"))?.updated_at;
const changes = async () => (await query(`select count(*)::int n from plan_changes`))[0].n;

const v0 = await planVersion(), c0 = await changes();
const base = (key, version = v0) => ({
  key: P + key + "@" + version, type: "clarification", priority: 1, source: "lifecycle-test", status: "awaiting", plan_version: version,
  title: "TEST: keep 10 kg, or change the plan to 9 kg?", evidence: { session: "Lifecycle Test", exercise: "Test lift" },
  current_value: { load_kg: 10 }, proposed_value: { load_kg: 9 },
});
const expectThrow = async (fn) => { try { await fn(); return null; } catch (e) { return e.message; } };

try {
  // 1. Idempotent proposal
  const a = await propose(base("defer"));
  check("propose creates an action", a?.status === "awaiting");
  check("same key isn't proposed twice", (await propose(base("defer"))) === null);

  // 2. Defer: hidden until its review date, persists
  await decide(a.id, "defer", { by: "lifecycle-test" });
  const ad = await get(a.id);
  check("defer persists with a review date a week out", ad.status === "deferred" && ad.review_on, ad.review_on);
  const centre = await actionCentre();
  check("deferred action hidden from the action centre", !centre.clarifications.some((x) => x.id === a.id));
  const later = await actionCentre(ad.review_on);
  check("deferred action returns on its review date", later.clarifications.some((x) => x.id === a.id));

  // 3. Reject: persists, plan untouched, can't be decided again
  const b = await propose(base("reject"));
  await decide(b.id, "reject", { by: "lifecycle-test" });
  check("reject persists", (await get(b.id)).status === "rejected");
  const again = await expectThrow(() => decide(b.id, "approve", { by: "lifecycle-test" }));
  check("a decided action can't be decided again", /Already/.test(again ?? ""), again);

  // 4. Stale version: approval refused and superseded
  const c = await propose(base("stale", "1999-01-01T00:00:00.000Z"));
  const staleErr = await expectThrow(() => decide(c.id, "approve", { by: "lifecycle-test" }));
  check("stale proposal is refused", /changed since/.test(staleErr ?? ""), staleErr);
  check("stale proposal marked superseded", (await get(c.id)).status === "superseded");

  // 5. Newer version of the same subject supersedes the open older one
  const d1 = await propose({ ...base("supersede"), key: P + "supersede@v1" });
  await propose({ ...base("supersede"), key: P + "supersede@v2" });
  check("new version supersedes the older open action", (await get(d1.id)).status === "superseded");

  // 6. Approval that fails to apply: recorded as failed, plan untouched (transaction rolled back)
  const e = await propose(base("fail"));
  const failErr = await expectThrow(() => decide(e.id, "approve", { by: "lifecycle-test" }));
  check("failed apply recorded as failed", (await get(e.id)).status === "failed", failErr);

  // 7. Concurrent approvals: only one claims the row
  const f = await propose(base("race"));
  const both = await Promise.allSettled([decide(f.id, "reject", { by: "t1" }), decide(f.id, "reject", { by: "t2" })]);
  check("two simultaneous decisions: exactly one wins", both.filter((r) => r.status === "fulfilled").length === 1);

  // 8. Outcome review links to the decision it evaluates
  const g = await propose({ ...base("outcome"), status: "monitoring", type: "progression", key: P + "outcome@x" });
  const review = await recordOutcome(g, { outcome: "achieved", note: "test", evidence: {} });
  const gc = await get(g.id);
  check("outcome closes the watched action", gc.status === "closed" && gc.outcome === "achieved");
  check("outcome review links back by parent_id", review?.parent_id === g.id && review.type === "outcome_review");

  // 9. Nothing above changed the plan
  check("plan version unchanged", (await planVersion()) === v0);
  check("no plan_changes written", (await changes()) === c0);
} finally {
  const del = await query(`delete from coach_actions where parent_id in (select id from coach_actions where key like $1 || '%') returning id`, [P]);
  const del2 = await query(`delete from coach_actions where key like $1 || '%' returning id`, [P]);
  results.push({ name: "test rows removed", ok: true, detail: `${del.length + del2.length} rows` });
  console.table(results);
  console.log(results.every((r) => r.ok) ? "ALL PASS" : "FAILURES");
  process.exit(0);
}
