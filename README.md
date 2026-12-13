# Appointment Reminder Sweep for n8n (one reminder per window, no repeats)

A free n8n workflow that texts each customer a reminder **24 hours** and **2 hours** before their appointment, and makes sure **each reminder goes out once**. Not twice after a re-run. Not again when the "mark as sent" write fails. Not stale after a reschedule. Not lost on a restart, because there are no Wait nodes.

Only core n8n nodes: Schedule Trigger, Webhook, Code, IF, HTTP Request, Respond to Webhook, No Op. Demo mode needs no accounts (fake appointments, fake 555 numbers, nothing is sent).

Live demo (runs in your browser, sends nothing): https://appointment-reminder-sweep.nobsai.com

## The problem

People keep building the same reminder flow and hitting the same four edges.

- "Appointments on the same day are not reminded, because the filter only looks at the next days." (Ronidas, n8n forum, Nov 6, 2026) https://community.n8n.io/t/appointment-reminder-workflow-with-error-handling-google-sheets-gmail/327078
- In the same thread: "If the Sheets update ever fails (Google hiccup, quota), tomorrow's run will send the reminder again." (Leslie_Fleming, Nov 6, 2026) and "key the Erinnerung write on Termin-ID plus Datum so a manual rerun the same morning can't double-send" (kartike, Nov 9, 2026).
- "Use a schedule trigger for reminders, not Wait nodes. A cron that runs every 15 minutes and finds "bookings starting in 24h / 2h that haven't been reminded" holds up much better than a Wait node per booking." (Mark_De_Saram, n8n forum, Nov 4, 2026) https://community.n8n.io/t/exploring-workflow-automation-for-an-on-demand-home-services-platform/326200
- "How can I make a Wait Node to trigger before even happens 24 hours?" (Aldona_Jadze, Feb 21, 2025) https://community.n8n.io/t/wait-until-24-hours-before-appointment-in-wait-node-n8n/80327

## What this workflow does

1. **Every 15 Minutes** (and a **Run Now** GET webhook): read your appointments from any URL that returns JSON.
2. **Find who is inside a window.** Defaults: 24h and 2h before. If more than one window is open (a late booking, or n8n was down), the person gets **one** reminder, for the window closest to the appointment. Never a pile.
3. **Claim before you send.** The reminder is written to the ledger first (`claimed`). If the run dies before the result is saved, the next sweep sees a claim with no result. It does **not** text again. It raises one flag for a person.
4. **Send, then record.** Twilio 201 with a message id means `sent`. Other results retry after 10 minutes, up to 3 tries, then one alert. A permanent rejection (Twilio 21610 opted out, 21211 bad number, and similar) alerts at once and never retries.
5. **The key is appointment id + start time + window.** Move an appointment and it gets fresh reminders. Run the sweep ten times and it still sends once.

Other rules, all in `logic.js`:

- **Same-day bookings** get the 2h reminder. A window that opened *before* the booking was made is skipped (the booking confirmation already covered it). Set `skip_windows_before_booking: false` to change that.
- **Quiet hours** (9 PM to 8 AM, business timezone). A held reminder waits and goes out at 8 AM if there is still time. It is not dropped.
- **No text** when the appointment is under 30 minutes away, or already started.
- **Skipped statuses:** cancelled, canceled, no_show, completed, done, invalid.
- **Bad phone numbers** are reported, not texted. US numbers in any format become E.164.
- **Opt-outs:** an `sms_ok` field on the appointment, plus an `opted_out` list in Settings.
- **Cap:** 50 texts per sweep. The rest wait for the next sweep.
- **Times** can be ISO with an offset or Z, epoch, or bare local time like `2026-12-15 14:30` (read as business time, DST aware).
- **`Run Now?dry=1`** shows what would be sent and sends nothing.

## Setup (10 minutes)

1. In n8n: **Workflows > Import from file** > `workflow.json`.
2. Open the `Settings` Code node. Set `business_name`, `callback_phone`, `timezone`.
3. Try it first: leave `demo_mode: true`, open the `Run Now` webhook (Test URL, then Production URL once published): `.../webhook/reminder-run?dry=1`.
4. Point it at your data:
   - `demo_mode: false`
   - `appointments_url`: any URL that returns a JSON array, or an object with `appointments`, `events`, `items`, `data`, `results`, or `rows`. Put auth in `appointments_headers`.
   - `map`: your field names. Needed: id, start. Wanted: name, phone, status, created. Dotted paths work (`contact.phone`).
5. Texting: add a **Twilio** credential to the `Twilio: Send Text` node. Set `twilio_account_sid` and `from_number`.
6. Optional: `alert_webhook_url` (Slack or Discord incoming webhook, or any URL). Do not alert over the same SMS number.
7. **Publish** the workflow. The ledger lives in workflow static data, which n8n only keeps for published workflows.

Sample appointment (what `appointments_url` should return):

```json
[{ "id": "1042", "name": "Maria Lopez", "phone": "(404) 555-0100", "start": "2026-12-15T14:30:00-05:00",
   "status": "confirmed", "created_at": "2026-12-10T09:12:00-05:00" }]
```

## What is not covered

- **Two sweeps at the exact same moment can double text.** In the test, two overlapping Run Now calls sent 4 texts for 2 appointments. The timer does not overlap itself unless a sweep takes longer than 15 minutes. On a live setup, do not click Run Now twice at once.
- **A hard kill of n8n between sending and recording can lose the claim.** n8n saves static data when a run ends. If you need that guarantee, move the ledger to a database or a Data Table.
- Replies (C to confirm, R to reschedule) are not handled here. The text says to call. The owner-alert-cutoff add-on handles replies for missed-call follow-ups, not for these reminders.
- Email and WhatsApp are not included. Swap the send node if you need them.
- Live Twilio and a real calendar or booking tool have not been tested. See TESTING.md.

## Files

| File | What |
|---|---|
| `workflow.json` | The n8n workflow (20 nodes), import this |
| `logic.js` | The rules. The Code nodes, the tests, and the demo page all run this same file |
| `build_workflow.py` | Rebuilds `workflow.json` from `logic.js` |
| `test_logic.js`, `test/` | Logic tests, end to end test with a fake appointment API and fake Twilio, page test |
| `src/`, `wrangler.jsonc` | The demo page (Cloudflare Worker). It collects nothing |
| `TESTING.md` | What was tested, how to run it, what was not tested |

Not legal advice: appointment reminders to existing customers are usually transactional, but US texting rules (A2P registration, STOP handling) still apply. Check yours.

MIT license.

---

Want it set up on your number? DM SETUP to @nobsaiHQ on X
