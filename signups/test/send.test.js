import assert from "node:assert/strict";
import { createPublicKey, verify } from "node:crypto";
import { test } from "node:test";
import { onRequestPost as early } from "../../site/functions/api/early.js";
import worker from "../src/index.js";
import { run, senderKey } from "../src/send.js";
import { d1, signUp } from "./d1.js";

const NOW = new Date("2027-01-18T00:05:00.000Z");
const APP = "https://app.example";

/** Stands in for the app: checks every message as the app does, and gives as many places as it is told it has. */
function app(db, { open = 20, picks = (waiting) => waiting, becomes = () => "taken" } = {}) {
  const it = {
    open, picks, becomes, deliveries: [], questions: 0, waiting: [], headers: [], status: 200, loseAnswer: false,
    async fetcher(url, init) {
      const { message } = JSON.parse(init.body);
      const [header, payload, signature] = message.split(".");
      const { public_key: key } = await db.prepare("SELECT public_key FROM app_sender").first();
      const spki = createPublicKey({ key: Buffer.from(key, "base64"), format: "der", type: "spki" });
      assert.ok(verify("sha256", Buffer.from(`${header}.${payload}`), { key: spki, dsaEncoding: "ieee-p1363" }, Buffer.from(signature, "base64url")));
      assert.equal(Buffer.from(header, "base64url").toString(), '{"alg":"ES256","typ":"JWT"}');
      const said = JSON.parse(Buffer.from(payload, "base64url").toString());
      const route = url.slice(`${APP}/api/website/`.length);
      assert.deepEqual([said.iss, said.aud, said.iat, init.method, init.headers.Origin], ["thuragirl.com", `app/${route}`, NOW.getTime() / 1000, "POST", APP]);
      it.headers.push(init.headers);
      if (it.status !== 200) return new Response("no", { status: it.status });
      if (route === "places") {
        assert.deepEqual(Object.keys(said), ["iss", "aud", "iat", "jti"]);
        it.questions += 1;
        return Response.json({ open: it.open });
      }
      if (route === "next") {
        assert.deepEqual(Object.keys(said), ["iss", "aud", "iat", "jti", "waiting"]);
        it.waiting.push(said.waiting);
        const picked = it.picks(said.waiting);
        return Response.json({ next: Array.isArray(picked) ? picked.slice(0, Math.min(it.open, 20)).map((one) => one.entry) : picked });
      }
      it.deliveries.push({ id: said.jti, people: said.people });
      const entries = Object.fromEntries(said.people.map((one) => [one.entry, it.becomes(one)]));
      it.open -= Object.values(entries).filter((one) => one === "taken").length;
      if (it.loseAnswer) throw new Error("the line dropped");
      return Response.json({ entries });
    },
    emails: () => it.deliveries.map((one) => one.people.map((person) => person.email)),
  };
  return it;
}

const go = (db, to, now = NOW) => run({ db, appUrl: APP, fetcher: to.fetcher, now: () => now });
const day = (n) => `2026-12-${String(n).padStart(2, "0")}T03:00:00.000Z`;
const states = async (db) => Object.fromEntries((await db.prepare("SELECT email, state FROM app_sent ORDER BY email").all()).results.map((row) => [row.email, row.state]));

test("a person goes with what the app prefills, and never with a name, a phone number or a LINE ID", async () => {
  const db = d1();
  await signUp(db, early, "salon@shop.co.th", { plan: "Pro", ref: "chet", at: day(5), answers: { name: "Khun Secret", biz: "ร้านทำผม", phone: "+66812345678", line: "secret", biz_type: "services", years: "gt3", turnover: "1_8to10m", staff: "2to10", bank: "kbank", vat: "yes", books: "me", app: "paper" } });
  await signUp(db, early, "quiet@shop.co.th", { lang: "en", at: day(6) });
  const to = app(db);
  assert.equal(await go(db, to), "nobody is waiting");
  const [{ people: [salon, quiet] }] = to.deliveries;
  const { entry, ...told } = salon;
  assert.match(entry, /^[0-9a-f-]{36}$/);
  assert.deepEqual(told, { email: "salon@shop.co.th", signed_up_at: day(5), lang: "th", plan: "Pro", ref_code: "CHET", biz_type: "services", years: "gt3", vat: "yes", books: "me", app: "paper", company_name: "ร้านทำผม", answered_at: day(5) });
  assert.deepEqual({ ...quiet, entry: 0 }, { entry: 0, email: "quiet@shop.co.th", signed_up_at: day(6), lang: "en" });
  // Sent once: the next run has nobody.
  assert.equal(await go(db, to), "nobody is waiting");
  assert.equal(to.deliveries.length, 1);
});

