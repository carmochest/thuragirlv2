// Sends the people who signed up on thuragirl.com to the app, when the app has pilot places open. Nobody runs it by
// hand and the app never fetches the list: it is told about as many people as it has places for, and nobody else.
//
// One run:
//   1. A delivery that got no answer is sent again under the same ID. The app does a delivery once.
//   2. Somebody who answered the questionnaire after they were sent is sent once more, so their answers arrive.
//   3. The app is asked how many places are open. That question is about nobody.
//   4. That many people, the next in line, are sent. What the app answers is written beside each.
//
// What goes along is in FIELDS. Never a name, a phone number or a LINE ID: the app refuses a delivery with one.

import { newKeyPair, signedMessage } from "./message.js";

/** What the app is told of a person, beside a random ID made for them here. */
export const FIELDS = ["email", "signed_up_at", "lang", "plan", "ref_code", "biz_type", "years", "vat", "books", "app", "company_name", "answered_at"];
/** What is read here and never sent. */
const OWN = ["segment"];
/** The most people one delivery may hold. */
const MOST = 20;
/** Somebody who has only left an email may be answering the questions right now: they wait this long. */
const ANSWERING_MS = 60 * 60 * 1000;
/** People the app leaves out free their places again, so a run asks more than once. It never goes on for ever. */
const ROUNDS = 5;
const OUTCOMES = ["taken", "known", "left_out", "no_place"];

const TABLES = [
  // One row: the key pair this sender made for itself, and how its last run went.
  "CREATE TABLE IF NOT EXISTS app_sender (id INTEGER PRIMARY KEY CHECK (id = 1), public_key TEXT NOT NULL, private_key TEXT NOT NULL, made_at TEXT NOT NULL, ran_at TEXT, went TEXT)",
  // Who was sent. state: sending (no answer yet), taken, known, left_out. told_answers: the answers' time when they were sent.
  "CREATE TABLE IF NOT EXISTS app_sent (email TEXT PRIMARY KEY, entry TEXT NOT NULL UNIQUE, delivery TEXT NOT NULL, state TEXT NOT NULL, told_answers TEXT, sent_at TEXT NOT NULL)",
];

/** The sender's key pair, made the first time anybody asks for it. Two at once end up with the same one. */
export async function senderKey(db, now) {
  await db.batch(TABLES.map((sql) => db.prepare(sql)));
  const read = () => db.prepare("SELECT public_key, private_key, ran_at, went FROM app_sender WHERE id = 1").first();
  const have = await read();
  if (have) return have;
  const pair = await newKeyPair();
  await db.prepare("INSERT INTO app_sender (id, public_key, private_key, made_at) VALUES (1, ?1, ?2, ?3) ON CONFLICT (id) DO NOTHING").bind(pair.publicKey, pair.privateKey, now.toISOString()).run();
  return read();
}

/** One run. Answers how it went in a word or two, with no person in it; throws when the app could not be told. */
export async function run({ db, appUrl, fetcher = fetch, now = () => new Date(), newId = () => crypto.randomUUID() }) {
  const key = await senderKey(db, now());
  let went = "failed";
  try {
    went = await deliver({ db, privateKey: key.private_key, appUrl, fetcher, now, newId });
    return went;
  } finally {
    await db.prepare("UPDATE app_sender SET ran_at = ?1, went = ?2 WHERE id = 1").bind(now().toISOString(), went).run();
  }
}

