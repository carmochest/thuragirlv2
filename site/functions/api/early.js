// POST /api/early — the early-access list, kept in the Cloudflare D1 database bound as DB.
// View the list in Cloudflare: Storage & databases > D1 > thuragirl-waitlist > early_access.
//
// Two kinds of request, both JSON:
//   1. { email, plan?, lang?, ref? }      saves the email. Answers with { ok, token? }.
//   2. { email, token, answers: {...} }   adds the short questionnaire to that email's row.
//
// The token is handed out once, to the visit that signed the email up, and is needed for everything after it.
// Typing an email that is on the list already changes nothing and gives no token: it proves nothing about whose it is.
//
// Two of the questions need an answer: staff and books. Somebody who closes the questions before both are answered has
// what they gave saved, and is not finished: the same visit can go on.
// The table and any columns it lacks are created on first use.

const TOKEN = /^[0-9a-f-]{36}$/;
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

async function signUp(db, b, email, request) {
  const plan = PLANS.includes(b.plan) ? b.plan : null;
  const lang = b.lang === "th" ? "th" : "en";
  const country = (request.cf && request.cf.country) || null;
  const ref = refCode(b.ref);
  const token = crypto.randomUUID();
  const mine = typeof b.token === "string" && TOKEN.test(b.token) ? b.token : null;
  const row = await withTable(db, async () => {
    const added = await db
      .prepare(
        "INSERT INTO early_access (email, plan, lang, country, signed_up_at, ref_code, token) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7) " +
          "ON CONFLICT(email) DO NOTHING RETURNING token"
      )
      .bind(email, plan, lang, country, new Date().toISOString(), ref, token)
      .first();
    if (added || !mine) return added;
    // The visit that signed up, once more (the page was loaded again).
    return db
      .prepare(
        "UPDATE early_access SET plan = COALESCE(?3, plan), ref_code = COALESCE(ref_code, ?4) " +
          "WHERE email = ?1 AND token = ?2 AND answered_at IS NULL RETURNING token"
      )
      .bind(email, mine, plan, ref)
      .first();
  });
  // On the list already: no token, so the page goes straight to "you're on the list".
  return json(row ? { ok: true, token: row.token } : { ok: true });
}

async function saveAnswers(db, b, email) {
  const token = typeof b.token === "string" ? b.token : "";
  if (!TOKEN.test(token)) return json({ error: "bad" }, 400);
  const a = b.answers;
  if (!a || typeof a !== "object" || Array.isArray(a)) return json({ error: "bad" }, 400);

  const v = {};
  for (const [k, max] of Object.entries(TEXTS)) v[k] = text(a[k], max);
  for (const [k, list] of Object.entries(CHOICES)) v[k] = list.includes(a[k]) ? a[k] : null;
  const phone = typeof a.phone === "string" && PHONE.test(a.phone) ? a.phone : null;
  const ref = refCode(a.ref);

  const res = await withTable(db, async () => {
    const row = await db.prepare("SELECT * FROM early_access WHERE email = ?1 AND token = ?2 AND answered_at IS NULL").bind(email, token).first();
    if (!row) return {};
    // The page sends all its answers each time. Loaded again it no longer shows the earlier ones, and says so: they stay.
    const put = (column, given) => (b.again === true ? given ?? row[column] : given);
    const now = { staff: put("staff", v.staff), turnover: put("turnover", v.turnover), books: put("books", v.books) };
    const finished = now.staff && now.books ? new Date().toISOString() : null;
    return db
      .prepare(
        "UPDATE early_access SET name = ?3, company_name = ?4, phone = ?5, line_id = ?6, biz_type = ?7, years = ?8, vat = ?9, books = ?10, app = ?11, " +
          "ref_code = ?12, answered_at = ?13, turnover = ?14, staff = ?15, segment = ?16, bank = ?17 " +
          "WHERE email = ?1 AND token = ?2 AND answered_at IS NULL"
      )
      .bind(
        email, token, put("name", v.name), put("company_name", v.biz), put("phone", phone), put("line_id", v.line), put("biz_type", v.biz_type), put("years", v.years),
        put("vat", v.vat), now.books, put("app", v.app), put("ref_code", ref ?? row.ref_code), finished, now.turnover, now.staff, segment(now), put("bank", v.bank)
      )
      .run();
  });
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
    return b.answers !== undefined ? await saveAnswers(env.DB, b, email) : await signUp(env.DB, b, email, request);
  } catch (e) {
    console.error("early_access write failed", e && e.message);
    return json({ error: "unavailable" }, 503);
  }
}
