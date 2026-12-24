// The Worker "thuragirl-signups". Its timer (wrangler.toml) runs the sender; its page shows the public key, which
// the app is given once. Nobody can start a run or read anything about a person from outside.

import { run, senderKey } from "./send.js";

const page = ({ public_key: key, ran_at: ranAt, went }) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="robots" content="noindex"><title>ThuraGirl sign-ups</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:40rem;margin:3rem auto;padding:0 1rem}code{display:block;overflow-wrap:anywhere;background:#f3f1ec;padding:1rem;border-radius:12px}</style></head>
<body><h1>It works</h1>
<p>This sends the people who signed up on thuragirl.com to the app, when places are open. There is nothing to do here.</p>
<p>Its public key, which is not a secret:</p><code>${key}</code>
<p>Last run: ${ranAt ? `${ranAt} (${went})` : "not yet, the first one comes within the hour"}.</p></body></html>`;

export default {
  async scheduled(_event, env) {
    console.log(`sign-ups: ${await run({ db: env.DB, appUrl: env.APP_URL, access: { id: env.ACCESS_CLIENT_ID, secret: env.ACCESS_CLIENT_SECRET } })}`);
  },

  async fetch(request, env) {
    if (request.method !== "GET" || new URL(request.url).pathname !== "/") return new Response("Not found", { status: 404 });
    return new Response(page(await senderKey(env.DB, new Date())), {
      headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'" },
    });
  },
};
