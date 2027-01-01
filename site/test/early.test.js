// The sign-up function against a real SQL database (Node's own SQLite): node --test site/test/early.test.js
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { onRequestPost } from "../functions/api/early.js";

function website() {
  const db = new DatabaseSync(":memory:");
  const statement = (sql, values = []) => ({
    bind: (...given) => statement(sql, given),
    all: async () => ({ results: db.prepare(sql).all(...values) }),
    first: async () => db.prepare(sql).get(...values) ?? null,
    run: async () => ({ meta: { changes: db.prepare(sql).run(...values).changes } }),
  });
  const post = async (body) => {
    const response = await onRequestPost({ request: new Request("https://thuragirl.com/api/early", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }), env: { DB: { prepare: (sql) => statement(sql) } } });
    return { status: response.status, ...(await response.json()) };
  };
  return { post, row: (email) => ({ ...db.prepare("SELECT * FROM early_access WHERE email = ?1").get(email) }) };
}
const email = "owner@shop.co.th";

test("both answers given: finished, and the email gets no new token", async () => {
  const { post, row } = website();
  const { token } = await post({ email });
  assert.deepEqual(await post({ email, token, answers: { name: "Som", staff: "2to10", books: "me" } }), { status: 200, ok: true });
  assert.ok(row(email).answered_at);
  assert.equal(row(email).name, "Som");
  assert.deepEqual(await post({ email }), { status: 200, ok: true });
  assert.equal((await post({ email, token, answers: { staff: "1", books: "firm" } })).status, 403);
  assert.equal(row(email).staff, "2to10");
});

for (const [left, given] of [["staff", { books: "firm" }], ["books", { staff: "1" }], ["both", {}]]) {
  test(`${left} left out: what was given is saved, and the same visit can finish`, async () => {
    const { post, row } = website();
    const { token } = await post({ email });
    assert.equal((await post({ email, token, answers: { ...given, vat: "no" } })).status, 200);
    assert.deepEqual([row(email).answered_at, row(email).vat], [null, "no"]);
    await post({ email, token, answers: { staff: "11to50", books: "nobody", vat: "no" } });
    assert.ok(row(email).answered_at);
  });
}

for (const [when, answers] of [["nothing was answered", null], ["a part was answered", { staff: "1" }], ["all was answered", { staff: "1", books: "me" }]]) {
  test(`somebody else types the email when ${when}: no token, nothing changes, and the first visit goes on`, async () => {
    const { post, row } = website();
    const { token } = await post({ email, plan: "Pro" });
    if (answers) await post({ email, token, answers });
    const before = row(email);
    for (const body of [{ email, plan: "Standard", ref: "OTHER", lang: "th" }, { email, token: crypto.randomUUID(), plan: "Standard", ref: "OTHER" }]) assert.deepEqual(await post(body), { status: 200, ok: true });
    assert.equal((await post({ email, token: crypto.randomUUID(), answers: { books: "firm" } })).status, 403);
    assert.deepEqual(row(email), before);
    if (!before.answered_at) assert.equal((await post({ email, token, answers: { staff: "2to10", books: "me" } })).status, 200);
    assert.equal(row(email).staff, before.answered_at ? "1" : "2to10");
  });
}

test("the same visit after the page was loaded again: goes on, and earlier answers stay unless answered anew", async () => {
  const { post, row } = website();
  const { token } = await post({ email });
  const signedUp = row(email).signed_up_at;
  await post({ email, token, answers: { name: "Som", staff: "gt200", vat: "yes" } });
  assert.deepEqual(await post({ email, token, plan: "Pro", ref: "nok2" }), { status: 200, ok: true, token });
  await post({ email, token, again: true, answers: { staff: "1", books: "me", name: "" } });
  const now = row(email);
  assert.deepEqual([now.name, now.staff, now.segment, now.vat, now.plan, now.ref_code, now.signed_up_at], ["Som", "1", null, "yes", "Pro", "NOK2", signedUp]);
  assert.ok(now.answered_at);
  assert.deepEqual(await post({ email, token }), { status: 200, ok: true });
});

test("a token opens only the email it was made for", async () => {
  const { post, row } = website();
  const { token } = await post({ email });
  await post({ email: "other@shop.co.th" });
  assert.deepEqual(await post({ email: "other@shop.co.th", token }), { status: 200, ok: true });
  assert.equal((await post({ email: "other@shop.co.th", token, answers: { staff: "1", books: "me" } })).status, 403);
  assert.equal(row("other@shop.co.th").staff, null);
});

test("an answer that is not one of the choices counts as none", async () => {
  const { post, row } = website();
  const { token } = await post({ email });
  await post({ email, token, answers: { staff: "a few", books: "me" } });
  assert.deepEqual([row(email).staff, row(email).answered_at], [null, null]);
});

test("closed and opened again on the same page: a corrected answer counts, also a cleared one", async () => {
  const { post, row } = website();
  const { token } = await post({ email });
  await post({ email, token, answers: { staff: "gt200", vat: "yes", app: "excel" } });
  assert.equal(row(email).segment, "enterprise_later");
  await post({ email, token, answers: { staff: "1", books: "me", vat: "no" } });
  assert.deepEqual([row(email).staff, row(email).segment, row(email).vat, row(email).app], ["1", null, "no", null]);
});

test("the friend code from somebody's link stays when no other is typed", async () => {
  const { post, row } = website();
  const { token } = await post({ email, ref: "nok2" });
  await post({ email, token, answers: { staff: "1", books: "me" } });
  assert.equal(row(email).ref_code, "NOK2");
});

test("the mark for a team too large for the plans stays when the page was loaded again and the rest is answered", async () => {
  const { post, row } = website();
  const { token } = await post({ email });
  await post({ email, token, answers: { staff: "51to200" } });
  await post({ email, token, again: true, answers: { books: "team" } });
  assert.deepEqual([row(email).segment, row(email).staff, row(email).books, row(email).answered_at !== null], ["enterprise_later", "51to200", "team", true]);
});
