// Sends the people who signed up on thuragirl.com to the app, when the app has pilot places open. Nobody runs it by
// hand and the app never fetches the list: it is told who as many people are as it has places for, and nobody else.
//
// One run:
//   1. A delivery that got no answer is sent again under the same ID. The app does a delivery once.
//   2. Somebody who answered the questionnaire after they were sent is sent once more, so their answers arrive.
//   3. The app is asked how many places are open. That question is about nobody. It also says whether the run before
//      this one came to its end: Cloudflare may stop one halfway, and then nobody else would hear of it.
//   4. When some are, the app is asked who is next. It hears when each person who waits signed up and four of
//      their answers (WAITING), under a random ID made for this one question, and answers with the IDs it wants. It is not
//      told who anybody is, and the website does not know the order: that is the app's. More people than fit in one
//      question go in several, and one last question is about those the app wanted out of each.
//   5. Those people are sent. What the app answers is written beside each.
//
// What goes along then is in FIELDS. Never a name, a phone number or a LINE ID: the app refuses a delivery with one.

import { newKeyPair, signedMessage } from "./message.js";

/** What the app is told of a person, beside a random ID made for them here. */
export const FIELDS = ["email", "signed_up_at", "lang", "plan", "ref_code", "biz_type", "years", "vat", "books", "app", "staff", "company_name", "answered_at"];
/** What the app is told of somebody who waits, beside that random ID. Nothing that says who they are. */
export const WAITING = ["signed_up_at", "biz_type", "app", "staff", "books"];
/** What is read here and never sent. */
const OWN = ["segment"];
/** The most people one delivery may hold. */
const MOST = 20;
/** The most people one question may hold. */
const MOST_WAITING = 1000;
/**
 * The most such questions in one run, before the last one about who was wanted: twenty thousand people. Cloudflare's
 * free plan stops a run at 50 calls and at 50 questions to the database, and a run needs up to 22 of its own. More
 * people than that and the run fails, which is seen, and sends nobody. It never leaves anybody out quietly.
 */
