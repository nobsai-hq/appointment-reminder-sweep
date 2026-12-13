# How to test this template

No accounts or keys are needed. Phone numbers are fake 555 numbers. The appointment list and Twilio are a local fake.

## 1. Logic tests (no n8n needed)

```
node test_logic.js
```

60 checks. Time parsing (offsets, bare local time, DST), phone formats, payload shapes (including a list with exactly one appointment), the 24h and 2h windows, one reminder when both windows are open, once-only across sweeps, reschedule gives fresh reminders, late bookings, skips (status, bad phone, opt-out, bad rows, duplicate rows), quiet hours in the business timezone, claim before send, a claim with no result is never re-sent, retries and give-up, permanent Twilio rejections, a batch where the middle send fails, the 50 text cap, ledger pruning, the demo set, and a property test: 300 random trials of 200 sweeps each (60,000 sweeps) with random failures and random "crashes after sending". The property test checks that no (appointment, start time, window) is ever texted twice and no appointment gets two texts in one sweep.

## 2. End to end on a local n8n

```
node test/fake-api.js &                          # fake appointment API + fake Twilio + alert inbox on :7799
python3 test/make_test_copy.py                   # writes test/workflow-test.json and test/cred-test.json
n8n import:credentials --input=test/cred-test.json
n8n import:workflow --input=test/workflow-test.json
n8n publish:workflow --id=arSweepTest0001
n8n start
N8N=http://localhost:5678 node test/n8n_e2e.js
```

Use a fresh n8n data folder for each full run. The ledger is kept in workflow static data, so a second run on the same folder correctly sends nothing for appointments it already handled.

The test copy points the two HTTP nodes at the fake API, uses a fake Twilio credential (the fake checks the Basic auth header and the appointment bearer token), turns `demo_mode` off, turns the test clock on (`?now=ISO` fakes the time), posts alerts to the fake inbox, and drops the 15 minute timer so it cannot fire mid-test.

| Request | Expected |
|---|---|
| `?dry=1` with 5 appointments | 2 would send, 0 texts sent, list read once with the right token |
| Real run | 2 sent, cancelled and bad phone skipped, 1 waiting. Body has first name, "tomorrow at 9:30 AM" or "today at 11:40 AM", the business name, a STOP line. Twilio got a form encoded POST with the right From |
| Same clock again, 15 minutes later, three Run Now calls at once (after the sends) | no new texts |
| 8:05 AM next day | the separate 2h reminder goes out |
| Appointment moved to another day | no stale reminder, then a fresh 24h reminder in the new window |
| One send fails with HTTP 500, one with Twilio 21610, one succeeds | results line up (the right appointment is marked sent), 21610 alerts at once and is never retried, 500 waits 10 minutes and retries after the fake recovers |
| A number that keeps failing | 3 tries, one "gave up" alert, then nothing |
| 10 PM | held for quiet hours, nothing claimed. 8:05 AM: sent |
| Appointment API returns 503 | answers 200, one alert, no texts |
| `{events: [...]}`, empty list, junk rows | work, work, 3 skipped as bad data, no crash |
| 60 appointments due | 50 sent, the other 10 on the next sweep, none twice |
| Restart n8n, run again | nothing re-sent (the ledger survived the restart) |

To run against the untouched `workflow.json` (demo mode, no fake server): import and publish it, then `DEMO=1 node test/n8n_e2e.js`.

By hand:

```
curl "http://localhost:5678/webhook/reminder-run?dry=1"
curl "http://localhost:5678/webhook/reminder-run"
curl "http://localhost:5678/webhook/reminder-run?plus_minutes=130"   # demo mode only: move the clock forward
```

## 3. Demo page

```
npm i --no-save puppeteer-core
node test/page_test.js                                                  # local copy of the page
node test/page_test.js https://appointment-reminder-sweep.nobsai.com    # live page
```

Clicks the sweep, the clock buttons, Move, Cancel, "Crash after send", and "Twilio failing", and checks: 3 texts on the first sweep, no repeats on re-runs, the late booking gets its 2h text four hours later, a moved appointment is reminded in its new window, a crash does not cause a second text and is flagged, retries after Twilio recovers, no network requests after load, no script errors, no forms, no em dash, CTA and repo link present.

## Results

See the "Tested" section in the "#7" entry of the No BS AI lead magnet log, or run the commands above. Latest run: Sunday Dec 13, 2026, about 10:30 to 11:30 AM America/New_York (EST), local self-hosted n8n 2.48.6 on Linux (SQLite, task runners on).

- `node test_logic.js`: 60 passed, 0 failed.
- `node test/n8n_e2e.js` against the test copy on a fresh data folder: 29 passed, 0 failed.
- Restart check: n8n stopped and started on the same data folder, same appointments, run again: 0 new texts (the ledger survived).
- `DEMO=1 node test/n8n_e2e.js` against the untouched `workflow.json`: 5 passed, 0 failed.
- Fresh import: `workflow.json` downloaded back from GitHub (byte-identical to this repo), imported into a new n8n 2.48.6 data folder and published untouched: `DEMO=1 node test/n8n_e2e.js` passed 5 of 5. The 15 minute Schedule Trigger then fired on its own (11:01 AM ET) and that run succeeded.
- `node test/page_test.js`: 30 passed, 0 failed, on the local copy and on both live URLs.

## Known gap, found by the test

Two Run Now calls fired at the same moment each saw an empty ledger and both sent. The e2e test records this (it prints how many texts went out for 2 appointments). It got 4. The 15 minute timer does not overlap itself unless a sweep takes longer than 15 minutes. A database lock or unique key would fix it, and is part of a paid install. Not fixed in this free template.

## Not tested

- A live Twilio account (only a fake built from Twilio's documented 201 and error body shapes), real carrier delivery, real phones.
- A real appointment source (Google Calendar, Google Sheets, GoHighLevel, a booking tool). The workflow reads any JSON URL. Your field names go in `map`.
- n8n Cloud, n8n versions other than 2.48.6, queue mode with several workers.
- A hard kill of n8n between sending and recording (n8n keeps its static data only when a run ends).
- The 15 minute Schedule Trigger over a long period. It was seen firing once (see Results).
- More than 50 reminders in one sweep beyond the cap check, or appointments across a DST change in a live run (DST is covered in the logic tests only).
