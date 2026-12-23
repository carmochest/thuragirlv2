# Sign-ups: from thuragirl.com to the app

A small Cloudflare Worker, `thuragirl-signups`. Every hour it asks the app how many pilot places are open and, only when some are, sends that many people from the website's early-access list, signed. Nobody runs it by hand. The app never fetches the list and never holds the address of a person who is only waiting.

The app's half, with the exact message, is in the backend's `docs/EARLY-ACCESS.md`, "Delivered by the website".

## What it does in one run

1. A delivery that got no answer is sent again under the same ID. The app does a delivery once.
2. Somebody who answered the questionnaire after they were sent is sent once more, so their answers arrive. They keep their place.
3. It asks how many places are open. That question is about nobody.
4. It sends that many people, twenty at the most, and writes down what became of each: `taken`, `known`, `left_out`, or back in line.

**Who is next** is the app's own order, repeated here because the app only sorts what it is sent. While the first places are kept for services: people who sell services or skipped that question, FlowAccount and PEAK users after the others, then services before skipped, then whoever signed up first. After that: whoever signed up first.

**Never sent:** a company too big for the plans on sale (`segment`), test addresses, and somebody who left only an email less than an hour ago, because they may be answering the questions right now.

**What goes along:** email, sign-up time, language, plan, friend code, and the answers the app fills in for them (`FIELDS` in `src/send.js`). Never a name, a phone number or a LINE ID.

## What it keeps

In the website's own database (D1 `thuragirl-waitlist`), in two tables it makes itself:

- `app_sent`: who was sent, under which random ID, and what the app answered.
- `app_sender`: its key pair, and how the last run went. The Worker makes the pair the first time it is opened, so that nobody has to use a terminal. The private half is therefore in this database and not in Cloudflare's secrets.

To change the key, delete the row in `app_sender`, open the Worker's page, and give the app the new public half.

## Its page

Shows the public key, which is not a secret, and when it last ran. It cannot start a run and shows nothing about people.

## If something goes wrong

A run that could not tell the app fails, so it is red under the Worker's Cron Events in Cloudflare, and the next hour tries again. "the app is not listening yet" is not a failure: the app has not been given the public key.

## Tests

`npm test` in this folder (Node 24 or later, nothing to install). The tests use the website's real sign-up function and real SQL.