async function deliver(to) {
  const { db, now, newId } = to;
  const have = new Set((await all(db.prepare("PRAGMA table_info(early_access)"))).map((column) => column.name));
  if (have.size === 0) return "nobody signed up yet";
  // The website adds a column the first time it is needed, so an older table lacks some.
  const columns = [...FIELDS, ...OWN].map((name) => (have.has(name) ? `e.${name}` : `NULL AS ${name}`)).join(", ");
  const people = `(SELECT ${columns} FROM early_access e)`;

  const waiting = await all(db.prepare("SELECT delivery FROM app_sent WHERE state = 'sending' GROUP BY delivery ORDER BY min(sent_at), delivery"));
  for (const { delivery } of waiting) {
    // Somebody the website has removed since then is not sent again.
    await db.prepare("DELETE FROM app_sent WHERE delivery = ?1 AND state = 'sending' AND email NOT IN (SELECT email FROM early_access)").bind(delivery).run();
    const again = await all(db.prepare(`SELECT p.*, s.entry FROM app_sent s JOIN ${people} p ON p.email = s.email WHERE s.delivery = ?1 AND s.state = 'sending' ORDER BY s.entry`).bind(delivery));
    if (again.length > 0 && (await send(to, delivery, again)) === null) return "the app is not listening yet";
  }

  const answered = await all(db.prepare(
    `SELECT p.*, s.entry FROM app_sent s JOIN ${people} p ON p.email = s.email
     WHERE s.state = 'taken' AND p.answered_at IS NOT NULL AND (s.told_answers IS NULL OR p.answered_at > s.told_answers)
     ORDER BY p.answered_at, p.email LIMIT ${MOST}`));
  if (answered.length > 0) {
    const delivery = newId();
    await db.batch(answered.map((one) => db.prepare("UPDATE app_sent SET delivery = ?2, state = 'sending', told_answers = ?3, sent_at = ?4 WHERE email = ?1").bind(one.email, delivery, one.answered_at, now().toISOString())));
    if ((await send(to, delivery, answered)) === null) return "the app is not listening yet";
  }

  for (let round = 0; round < ROUNDS; round += 1) {
    const places = await ask(to, "places", newId());
    if (places === null) return "the app is not listening yet";
    if (!Number.isInteger(places.open) || typeof places.servicesFirst !== "boolean") throw new Error("the app's answer about places cannot be read");
    if (places.open < 1) return "no place is open";
    const next = await all(nextInLine(db, people, places, now()));
    if (next.length === 0) return "nobody is waiting";
    const delivery = newId();
    const sending = next.map((one) => ({ ...one, entry: newId() }));
    await db.batch(sending.map((one) => db.prepare("INSERT INTO app_sent (email, entry, delivery, state, told_answers, sent_at) VALUES (?1, ?2, ?3, 'sending', ?4, ?5)").bind(one.email, one.entry, delivery, one.answered_at, now().toISOString())));
    const became = await send(to, delivery, sending);
    if (became === null) return "the app is not listening yet";
    if (Object.values(became).includes("no_place")) return "sent";
  }
  return "sent";
}

/**
 * The next people in line, as many as there are places. The order is the app's own (`pilot_invites_offer`), because
 * the app only sorts what it is sent. While the first places are kept for services: people who sell services or
 * skipped that question, those whose books are in FlowAccount or PEAK after the others, then services before
 * skipped. Always: whoever signed up first. A company too big for the plans on sale is never sent, and nothing in
 * the app would notice if it were.
 */
function nextInLine(db, people, { open, servicesFirst }, now) {
  const services = "CASE WHEN p.app IN ('flowaccount', 'peak') THEN 2 ELSE 0 END + CASE WHEN p.biz_type = 'services' THEN 0 ELSE 1 END, ";
  return db.prepare(
    `SELECT p.* FROM ${people} p
     WHERE p.email NOT IN (SELECT email FROM app_sent)
       AND p.email NOT LIKE '%@example.com'
       AND p.segment IS NULL
       AND (p.answered_at IS NOT NULL OR p.signed_up_at <= ?1)
       ${servicesFirst ? "AND (p.biz_type IS NULL OR p.biz_type = 'services')" : ""}
     ORDER BY ${servicesFirst ? services : ""}p.signed_up_at, p.email LIMIT ?2`,
  ).bind(new Date(now.getTime() - ANSWERING_MS).toISOString(), Math.min(open, MOST));
}

/** Send one delivery and write down what became of each. `null` when the app is not listening; the delivery then waits. */
async function send(to, delivery, people) {
  const told = people.map((one) => Object.fromEntries([["entry", one.entry], ...FIELDS.filter((name) => one[name] != null).map((name) => [name, one[name]])]));
  const answer = await ask(to, "sign-ups", delivery, told);
  if (answer === null) return null;
  const became = answer.entries;
  if (!became || people.some((one) => !OUTCOMES.includes(became[one.entry]))) throw new Error("the app's answer about a delivery cannot be read");
  await to.db.batch(people.map((one) =>
    became[one.entry] === "no_place"
      ? // The app kept nothing about them: back in line.
        to.db.prepare("DELETE FROM app_sent WHERE entry = ?1").bind(one.entry)
      : to.db.prepare("UPDATE app_sent SET state = ?2 WHERE entry = ?1").bind(one.entry, became[one.entry])));
  return became;
}

/** Call the app. `null` when it answers that there is no such address: the website's key is not in its settings yet. */
async function ask({ privateKey, appUrl, fetcher, now }, route, id, people) {
  const message = await signedMessage(privateKey, `app/${route}`, id, now(), people);
  const response = await fetcher(`${appUrl}/api/website/${route}`, {
    method: "POST",
    // The app takes calls that change something only from its own address. What lets this one in is the signature.
    headers: { "Content-Type": "application/json", Origin: appUrl },
    body: JSON.stringify({ message }),
    redirect: "manual",
    signal: AbortSignal.timeout(20_000),
  });
  if (response.status === 404) return null;
  if (response.status !== 200) throw new Error(`the app answered ${response.status} to ${route}`);
  return response.json();
}

const all = async (statement) => (await statement.all()).results || [];