test("no place open: the app is asked, and told of nobody", async () => {
  const db = d1();
  assert.equal(await go(db, app(db)), "nobody signed up yet");
  await signUp(db, early, "a@shop.co.th", { at: day(1) });
  const to = app(db, { open: 0 });
  assert.equal(await go(db, to), "no place is open");
  assert.deepEqual([to.questions, to.deliveries.length, await states(db)], [1, 0, {}]);
});

test("no more people than places, whoever signed up first", async () => {
  const db = d1();
  for (const [n, who] of [[3, "c"], [1, "a"], [2, "b"]]) await signUp(db, early, `${who}@shop.co.th`, { at: day(n) });
  const to = app(db, { open: 2 });
  assert.equal(await go(db, to), "no place is open");
  assert.deepEqual(to.emails(), [["a@shop.co.th", "b@shop.co.th"]]);
  // A place more, and only the next one goes.
  to.open = 1;
  await go(db, to);
  assert.deepEqual(to.emails()[1], ["c@shop.co.th"]);
});

test("twenty at a time at the most", async () => {
  const db = d1();
  for (let n = 0; n < 23; n += 1) await signUp(db, early, `p${String(n).padStart(2, "0")}@shop.co.th`, { at: day(1) });
  const to = app(db, { open: 50 });
  await go(db, to);
  assert.deepEqual(to.emails().map((one) => one.length), [20, 3]);
});

test("who is next is for the app to say, and it is not told who anybody is", async () => {
  const db = d1();
  await signUp(db, early, "a@shop.co.th", { at: day(1), plan: "Pro", ref: "chet", answers: { biz: "Shop A", biz_type: "food", app: "excel", vat: "yes" } });
  await signUp(db, early, "b@shop.co.th", { at: day(2) });
  await signUp(db, early, "c@shop.co.th", { at: day(3), answers: { biz_type: "other" } });
  const to = app(db, { open: 1, picks: (waiting) => waiting.filter((one) => one.biz_type === "other") });
  await go(db, to);
  assert.deepEqual(to.emails(), [["c@shop.co.th"]]);
  const [first] = to.waiting;
  assert.deepEqual(first.map(({ entry, ...told }) => told), [{ signed_up_at: day(1), biz_type: "food", app: "excel" }, { signed_up_at: day(2) }, { signed_up_at: day(3), biz_type: "other" }]);
  assert.equal(to.deliveries[0].people[0].entry, first[2].entry);
  // Nobody who waits is next yet: nobody is sent. And the next question has new IDs for the same people.
  to.open = 5;
  assert.equal(await go(db, to), "nobody who waits is next yet");
  assert.equal(to.deliveries.length, 1);
  const before = new Set(first.map((one) => one.entry));
  assert.ok(to.waiting[1].length === 2 && to.waiting[1].every((one) => !before.has(one.entry)));
});

test("the app is asked about a thousand people at the most, the longest standing", async () => {
  const db = d1();
  await signUp(db, early, "last@shop.co.th", { at: day(9) });
  await db.batch(Array.from({ length: 1000 }, (_, n) => db.prepare("INSERT INTO early_access (email, signed_up_at) VALUES (?1, ?2)").bind(`p${n}@shop.co.th`, day(1))));
  const to = app(db, { picks: () => [] });
  await go(db, to);
  assert.deepEqual([to.waiting[0].length, to.waiting[0].some((one) => one.signed_up_at === day(9))], [1000, false]);
});

test("an answer about who is next that makes no sense sends nobody", async () => {
  const db = d1();
  for (const [n, who] of ["a", "b"].entries()) await signUp(db, early, `${who}@shop.co.th`, { at: day(n + 1) });
  const to = app(db);
  const answers = [() => "all", () => undefined, () => [{ entry: "somebody-else" }]];
  for (const picks of answers) {
    to.picks = picks;
    await assert.rejects(go(db, to), /who is next cannot be read/);
  }
  // More than there are places.
  to.picks = (waiting) => waiting;
  const more = { fetcher: async (url, init) => (url.endsWith("/places") ? Response.json({ open: 1 }) : to.fetcher(url, init)) };
  await assert.rejects(go(db, more), /who is next cannot be read/);
  assert.deepEqual([to.deliveries.length, await states(db)], [0, {}]);
});

