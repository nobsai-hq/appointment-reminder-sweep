#!/usr/bin/env python3
"""Build an importable n8n workflow.json for the appointment reminder sweep.

The rules live in logic.js. This script pastes that same file into the Code nodes,
so the workflow, test_logic.js, and the browser demo run the same code.
Only core n8n nodes: Schedule Trigger, Webhook, Code, IF, HTTP Request, Respond to Webhook, No Op, Sticky Note.
"""

import json
import uuid
from pathlib import Path

HERE = Path(__file__).resolve().parent
OUT = HERE / "workflow.json"
LIB = (HERE / "logic.js").read_text().replace("if (typeof module !== 'undefined') module.exports = AR;\n", "")

SETTINGS_JS = r"""// EDIT THESE. Demo mode works with no accounts (fake appointments, fake 555 numbers, no real texts).
const settings = {
  business_name: 'Demo Plumbing',          // used in the text: "Hi Maria, this is Demo Plumbing."
  callback_phone: '(555) 010-0100',        // shown in the text so people know how to change the time
  timezone: 'America/New_York',            // IANA name. Quiet hours and "tomorrow at 9:30 AM" use this, never the server's zone.

  demo_mode: true,                         // true = fake appointments, fake sends. Set false to use your own data and Twilio.

  // Where your appointments come from: any URL that returns JSON (an array, or {appointments|events|items|data: [...]}).
  appointments_url: '',                    // example: a Google Sheet published as JSON, your booking tool's API, a GHL calendar events endpoint
  appointments_headers: {},                // example: { Authorization: 'Bearer xxx' }
  map: { id: 'id', name: 'name', phone: 'phone', start: 'start', status: 'status', created: 'created_at', sms_ok: 'sms_ok' },
                                           // your field names. Dotted paths work: 'contact.phone'

  twilio_account_sid: 'ACxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx', // also put it in the Twilio credential
  from_number: '',                         // your Twilio number in E.164, like +15551234567

  windows: [{ key: '24h', minutes: 1440 }, { key: '2h', minutes: 120 }], // reminders: 24 hours and 2 hours before
  min_lead_minutes: 30,                    // no text when the appointment is closer than this
  quiet_start_hour: 21, quiet_end_hour: 8, // no texts from 9 PM to 8 AM business time. They wait, they are not dropped.
  skip_windows_before_booking: true,       // booked after a window opened? The booking confirmation already covered it.
  opted_out: [],                           // numbers that replied STOP, like '+15551234567'
  max_attempts: 3, retry_after_minutes: 10,
  max_per_run: 50,                         // safety cap per sweep

  alert_webhook_url: '',                   // Slack or Discord incoming webhook, or any URL taking a JSON POST. Empty = skip.
  allow_test_clock: false,                 // true lets /webhook/reminder-run?now=ISO or ?plus_minutes=90 fake the clock. Leave false in production.
};
function ran(name) { try { return $(name).isExecuted; } catch (e) { return false; } }
const asked = ran('Run Now');
const q = asked ? ($('Run Now').first().json.query || {}) : {};
let now_ms = Date.now();
if ((settings.demo_mode || settings.allow_test_clock) && asked) {
  if (q.now && !isNaN(Date.parse(q.now))) now_ms = Date.parse(q.now);
  if (q.plus_minutes && !isNaN(Number(q.plus_minutes))) now_ms += Number(q.plus_minutes) * 60000;
}
// demo mode is meant to run at any hour, so it ignores quiet hours
if (settings.demo_mode) { settings.quiet_start_hour = 0; settings.quiet_end_hour = 0; }
return [{ json: { settings, asked, dry: asked && (q.dry === '1' || q.dry === 'true'), now_ms } }];
"""

DEMO_APPTS_JS = LIB + r"""
// Demo mode: nine fake appointments, relative to now, so there is always something to show.
// The demo clock is anchored on the first run (kept in workflow static data), so a second run sees the SAME appointments
// and the once-only rule is visible. It re-anchors after 20 hours.
const j = $('Settings').first().json;
const sd = $getWorkflowStaticData('global');
if (!sd.demo_epoch || j.now_ms < sd.demo_epoch || j.now_ms - sd.demo_epoch > 20 * 3600000) sd.demo_epoch = Math.floor(j.now_ms / 60000) * 60000;
return AR.demoAppointments(sd.demo_epoch).map(a => ({ json: a }));
"""

PLAN_JS = LIB + r"""
// Decide who gets a text now. Each send is CLAIMED in the ledger before anything is sent.
const j = $('Settings').first().json;
const items = $input.all().map(i => i.json).filter(x => x && Object.keys(x).length);
const failedRead = items.length === 1 && items[0].error && !AR.rows(items[0]).length;
const payload = AR.fromItems(items);
const sd = $getWorkflowStaticData('global');
const r = AR.plan(failedRead ? [] : payload, sd.ledger, j.settings, j.now_ms);
if (!j.dry) sd.ledger = r.ledger;
const problems = r.plan.problems.slice();
if (failedRead) problems.push({ kind: 'source_error', text: 'Could not read the appointment list: ' + String((items[0].error && items[0].error.message) || items[0].error).slice(0, 200) + '. No reminders went out this sweep.' });
return [{ json: { plan: r.plan, problems, dry: j.dry, asked: j.asked, now_ms: j.now_ms, to_send: j.dry ? 0 : r.plan.sends.length } }];
"""

