// A database with D1's calls over Node's own SQLite, so the tests run the sender's real SQL with nothing installed.
import { DatabaseSync } from "node:sqlite";

export function d1() {
  const db = new DatabaseSync(":memory:");
  const statement = (sql, values = []) => ({
    bind: (...given) => statement(sql, given),
    all: async () => ({ results: db.prepare(sql).all(...values).map((row) => ({ ...row })) }),
    first: async () => { const row = db.prepare(sql).get(...values); return row ? { ...row } : null; },
    run: async () => ({ meta: { changes: db.prepare(sql).run(...values).changes } }),
    now: () => db.prepare(sql).run(...values),
  });
  return {
    prepare: (sql) => statement(sql),
    async batch(list) {
      db.exec("BEGIN");
      try {
        for (const one of list) one.now(); // all at once, as D1 does a batch
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
  };
}

/** Requests to the website's real sign-up function, so the rows are the ones it writes. */
export async function signUp(db, early, email, { lang = "th", plan, ref, answers, at } = {}) {
  const post = async (body) => (await early({ request: new Request("https://thuragirl.com/api/early", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }), env: { DB: db } })).json();
  const { token } = await post({ email, lang, plan, ref });
  if (answers) await post({ email, token, answers });
  if (at) await db.prepare("UPDATE early_access SET signed_up_at = ?2, answered_at = CASE WHEN answered_at IS NULL THEN NULL ELSE ?2 END WHERE email = ?1").bind(email, at).run();
  return token;
}