test("a sign-in wall before the app: the token goes along when it is whole, and a wall that stays shut is a failure", async () => {
  const db = d1();
  await signUp(db, early, "a@shop.co.th", { at: day(1) });
  const token = { "CF-Access-Client-Id": "one.access", "CF-Access-Client-Secret": "two" };
  const sent = async (access) => {
    const to = app(db, { open: 0 });
    await run({ db, appUrl: APP, access, fetcher: to.fetcher, now: () => NOW });
    return Object.fromEntries(Object.entries(to.headers[0]).filter(([name]) => name.startsWith("CF-")));
  };
  assert.deepEqual(await sent({ id: "one.access", secret: "two" }), token);
  for (const access of [undefined, {}, { id: "one.access" }, { secret: "two" }]) assert.deepEqual(await sent(access), {});
  const to = app(db);
  for (const status of [302, 403]) {
    to.status = status;
    await assert.rejects(go(db, to), /sign-in wall/);
  }
  assert.deepEqual(await states(db), {});
});

test("a company too big for the plans on sale is never sent", async () => {
  const db = d1();
  await signUp(db, early, "staff@big.co.th", { at: day(1), answers: { biz_type: "services", staff: "51to200" } });
  await signUp(db, early, "sales@big.co.th", { at: day(2), answers: { biz_type: "services", turnover: "gt100m" } });
  await signUp(db, early, "small@shop.co.th", { at: day(3), answers: { biz_type: "services", staff: "1" } });
  const to = app(db);
  await go(db, to);
  // Not even named in the question.
  assert.deepEqual([to.waiting[0].length, to.emails()], [1, [["small@shop.co.th"]]]);
  assert.deepEqual(await states(db), { "small@shop.co.th": "taken" });
});

test("somebody who may be answering the questions right now is given an hour", async () => {
  const db = d1();
  await signUp(db, early, "now@shop.co.th", { at: "2027-01-17T23:05:00.001Z" });
  await signUp(db, early, "done@shop.co.th", { at: "2027-01-18T00:01:00.000Z", answers: { vat: "no" } });
  await signUp(db, early, "hour@shop.co.th", { at: "2027-01-17T23:05:00.000Z" });
  const to = app(db);
  await go(db, to);
  assert.deepEqual(to.emails(), [["hour@shop.co.th", "done@shop.co.th"]]);
});

test("left out or known: not sent again, and the next in line gets the place in the same run", async () => {
  const db = d1();
  for (const [n, who] of ["team", "old", "real"].entries()) await signUp(db, early, `${who}@shop.co.th`, { at: day(n + 1) });
  await signUp(db, early, "test@example.com", { at: day(1) });
  const to = app(db, { open: 1, becomes: ({ email }) => ({ "team@shop.co.th": "left_out", "old@shop.co.th": "known" })[email] ?? "taken" });
  assert.equal(await go(db, to), "no place is open");
  assert.deepEqual(to.emails(), [["team@shop.co.th"], ["old@shop.co.th"], ["real@shop.co.th"]]);
  to.open = 5;
  await go(db, to);
  assert.equal(to.deliveries.length, 3);
  assert.deepEqual(await states(db), { "old@shop.co.th": "known", "real@shop.co.th": "taken", "team@shop.co.th": "left_out" });
});

test("no place after all: back in line, and tried at the next run, not at once", async () => {
  const db = d1();
  await signUp(db, early, "a@shop.co.th", { at: day(1) });
  const to = app(db, { becomes: () => "no_place" });
  assert.equal(await go(db, to), "sent");
  assert.deepEqual([to.deliveries.length, await states(db)], [1, {}]);
  to.becomes = () => "taken";
  await go(db, to);
  assert.deepEqual(await states(db), { "a@shop.co.th": "taken" });
  assert.notEqual(to.deliveries[0].people[0].entry, to.deliveries[1].people[0].entry);
});