PREPARE_JS = r"""// One item per text, in the same order as the plan. The result of item N is matched back to send N.
const p = $('Plan Reminders').first().json;
const j = $('Settings').first().json;
return p.plan.sends.map(s => ({ json: { To: s.to, From: j.settings.from_number, Body: s.text, key: s.key } }));
"""

DEMO_SEND_JS = r"""// Demo mode: pretend Twilio said 201 with a message id. Nothing is sent anywhere.
return $input.all().map((it, i) => ({ json: { statusCode: 201, body: { sid: 'SMdemo' + String(i + 1).padStart(4, '0'), status: 'queued', to: it.json.To } } }));
"""

RECORD_JS = LIB + r"""
// Write each result into the ledger, build the report.
const j = $('Settings').first().json;
const p = $('Plan Reminders').first().json;
let results = [];
if (p.to_send > 0) {
  const src = $('Demo Send').isExecuted ? 'Demo Send' : 'Twilio: Send Text';
  results = $(src).all().map(i => AR.twilioResult(i.json));
}
const sd = $getWorkflowStaticData('global');
const rec = AR.record(p.plan.sends, results, sd.ledger, j.settings, j.now_ms);
if (!p.dry) sd.ledger = rec.ledger;
const problems = p.problems.concat(rec.problems);
const summary = {};
for (const s of p.plan.skipped) summary[s.reason] = (summary[s.reason] || 0) + 1;
return [{ json: {
  ran_at: new Date(j.now_ms).toISOString(), dry_run: !!p.dry, demo_mode: !!j.settings.demo_mode, quiet_hours_now: p.plan.quiet,
  counts: { read: p.plan.counts.read, sent: rec.sent.length, failed: rec.failed.length, skipped: p.plan.skipped.length, waiting: p.plan.waiting, would_send: p.dry ? p.plan.sends.length : undefined },
  sent: rec.sent, failed: rec.failed, would_send: p.dry ? p.plan.sends : undefined, skipped: p.plan.skipped, skipped_by_reason: summary, problems,
  alert_text: problems.map(x => x.text).join('\n'),
} }];
"""

STICKY = """## Appointment reminder sweep (No BS AI)
Each appointment gets each reminder at most once. Not twice after a re-run. Not stale after a reschedule. Not lost when the write fails.

**Every 15 Minutes / Run Now**: reads your appointments, finds who is inside a window (24h and 2h by default), claims each reminder BEFORE sending, sends, then records the result.
No Wait nodes. Nothing to lose on a restart: the next sweep just looks at the clock.
Run Now?dry=1 shows what would be sent and sends nothing.

Setup: 1) Edit Settings (business, timezone, appointments_url, field map). 2) Add a Twilio credential to Twilio: Send Text. 3) Set demo_mode false. 4) Publish.
Problems (a send that failed for good, an unknown outcome) go to alert_webhook_url and to Your Alert Goes Here. Not over SMS.
Want it set up on your number? DM SETUP to @nobsaiHQ on X
"""


def nid():
    return str(uuid.uuid4())


def node(name, typ, typver, x, y, parameters, **extra):
    n = {"id": nid(), "name": name, "type": typ, "typeVersion": typver, "position": [x, y], "parameters": parameters}
    n.update(extra)
    return n


def cond_if(name, x, y, expr):
    return node(name, "n8n-nodes-base.if", 2, x, y, {
        "conditions": {
            "options": {"caseSensitive": True, "leftValue": "", "typeValidation": "loose"},
            "conditions": [{"id": nid(), "leftValue": expr, "rightValue": True,
                            "operator": {"type": "boolean", "operation": "true", "singleValue": True}}],
            "combinator": "and",
        },
        "options": {},
    })


def code(name, x, y, js):
    return node(name, "n8n-nodes-base.code", 2, x, y, {"jsCode": js})


