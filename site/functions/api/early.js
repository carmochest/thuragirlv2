// POST /api/early — the early-access list, kept in the Cloudflare D1 database bound as DB.
// View the list in Cloudflare: Storage & databases > D1 > thuragirl-waitlist > early_access.
//
// Two kinds of request, both JSON:
//   1. { email, plan?, lang?, ref? }      saves the email. Answers with { ok, token?, code? }.
//      code is this sign-up's own friend code (thuragirl.com/?ref=CODE shares it). It is made and
//      answered only when the email is new: entering an email that is already on the list answers
//      exactly as before, so nobody can learn another person's code, or that they signed up.
//   2. { email, token, answers: {...} }   adds the short questionnaire to that email's row.
//
// The token is handed out with step 1 and is needed for step 2, so knowing somebody's email is not
// enough to overwrite what they told us. An email that already has answers gets no new token.
// The table and any columns it lacks are created on first use.
// One visitor is shown a code for at most ten emails an hour. Past that every sign-up is still saved,
// with its code kept in the row, but the answer carries no code.

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PLANS = ["Standard", "Pro"];

// Tap-to-answer questions: only these values are stored.
const CHOICES = {
  biz_type: ["shop", "food", "services", "trading", "other"],
  years: ["lt1", "1to3", "gt3"],
  turnover: ["lt1_8m", "1_8to10m", "10to50m", "50to100m", "gt100m"],
  staff: ["1", "2to10", "11to50", "51to200", "gt200"],
  bank: ["kbank", "scb", "bbl", "ktb", "other"],
  vat: ["yes", "no", "unsure"],
  books: ["me", "firm", "team", "nobody"],
  app: ["flowaccount", "peak", "excel", "paper", "other"],
};
// Typed answers and their longest length. "biz" is the company name ("company" is the honeypot).
// Bigger than we serve well today (sales over about ฿100 million a year, or more than 50 staff).
// The visitor sees no difference: the row is only tagged so the team can follow up personally.
const ENTERPRISE = { turnover: ["gt100m"], staff: ["51to200", "gt200"] };
const segment = (v) => (ENTERPRISE.turnover.includes(v.turnover) || ENTERPRISE.staff.includes(v.staff) ? "enterprise_later" : null);

const TEXTS = { name: 80, biz: 120, line: 60 };
// Phone arrives in international form (+66812345678); anything else is dropped.
const PHONE = /^\+[1-9]\d{6,14}$/;

const COLUMNS = {
  plan: "TEXT",
  lang: "TEXT",
  country: "TEXT",
  ref_code: "TEXT",
  own_code: "TEXT",
  first_token: "INTEGER",
  token: "TEXT",
  name: "TEXT",
  company_name: "TEXT",
  phone: "TEXT",
  line_id: "TEXT",
  biz_type: "TEXT",
  years: "TEXT",
  turnover: "TEXT",
  staff: "TEXT",
  segment: "TEXT",
  bank: "TEXT",
  vat: "TEXT",
  books: "TEXT",
  app: "TEXT",
  answered_at: "TEXT",
};

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

// One line of plain text: no control characters, single spaces, trimmed, cut to max.
function text(v, max) {
  if (typeof v !== "string") return null;
  const s = v
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
  return s || null;
}

// Friend or referral code: letters, digits, dash and underscore, stored in capitals.
function refCode(v) {
  if (typeof v !== "string") return null;
  const s = v.trim().toUpperCase();
  return /^[A-Z0-9_-]{2,24}$/.test(s) ? s : null;
}

// A sign-up's own code to share: seven characters, none that are easily misread (no 0 O 1 I L).
// The app's referral codes are ^[A-Z0-9]{4,16}$, so these fit there unchanged; the app's own are six
// characters and the launch names (such as CHET) are words, so a seven-character draw meets neither.
const CODE_CHARS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
function newCode() {
  const b = crypto.getRandomValues(new Uint8Array(7));
  let s = "";
  // 248 is the largest multiple of 31 under 256: bytes above it are drawn again, so no letter is favoured
  for (let i = 0; i < 7; i++) {
    let v = b[i];
    while (v >= 248) v = crypto.getRandomValues(new Uint8Array(1))[0];
    s += CODE_CHARS[v % 31];
  }
  return s;
}

