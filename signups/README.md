# Sign-ups: from thuragirl.com to the app

A small Cloudflare Worker, `thuragirl-signups`. Every hour it asks the app how many pilot places are open and, only when some are, sends that many people from the website's early-access list, signed. Nobody runs it by hand. The app never fetches the list and never holds the address of a person who is only waiting.

The app's half, with the exact message, is in the backend's `docs/EARLY-ACCESS.md`, "Delivered by the website".

## What it does in one run

1. A delivery that got no answer is sent again under the same ID. The app does a delivery once.
2. Somebody who answered the questionnaire after they were sent is sent once more, so their answers arrive. They keep their place.
3. It asks how many places are open. That question is about nobody. It says along with it whether the run before came to its end.
4. When some are, it asks who is next. The app hears when each person who waits signed up, what they sell, which app they use, how many staff they have and who does their accounts, each under a random ID made for this one question: no address and no name. The app answers with the IDs it wants and keeps nothing. A question holds 1,000 people. When more wait, it asks about each 1,000 and then once more about those the app wanted, so everybody is considered and the first of all are sent.
5. It sends those people, twenty at the most, and writes down what became of each: `taken`, `known`, `left_out`, or back in line.

**Who is next** is for the app to say. The order is written there and nowhere else.

**Never named in the question, and never sent:** a company too big for the plans on sale (`segment`), test addresses, and somebody who left only an email less than an hour ago, because they may be answering the questions right now.

**What goes along:** email, sign-up time, language, plan, friend code, the answers the app fills in for them, and how many staff they have (`FIELDS` in `src/send.js`). Never a name, a phone number or a LINE ID.

## What it keeps

In the website's own database (D1 `thuragirl-waitlist`), in two tables it makes itself:

- `app_sent`: who was sent, under which random ID, and what the app answered.
- `app_sender`: its key pair, and how the last run went. The Worker makes the pair the first time it is opened, so that nobody has to use a terminal. The private half is therefore in this database and not in Cloudflare's secrets.

**Removing a person** (somebody asks to be taken off the list): `app_sent` holds their address too, beside the sign-up. Delete both rows, or their address stays:

```sql
DELETE FROM app_sent WHERE email = '...';
DELETE FROM early_access WHERE email = '...';
```

If their row in `app_sent` said `taken`, the app has an invitation for them as well: tell the app's side.

To change the key, delete the row in `app_sender`, open the Worker's page, and give the app the new public half.

## Its page

Shows the public key, which is not a secret, and when it last ran. It cannot start a run and shows nothing about people.

## While the app is behind a sign-in wall

Before the launch, Cloudflare Access may stand before all of `app.thuragirl.com`. A service token then lets this Worker through, as two secrets of the Worker: `ACCESS_CLIENT_ID` and `ACCESS_CLIENT_SECRET` (Settings, Variables and Secrets, type Secret). Both set, they go along with every call; without both, neither does. Remove them when the wall comes down. The app checks the signature all the same.

## If something goes wrong

The app emails our side when it has heard nothing usable for three hours, when it refuses a delivery, or when the runs have not come to their end for three hours, once a day at the most. The last one is how our side hears that Cloudflare stopped a run halfway: it leaves "started" on the Worker's page.

A run that could not tell the app fails, so it is red under the Worker's Cron Events in Cloudflare, and the next hour tries again. "the app is not listening yet" is not a failure: the app has not been given the public key.

**If the list grows long.** One run can ask about 20,000 people. Past that it fails and sends nobody, rather than leave somebody out. Cloudflare's free plan also stops a run that computes for more than 10 milliseconds, which one full question may already come near; the paid Workers plan lifts both. A run that is stopped sends nobody and shows red.

## Tests

`npm test` in this folder (Node 24 or later, nothing to install). The tests use the website's real sign-up function and real SQL.