def main():
    sched = node("Every 15 Minutes", "n8n-nodes-base.scheduleTrigger", 1.2, 0, 200,
                 {"rule": {"interval": [{"field": "minutes", "minutesInterval": 15}]}})
    run_now = node("Run Now", "n8n-nodes-base.webhook", 2, 0, 400,
                   {"httpMethod": "GET", "path": "reminder-run", "responseMode": "responseNode", "options": {}}, webhookId=nid())
    settings = code("Settings", 240, 300, SETTINGS_JS)
    demo_q = cond_if("Demo Mode?", 480, 300, "={{ $json.settings.demo_mode === true }}")
    demo_appts = code("Demo Appointments", 720, 220, DEMO_APPTS_JS)
    get_appts = node("Get Appointments", "n8n-nodes-base.httpRequest", 4.2, 720, 400, {
        "method": "GET",
        "url": "={{ $json.settings.appointments_url }}",
        "sendHeaders": True,
        "specifyHeaders": "json",
        "jsonHeaders": "={{ JSON.stringify($json.settings.appointments_headers || {}) }}",
        "options": {},
    }, onError="continueRegularOutput", alwaysOutputData=True)
    plan = code("Plan Reminders", 960, 300, PLAN_JS)
    anything = cond_if("Anything to Send?", 1200, 300, "={{ $json.to_send > 0 }}")
    prepare = code("Prepare Texts", 1440, 200, PREPARE_JS)
    demo_send_q = cond_if("Demo Mode? (send)", 1680, 200, "={{ $('Settings').first().json.settings.demo_mode === true }}")
    demo_send = code("Demo Send", 1920, 120, DEMO_SEND_JS)
    send = node("Twilio: Send Text", "n8n-nodes-base.httpRequest", 4.2, 1920, 300, {
        "method": "POST",
        "url": "=https://api.twilio.com/2010-04-01/Accounts/{{ $('Settings').first().json.settings.twilio_account_sid }}/Messages.json",
        "authentication": "predefinedCredentialType",
        "nodeCredentialType": "twilioApi",
        "sendBody": True,
        "contentType": "form-urlencoded",
        "specifyBody": "keypair",
        "bodyParameters": {"parameters": [
            {"name": "To", "value": "={{ $json.To }}"},
            {"name": "From", "value": "={{ $json.From }}"},
            {"name": "Body", "value": "={{ $json.Body }}"},
        ]},
        "options": {"response": {"response": {"fullResponse": True, "neverError": True}}},
    }, onError="continueRegularOutput")
    record = code("Record Results", 2160, 300, RECORD_JS)
    asked = cond_if("Run Now Asked?", 2400, 200, "={{ $('Settings').first().json.asked === true }}")
    reply = node("Reply: Sweep Report", "n8n-nodes-base.respondToWebhook", 1.1, 2640, 200, {
        "respondWith": "json", "responseBody": "={{ JSON.stringify($json, null, 2) }}", "options": {"responseCode": 200}})
    needs_alert = cond_if("Problems?", 2400, 420, "={{ !!$json.alert_text }}")
    url_set = cond_if("Alert URL Set?", 2640, 420, "={{ !!$('Settings').first().json.settings.alert_webhook_url }}")
    alert = node("Send Alert (Slack, Discord, any URL)", "n8n-nodes-base.httpRequest", 4.2, 2880, 360, {
        "method": "POST",
        "url": "={{ $('Settings').first().json.settings.alert_webhook_url }}",
        "sendBody": True,
        "specifyBody": "json",
        "jsonBody": "={{ JSON.stringify({ text: $json.alert_text, content: $json.alert_text }) }}",
        "options": {},
    }, onError="continueRegularOutput")
    yours = node("Your Alert Goes Here", "n8n-nodes-base.noOp", 1, 2880, 520, {})
    sticky = node("Read Me", "n8n-nodes-base.stickyNote", 1, -60, -330, {"content": STICKY, "height": 420, "width": 760})

    nodes = [sched, run_now, settings, demo_q, demo_appts, get_appts, plan, anything, prepare, demo_send_q,
             demo_send, send, record, asked, reply, needs_alert, url_set, alert, yours, sticky]
    conns = {}

    def link(a, b, out=0):
        c = conns.setdefault(a["name"], {"main": []})
        while len(c["main"]) <= out:
            c["main"].append([])
        c["main"][out].append({"node": b["name"], "type": "main", "index": 0})

    link(sched, settings); link(run_now, settings)
    link(settings, demo_q)
    link(demo_q, demo_appts, 0); link(demo_q, get_appts, 1)
    link(demo_appts, plan); link(get_appts, plan)
    link(plan, anything)
    link(anything, prepare, 0); link(anything, record, 1)
    link(prepare, demo_send_q)
    link(demo_send_q, demo_send, 0); link(demo_send_q, send, 1)
    link(demo_send, record); link(send, record)
    link(record, asked); link(record, needs_alert)
    link(asked, reply, 0)
    link(needs_alert, url_set, 0)
    link(url_set, alert, 0)
    link(needs_alert, yours, 0)

    wf = {
        "name": "Appointment Reminder Sweep: once per window, survives re-runs and reschedules (No BS AI template)",
        "nodes": nodes, "connections": conns, "active": False,
        "settings": {"executionOrder": "v1"},
        "meta": {"templateCredsSetupCompleted": True, "builtBy": "No BS AI"},
        "tags": [],
    }
    OUT.write_text(json.dumps(wf, indent=2) + "\n")
    print(f"Wrote {OUT} with {len(nodes)} nodes")


if __name__ == "__main__":
    main()
