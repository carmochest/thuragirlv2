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
  test(`${left} left out: what was given is saved, and the questions can be finished later`, async () => {
    const { post, row } = website();
    const first = await post({ email });
    const signedUp = row(email).signed_up_at;
    assert.equal((await post({ email, token: first.token, answers: { ...given, vat: "no", biz: "Shop" } })).status, 200);
    assert.deepEqual([row(email).answered_at, row(email).vat, row(email).company_name], [null, "no", "Shop"]);
    // Back another day, with the same email: a given answer stays, an empty one is filled.
    const again = await post({ email });
    assert.ok(again.token);
    assert.equal((await post({ email, token: again.token, answers: { staff: "11to50", books: "nobody", vat: "yes" } })).status, 200);
    const now = row(email);
    assert.ok(now.answered_at);
    assert.deepEqual([now.staff, now.books, now.vat, now.company_name, now.signed_up_at], [given.staff ?? "11to50", given.books ?? "nobody", "no", "Shop", signedUp]);
  });
}

test("an answer that is not one of the choices counts as none", async () => {
  const { post, row } = website();
  const { token } = await post({ email });
  await post({ email, token, answers: { staff: "a few", books: "me" } });
  assert.deepEqual([row(email).staff, row(email).answered_at], [null, null]);
});

test("a team too large for the plans is marked, also when the answer comes later", async () => {
  const { post, row } = website();
  const { token } = await post({ email });
  await post({ email, token, answers: { books: "team" } });
  await post({ email, token: (await post({ email })).token, answers: { staff: "51to200" } });
  assert.deepEqual([row(email).segment, row(email).books, row(email).answered_at !== null], ["enterprise_later", "team", true]);
});

test("closed and opened again on the same page: a corrected answer counts, also for a cleared one", async () => {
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

test("a later visit changes no answer, friend code or mark, however often it is sent", async () => {
  const { post, row } = website();
  const first = await post({ email });
  await post({ email, token: first.token, answers: { staff: "1", name: "Som", ref: "NOK2" } });
  const { token } = await post({ email });
  assert.equal((await post({ email, token: first.token, answers: { books: "me" } })).status, 403);
  for (let n = 0; n < 2; n += 1) await post({ email, token, answers: { staff: "gt200", name: "Other", ref: "OTHER", vat: n ? "yes" : "no" } });
  assert.deepEqual([row(email).staff, row(email).segment, row(email).name, row(email).ref_code, row(email).vat, row(email).answered_at], ["1", null, "Som", "NOK2", "no", null]);
});