async function ensureTable(db) {
  await db
    .prepare("CREATE TABLE IF NOT EXISTS early_access (email TEXT PRIMARY KEY, plan TEXT, lang TEXT, country TEXT, signed_up_at TEXT NOT NULL)")
    .run();
  const have = new Set(((await db.prepare("PRAGMA table_info(early_access)").all()).results || []).map((r) => r.name));
  for (const [name, type] of Object.entries(COLUMNS)) {
    if (have.has(name)) continue;
    try {
      await db.prepare(`ALTER TABLE early_access ADD COLUMN ${name} ${type}`).run();
    } catch (e) {
      // two first requests at once: the other one added it
      if (!/duplicate column/i.test(String(e && e.message))) throw e;
    }
  }
  // no two sign-ups share a code (rows without one are not compared)
  await db.prepare("CREATE UNIQUE INDEX IF NOT EXISTS early_access_own_code ON early_access (own_code)").run();
  await db.prepare("CREATE TABLE IF NOT EXISTS early_tries (k TEXT PRIMARY KEY, win INTEGER NOT NULL, n INTEGER NOT NULL)").run();
}

// One visitor is shown a code for ten emails an hour: past that, new and existing emails answer alike,
// so a list of addresses cannot be tried. Nobody is turned away: many real people can share one
// address (an office, a mobile network). The visitor is counted by a fingerprint of the hour and their
// network address; the address itself is never stored, and counts from earlier hours are removed.
const TRIES_PER_HOUR = 10;
async function tooMany(db, request) {
  const ip = request.headers.get("CF-Connecting-IP");
  if (!ip) return false;
  try {
    const win = Math.floor(Date.now() / 3600000);
    const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(win + ":" + ip));
    const k = Array.from(new Uint8Array(d), (x) => x.toString(16).padStart(2, "0")).join("");
    const row = await withTable(db, () =>
      db.prepare("INSERT INTO early_tries (k, win, n) VALUES (?1, ?2, 1) ON CONFLICT(k) DO UPDATE SET n = n + 1 RETURNING n").bind(k, win).first()
    );
    if (row && row.n === 1) await db.prepare("DELETE FROM early_tries WHERE win < ?1").bind(win).run();
    return !!row && row.n > TRIES_PER_HOUR;
  } catch (e) {
    // counting must never stop a real sign-up
    console.error("early_tries failed", e && e.message);
    return false;
  }
}

// Runs fn; if the table or a column is missing, creates what is missing and runs it once more.
async function withTable(db, fn) {
  try {
    return await fn();
  } catch (e) {
    if (!/no such table|no such column|has no column/i.test(String(e && e.message))) throw e;
    await ensureTable(db);
    return await fn();
  }
}

async function signUp(db, b, email, request, quiet) {
  const plan = PLANS.includes(b.plan) ? b.plan : null;
  const lang = b.lang === "th" ? "th" : "en";
  const country = (request.cf && request.cf.country) || null;
  const ref = refCode(b.ref);
  const token = crypto.randomUUID();
  const now = new Date().toISOString();
  const save = (code) =>
    withTable(db, () =>
      db
        .prepare(
          "INSERT INTO early_access (email, plan, lang, country, signed_up_at, ref_code, token, own_code, first_token) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 1) " +
            "ON CONFLICT(email) DO UPDATE SET plan = COALESCE(excluded.plan, early_access.plan), " +
            // Entering an email again changes neither its own code nor its friend's code: whoever types
            // somebody's email must not be able to name themselves that person's friend. The token handed
            // out on a repeat is marked (first_token 0), so the answers sent with it cannot set a friend's code.
            "first_token = CASE WHEN early_access.answered_at IS NULL THEN 0 ELSE early_access.first_token END, " +
            "token = CASE WHEN early_access.answered_at IS NULL THEN excluded.token ELSE early_access.token END " +
            "RETURNING token, answered_at, own_code, signed_up_at"
        )
        .bind(email, plan, lang, country, now, ref, token, code)
        .first()
    );
  // The new code may, very rarely, be one somebody already has: draw again.
  let row;
  for (let tries = 0; ; tries++) {
    try {
      row = await save(newCode());
      break;
    } catch (e) {
      if (tries >= 4 || !/UNIQUE constraint failed: early_access\.own_code/i.test(String(e && e.message))) throw e;
    }
  }
  // signed_up_at is written only when the row is made, so this is true for a new email alone.
  const fresh = !!row && row.signed_up_at === now && !!row.own_code;
  const out = { ok: true };
  // Already answered: no token, so the page goes straight to "you're on the list".
  if (row && !row.answered_at && row.token === token) out.token = token;
  if (fresh && !quiet) out.code = row.own_code;
  return json(out);
}

