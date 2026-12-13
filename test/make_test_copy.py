#!/usr/bin/env python3
"""Write test/workflow-test.json and test/cred-test.json for a local end-to-end run.

Same workflow, pointed at test/fake-api.js on localhost:7799 (fake appointments API, fake Twilio, alert inbox)
with a fake Twilio credential, demo_mode off, the test clock on, and no schedule trigger
(so a timer cannot fire in the middle of the test). Fixed ids so the CLI can publish it.
"""
import json
from pathlib import Path

HERE = Path(__file__).resolve().parent
wf = json.loads((HERE.parent / "workflow.json").read_text())
CRED = {"id": "arTestCred000001", "name": "Twilio (fake, test only)"}
wf["nodes"] = [n for n in wf["nodes"] if n["type"] != "n8n-nodes-base.scheduleTrigger"]
wf["connections"].pop("Every 15 Minutes", None)
for n in wf["nodes"]:
    if n["type"] == "n8n-nodes-base.httpRequest":
        p = n["parameters"]
        p["url"] = p["url"].replace("https://api.twilio.com", "http://localhost:7799")
        if p.get("nodeCredentialType") == "twilioApi":
            n["credentials"] = {"twilioApi": CRED}
    if n["name"] == "Settings":
        js = n["parameters"]["jsCode"]
        for a, b in [("demo_mode: true,", "demo_mode: false,"),
                     ("appointments_url: '',", "appointments_url: 'http://localhost:7799/appointments',"),
                     ("appointments_headers: {},", "appointments_headers: { Authorization: 'Bearer test-appts' },"),
                     ("twilio_account_sid: 'ACxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx',", "twilio_account_sid: 'ACtest0000000000000000000000000000',"),
                     ("from_number: '',", "from_number: '+15550100100',"),
                     ("alert_webhook_url: '',", "alert_webhook_url: 'http://localhost:7799/alert',"),
                     ("allow_test_clock: false,", "allow_test_clock: true,")]:
            assert a in js, a
            js = js.replace(a, b)
        n["parameters"]["jsCode"] = js
wf["id"] = "arSweepTest0001"
wf["name"] = "Appointment Reminder Sweep (local test copy)"
(HERE / "workflow-test.json").write_text(json.dumps([wf], indent=2))
cred = [{"id": CRED["id"], "name": CRED["name"], "type": "twilioApi",
         "data": {"authType": "authToken", "accountSid": "ACtest0000000000000000000000000000", "authToken": "test-token"}}]
(HERE / "cred-test.json").write_text(json.dumps(cred, indent=2))
print("wrote test/workflow-test.json and test/cred-test.json (fake API on :7799)")