const MOST_QUESTIONS = 20;
/** Somebody who has only left an email may be answering the questions right now: they wait this long. */
const ANSWERING_MS = 60 * 60 * 1000;
/** People the app leaves out free their places again, so a run asks more than once. It never goes on for ever. */
const ROUNDS = 5;
/** How a run went, while it is under way or was cut off, and when it could not do its work. */
const [STARTED, FAILED] = ["started", "failed"];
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
export async function run({ db, appUrl, access, fetcher = fetch, now = () => new Date(), newId = () => crypto.randomUUID() }) {
  const key = await senderKey(db, now());
  const ended = (how) => db.prepare("UPDATE app_sender SET ran_at = ?1, went = ?2 WHERE id = 1").bind(now().toISOString(), how).run();
  // Before anything else: a run that Cloudflare stops never gets to say how it went, and this then stays.
  await ended(STARTED);
  const finished = ![STARTED, FAILED].includes(key.went);
  let went = FAILED;
  try {
    went = await deliver({ db, privateKey: key.private_key, appUrl, access, fetcher, now, newId, finished });
    return went;
  } finally {
    await ended(went);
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

  let questions = 0;
  for (let round = 0; round < ROUNDS; round += 1) {
    const places = await ask(to, "places", newId(), { finished: to.finished });
    if (places === null) return "the app is not listening yet";
    if (!Number.isInteger(places.open)) throw new Error("the app's answer about places cannot be read");
    if (places.open < 1) return "no place is open";
    const next = await whoIsNext(to, people, places.open);
    if (next === null) return "the app is not listening yet";
    if (next.questions === 0) return "nobody is waiting";
    const sending = next.wanted;
    if (sending.length === 0) return "nobody who waits is next yet";
    const delivery = newId();
    await db.batch(sending.map((one) => db.prepare("INSERT INTO app_sent (email, entry, delivery, state, told_answers, sent_at) VALUES (?1, ?2, ?3, 'sending', ?4, ?5)").bind(one.email, one.entry, delivery, one.answered_at, now().toISOString())));
    const became = await send(to, delivery, sending);
    if (became === null) return "the app is not listening yet";
    if (Object.values(became).includes("no_place")) return "sent";
    questions += next.questions;
    // Another round asks about everybody again. Where that is too much for one run, the next hour goes on.
    if (questions + next.questions > MOST_QUESTIONS) return "sent";
  }
  return "sent";
}

/**
 * Who of everybody who waits is next. The app is asked about a thousand at a time and then once more about those it
 * wanted out of each thousand. That gives the same people as asking about everybody at once: the app's order looks
 * at one person at a time, so whoever is among the first of all is among the first of their thousand. Nobody is
 * written down until the last answer is in. `null` when the app is not listening.
 */
async function whoIsNext(to, people, open) {
  let wanted = [];
  let questions = 0;
  let after = "";
  for (;;) {
    const waiting = await all(waitingPeople(to.db, people, to.now(), after));
    if (waiting.length === 0) break;
    if (questions === MOST_QUESTIONS) throw new Error("more people wait than one run can ask about");
    const theirs = await pick(to, waiting, open);
    if (theirs === null) return null;
    questions += 1;
    wanted.push(...theirs);
    if (waiting.length < MOST_WAITING) break;
    after = waiting.at(-1).email;
  }
  if (questions > 1 && wanted.length > 0) wanted = await pick(to, wanted, open);
  return wanted && { wanted, questions };
}

/** One question about at most a thousand people, each under a new ID: those the app wants, with that ID as `entry`. `null` when it is not listening. */
async function pick(to, people, open) {
  const waiting = people.map((one) => ({ ...one, entry: to.newId() }));
  const answer = await ask(to, "next", to.newId(), { waiting: waiting.map((one) => ({ entry: one.entry, ...only(WAITING, one) })) });
  if (answer === null) return null;
  const wanted = new Set(Array.isArray(answer.next) ? answer.next : [null]);
  const byEntry = new Map(waiting.map((one) => [one.entry, one]));
  const picked = [...wanted].map((entry) => byEntry.get(entry)).filter(Boolean); // in the app's order
  // Never more than it said there are places, and nobody it was not asked about.
  if (picked.length !== wanted.size || picked.length > Math.min(open, MOST)) throw new Error("the app's answer about who is next cannot be read");
  return picked;
}

/**
 * The next thousand of those who wait, by address: the order they are read in says nothing about who is next, which
 * is the app's to say. Not named to it at all: a company too big for the plans on sale, a test address, and somebody
 * who may still be answering the questions.
 */
function waitingPeople(db, people, now, after) {
  return db.prepare(
    `SELECT p.* FROM ${people} p
     WHERE p.email > ?2
       AND p.email NOT IN (SELECT email FROM app_sent)
       AND p.email NOT LIKE '%@example.com'
       AND p.segment IS NULL
       AND (p.answered_at IS NOT NULL OR p.signed_up_at <= ?1)
     ORDER BY p.email LIMIT ${MOST_WAITING}`,
  ).bind(new Date(now.getTime() - ANSWERING_MS).toISOString(), after);
}

/** Only the named fields of somebody, without those they left empty. */
const only = (fields, one) => Object.fromEntries(fields.filter((name) => one[name] != null).map((name) => [name, one[name]]));

/** Send one delivery and write down what became of each. `null` when the app is not listening; the delivery then waits. */
async function send(to, delivery, people) {
  const answer = await ask(to, "sign-ups", delivery, { people: people.map((one) => ({ entry: one.entry, ...only(FIELDS, one) })) });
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
async function ask({ privateKey, appUrl, access, fetcher, now }, route, id, more) {
  const message = await signedMessage(privateKey, `app/${route}`, id, now(), more);
  const response = await fetcher(`${appUrl}/api/website/${route}`, {
    method: "POST",
    // The app takes calls that change something only from its own address. What lets this one in is the signature.
    // While a sign-in wall (Cloudflare Access) stands before the app, a service token lets this one through it as well.
    headers: { "Content-Type": "application/json", Origin: appUrl, ...(access?.id && access?.secret ? { "CF-Access-Client-Id": access.id, "CF-Access-Client-Secret": access.secret } : {}) },
    body: JSON.stringify({ message }),
    redirect: "manual",
    signal: AbortSignal.timeout(20_000),
  });
  if (response.status === 404) return null;
  if (response.status !== 200) throw new Error(`the app answered ${response.status} to ${route}${[302, 403].includes(response.status) ? ", which looks like a sign-in wall before it" : ""}`);
  return response.json();
}

const all = async (statement) => (await statement.all()).results || [];