test("no answer came: the same delivery goes again, before anybody new, without whoever was removed meanwhile", async () => {
  const db = d1();
  for (const [n, who] of ["a", "b", "gone"].entries()) await signUp(db, early, `${who}@shop.co.th`, { at: day(n + 1) });
  const to = app(db, { open: 3 });
  to.loseAnswer = true;
  await assert.rejects(go(db, to), /line dropped/);
  assert.deepEqual(new Set(Object.values(await states(db))), new Set(["sending"]));
  assert.equal((await senderKey(db, NOW)).went, "failed");
  await signUp(db, early, "new@shop.co.th", { at: day(1) });
  await db.prepare("DELETE FROM early_access WHERE email = 'gone@shop.co.th'").run();
  Object.assign(to, { loseAnswer: false, open: 1 });
  await go(db, to);
  const [first, second, third] = to.deliveries;
  assert.equal(second.id, first.id);
  const entries = (one) => Object.fromEntries(one.people.map((person) => [person.email, person.entry]));
  const { "gone@shop.co.th": _, ...kept } = entries(first);
  assert.deepEqual(entries(second), kept);
  assert.equal(third, undefined); // the stand-in counted both deliveries, so no place is left for the new one
  assert.deepEqual(await states(db), { "a@shop.co.th": "taken", "b@shop.co.th": "taken" });
});

test("answers given after somebody was sent follow once, though no place is open", async () => {
  const db = d1();
  const token = await signUp(db, early, "a@shop.co.th", { at: day(1) });
  const known = await signUp(db, early, "known@shop.co.th", { at: day(2) });
  const to = app(db, { open: 2, becomes: ({ email }) => (email.startsWith("known") ? "known" : "taken") });
  await go(db, to);
  for (const [email, theirs] of [["a@shop.co.th", token], ["known@shop.co.th", known]]) {
    await early({ request: new Request("https://thuragirl.com/api/early", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, token: theirs, answers: { vat: "yes" } }) }), env: { DB: db } });
  }
  to.open = 0;
  for (let n = 0; n < 2; n += 1) await go(db, to);
  assert.deepEqual(to.emails(), [["a@shop.co.th", "known@shop.co.th"], ["a@shop.co.th"]]);
  const [before, after] = to.deliveries.map((one) => one.people[0]);
  assert.deepEqual([after.entry === before.entry, after.vat, to.deliveries[0].id === to.deliveries[1].id], [true, "yes", false]);
});

test("an app that is not listening yet is no failure and loses nobody; a refusal or an answer of no sense is one", async () => {
  const db = d1();
  await signUp(db, early, "a@shop.co.th", { at: day(1) });
  const to = app(db);
  to.status = 404;
  assert.equal(await go(db, to), "the app is not listening yet");
  for (const status of [401, 302, 500]) {
    to.status = status;
    await assert.rejects(go(db, to), new RegExp(`answered ${status}`));
  }
  assert.deepEqual(await states(db), {});
  to.status = 200;
  to.becomes = () => "maybe";
  await assert.rejects(go(db, to), /cannot be read/);
  assert.deepEqual(await states(db), { "a@shop.co.th": "sending" });
  to.open = "many";
  to.becomes = () => "taken";
  await assert.rejects(go(db, to), /cannot be read/); // the delivery is done by now, the question is not
  assert.deepEqual(await states(db), { "a@shop.co.th": "taken" });
});

test("an older table without the later columns still works", async () => {
  const db = d1();
  await db.prepare("CREATE TABLE early_access (email TEXT PRIMARY KEY, signed_up_at TEXT NOT NULL)").run();
  await db.prepare("INSERT INTO early_access VALUES ('a@shop.co.th', '2026-12-01T03:00:00.000Z')").run();
  const to = app(db);
  await go(db, to);
  assert.deepEqual(to.emails(), [["a@shop.co.th"]]);
});

test("the page makes the key once, shows only its public half, and starts nothing", async () => {
  const db = d1();
  const get = (path = "/", method = "GET") => worker.fetch(new Request(`https://signups.example${path}`, { method }), { DB: db, APP_URL: APP });
  const [first, second] = [await (await get()).text(), await (await get()).text()];
  const { public_key: publicKey, private_key: privateKey } = await db.prepare("SELECT public_key, private_key FROM app_sender").first();
  assert.match(publicKey, /^[A-Za-z0-9+/]{122}==$/);
  assert.ok(first.includes(publicKey) && !first.includes(privateKey) && !first.includes(privateKey.slice(40, 80)));
  assert.equal(first, second);
  assert.deepEqual([(await get("/run")).status, (await get("/", "POST")).status], [404, 404]);
  assert.deepEqual(await db.prepare("SELECT ran_at FROM app_sender").first(), { ran_at: null });
});

test("opened twice at once, the page still ends up with one key", async () => {
  const db = d1();
  const [one, other] = await Promise.all([senderKey(db, NOW), senderKey(db, NOW)]);
  assert.equal(one.public_key, other.public_key);
  assert.match(one.public_key, /^[A-Za-z0-9+/]{122}==$/);
});