async function saveAnswers(db, b, email) {
  const token = typeof b.token === "string" ? b.token : "";
  if (!/^[0-9a-f-]{36}$/.test(token)) return json({ error: "bad" }, 400);
  const a = b.answers;
  if (!a || typeof a !== "object" || Array.isArray(a)) return json({ error: "bad" }, 400);

  const v = {};
  for (const [k, max] of Object.entries(TEXTS)) v[k] = text(a[k], max);
  for (const [k, list] of Object.entries(CHOICES)) v[k] = list.includes(a[k]) ? a[k] : null;
  const phone = typeof a.phone === "string" && PHONE.test(a.phone) ? a.phone : null;
  // A friend's code is taken from the answers only with the token given when the row was made,
  // only when the row holds none yet, and never the person's own code.
  const ref = refCode(a.ref);

  const res = await withTable(db, () =>
    db
      .prepare(
        "UPDATE early_access SET name = ?3, company_name = ?4, phone = ?5, line_id = ?6, biz_type = ?7, years = ?8, vat = ?9, books = ?10, app = ?11, " +
          "ref_code = CASE WHEN first_token = 1 AND ref_code IS NULL AND ?12 IS NOT own_code THEN ?12 ELSE ref_code END, answered_at = ?13, turnover = ?14, staff = ?15, segment = ?16, bank = ?17 WHERE email = ?1 AND token = ?2 AND answered_at IS NULL"
      )
      .bind(email, token, v.name, v.biz, phone, v.line, v.biz_type, v.years, v.vat, v.books, v.app, ref, new Date().toISOString(), v.turnover, v.staff, segment(v), v.bank)
      .run()
  );
  if (!res.meta || !res.meta.changes) return json({ error: "token" }, 403);
  return json({ ok: true });
}

export async function onRequestPost({ request, env }) {
  const origin = request.headers.get("Origin");
  if (origin) {
    try {
      if (new URL(origin).host !== new URL(request.url).host) return json({ error: "origin" }, 403);
    } catch {
      return json({ error: "origin" }, 403);
    }
  }
  if (!(request.headers.get("Content-Type") || "").includes("application/json")) return json({ error: "bad" }, 400);
  if (Number(request.headers.get("Content-Length") || 0) > 4096) return json({ error: "bad" }, 400);

  let b;
  try {
    const raw = await request.text();
    if (raw.length > 4096) return json({ error: "bad" }, 400);
    b = JSON.parse(raw);
  } catch {
    return json({ error: "bad" }, 400);
  }
  if (!b || typeof b !== "object") return json({ error: "bad" }, 400);
  // honeypot field that people never see: bots fill it, so pretend success and save nothing
  if (b.company) return json({ ok: true });

  const email = String(b.email || "").trim().toLowerCase();
  if (email.length > 254 || !EMAIL.test(email)) return json({ error: "bad" }, 400);

  if (!env.DB) return json({ error: "unavailable" }, 503);
  try {
    if (b.answers !== undefined) return await saveAnswers(env.DB, b, email);
    // Past the limit the sign-up is still saved, so a real person on a shared network is never lost;
    // only the code is left out of the answer, which is what an email already on the list gets too.
    return await signUp(env.DB, b, email, request, await tooMany(env.DB, request));
  } catch (e) {
    console.error("early_access write failed", e && e.message);
    return json({ error: "unavailable" }, 503);
  }
}
