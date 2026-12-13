// End to end test against a running local n8n.
// Default: the test copy (python3 test/make_test_copy.py) with test/fake-api.js running on :7799.
// DEMO=1: the untouched workflow.json in demo mode (no fake server needed).
// Run: N8N=http://localhost:5697 node test/n8n_e2e.js
const N8N = process.env.N8N || 'http://localhost:5678';
const FAKE = process.env.FAKE || 'http://localhost:7799';
const DEMO = process.env.DEMO === '1';
let pass = 0, fail = 0;
function ok(cond, name, extra) { if (cond) { pass++; console.log('ok   ' + name); } else { fail++; console.log('FAIL ' + name + (extra !== undefined ? ' ' + JSON.stringify(extra).slice(0, 700) : '')); } }
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function run(qs) { const r = await fetch(N8N + '/webhook/reminder-run' + (qs ? '?' + qs : '')); const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch (e) {} return { code: r.status, json: j, text: t }; }
async function fake(path, body) { const r = await fetch(FAKE + path, body ? { method: 'POST', body: JSON.stringify(body) } : {}); return r.json(); }
const MIN = 60000, H = 60 * MIN;
const T0 = Date.UTC(2026, 11, 14, 15, 0, 0); // Mon Dec 14, 2026, 10:00 AM New York
const iso = ms => new Date(ms).toISOString();
const at = ms => 'now=' + iso(ms);
const appt = (id, startMs, extra) => Object.assign({ id, name: 'Maria Lopez', phone: '(555) 010-0111', start: iso(startMs), status: 'confirmed', created_at: iso(T0 - 5 * 24 * H) }, extra || {});
const pad = n => String(n).padStart(4, '0');

(async () => {
  if (DEMO) {
    console.log('== untouched workflow.json, demo mode');
    const r = await run('dry=1');
    ok(r.code === 200 && r.json && r.json.demo_mode === true && r.json.dry_run === true, 'dry run answers 200 in demo mode', r.text.slice(0, 300));
    const c = r.json.counts;
    ok(c.read === 9 && c.would_send === 3 && c.waiting === 2 && c.skipped === 4, 'demo: 9 read, 3 would send, 2 waiting, 4 skipped', c);
    const s = await run('');
    ok(s.json.counts.sent === 3 && s.json.sent.every(x => /^SMdemo/.test(x.sid)), 'demo: 3 fake sends with fake ids', s.json.counts);
    await sleep(2500);
    const s2 = await run('');
    ok(s2.json.counts.sent === 0 && s2.json.skipped_by_reason.already_reminded === 3, 'demo: second run sends nothing, 3 already reminded', s2.json.counts);
    const s3 = await run('plus_minutes=130');
    ok(s3.json.counts.sent === 0 || s3.json.sent.every(x => x.window === '2h'), 'demo: 130 minutes later only 2h reminders can go out', s3.json.counts);
    console.log('\n' + pass + ' passed, ' + fail + ' failed');
    process.exit(fail ? 1 : 0);
  }

  await fake('/_reset');
  console.log('== dry run changes nothing');
  await fake('/_set', { appointments: [appt('a1', T0 + 23 * H + 30 * MIN), appt('a2', T0 + 100 * MIN, { name: 'Sam Carter', phone: '+15550100122' }), appt('a3', T0 + 3 * 24 * H), appt('a4', T0 + 3 * H, { status: 'cancelled' }), appt('a5', T0 + 4 * H, { phone: '555-01' })] });
  let r = await run('dry=1&' + at(T0));
  ok(r.code === 200 && r.json.dry_run === true && r.json.counts.would_send === 2, 'dry run: 2 would send', r.json && r.json.counts);
  let s = await fake('/_state');
  ok(s.texts.length === 0 && s.apptHits === 1 && s.badAuth === 0, 'dry run sent no texts, read the list once with the right token', { texts: s.texts.length, hits: s.apptHits, bad: s.badAuth });

  console.log('== real run');
  r = await run(at(T0));
  ok(r.code === 200 && r.json.counts.sent === 2 && r.json.counts.skipped === 2 && r.json.counts.waiting === 1, 'run: 2 sent, 2 skipped, 1 waiting', r.json && r.json.counts);
  ok(r.json.skipped.map(x => x.reason).sort().join() === 'bad_phone,status_cancelled', 'skip reasons: bad_phone, status_cancelled', r.json.skipped);
  s = await fake('/_state');
  ok(s.texts.length === 2 && s.badAuth === 0, 'fake Twilio got 2 texts with correct Basic auth', s.texts.length);
  const t1 = s.texts.find(t => t.to === '+15550100111'), t2 = s.texts.find(t => t.to === '+15550100122');
  ok(t1 && /tomorrow at 9:30 AM/.test(t1.body) && /^Hi Maria, this is Demo Plumbing/.test(t1.body) && t1.from === '+15550100100' && /x-www-form-urlencoded/.test(t1.ct), 'text 1: right number, from, tomorrow at 9:30 AM, form encoded', t1);
  ok(t2 && /^Hi Sam,/.test(t2.body) && /today at 11:40 AM/.test(t2.body), 'text 2: Sam, today at 11:40 AM (one text, not two, though both windows are open)', t2);

  console.log('== once only');
  r = await run(at(T0));
  ok(r.json.counts.sent === 0 && r.json.skipped_by_reason.already_reminded === 2, 'same clock again: nothing sent, 2 already reminded', r.json.counts);
  r = await run(at(T0 + 15 * MIN));
  s = await fake('/_state');
  ok(r.json.counts.sent === 0 && s.texts.length === 2, '15 minutes later: still 2 texts total', s.texts.length);
  const rs = await Promise.all([run(at(T0 + 16 * MIN)), run(at(T0 + 16 * MIN)), run(at(T0 + 16 * MIN))]);
  s = await fake('/_state');
  ok(rs.every(x => x.code === 200) && s.texts.length === 2, 'three Run Now calls at once, after the sends: still 2 texts', s.texts.length);

  console.log('== second reminder, reschedule');
  r = await run(at(T0 + 22 * H + 5 * MIN)); // 8:05 AM next day, a1 is at 9:30
  s = await fake('/_state');
  ok(r.json.counts.sent === 1 && r.json.sent[0].window === '2h' && r.json.sent[0].id === 'a1', 'a1 gets its separate 2h reminder at 8:05 AM', r.json.counts);
  await fake('/_set', { appointments: [appt('a1', T0 + 4 * 24 * H + 3 * H), appt('a2', T0 + 100 * MIN, { name: 'Sam Carter', phone: '+15550100122' })] });
  r = await run(at(T0 + 3 * 24 * H + 3 * H + 5 * MIN));
  ok(r.json.counts.sent === 1 && r.json.sent[0].id === 'a1' && r.json.sent[0].window === '24h', 'a1 moved to a new day: it gets a fresh 24h reminder', r.json.counts);

  console.log('== failures and alerts');
  await fake('/_reset');
  const T1 = T0 + 10 * 24 * H;
  await fake('/_set', { appointments: [appt('f1', T1 + 3 * H, { phone: '+15550100500' }), appt('f2', T1 + 3 * H, { phone: '+15550100913' }), appt('f3', T1 + 3 * H, { phone: '+15550100333' })] });
  r = await run(at(T1));
  ok(r.json.counts.sent === 1 && r.json.counts.failed === 2 && r.json.sent[0].id === 'f3', 'one good, two failed, results lined up by index (f3 sent)', r.json.counts);
  ok(r.json.problems.length === 1 && r.json.problems[0].kind === 'rejected' && /21610/.test(r.json.problems[0].text), 'opted-out number (21610) alerts at once', r.json.problems);
  await sleep(1500);
  s = await fake('/_state');
  ok(s.alerts.length === 1 && /Call or text them yourself/.test(s.alerts[0].text) && s.alerts[0].text === s.alerts[0].content, 'alert reached the alert URL (text and content keys)', s.alerts);
  r = await run(at(T1 + 5 * MIN));
  ok(r.json.counts.sent === 0 && r.json.skipped_by_reason.retry_later === 1 && r.json.skipped_by_reason.blocked_opted_out === 1, '5 min later: f1 waits to retry, f2 blocked for good', r.json.skipped_by_reason);
  await fake('/_set', { fail500: false });
  r = await run(at(T1 + 11 * MIN));
  ok(r.json.counts.sent === 1 && r.json.sent[0].id === 'f1', 'after the retry delay and a recovered API, f1 sends', r.json.counts);
  r = await run(at(T1 + 30 * MIN));
  s = await fake('/_state');
  ok(r.json.counts.sent === 0 && s.texts.filter(t => t.result === 201).length === 2, 'then no more texts (2 delivered total)', s.texts.map(t => t.result));
  // gives up after 3 failures
  await fake('/_reset');
  await fake('/_set', { appointments: [appt('g1', T1 + 3 * H, { phone: '+15550100500' })] });
  for (const m of [0, 11, 22]) r = await run(at(T1 + m * MIN));
  ok(r.json.problems.length === 1 && r.json.problems[0].kind === 'gave_up', 'three failures: one gave_up alert', r.json.problems);
  r = await run(at(T1 + 40 * MIN));
  s = await fake('/_state');
  ok(r.json.counts.sent === 0 && r.json.skipped_by_reason.gave_up === 1 && s.texts.length === 3, 'then it stops (3 attempts total)', s.texts.length);

  console.log('== quiet hours and clock');
  await fake('/_reset');
  const NIGHT = Date.UTC(2026, 11, 15, 3, 0, 0); // 10 PM ET
  await fake('/_set', { appointments: [appt('q1', NIGHT + 11 * H)] });
  r = await run(at(NIGHT));
  ok(r.json.counts.sent === 0 && r.json.quiet_hours_now === true && r.json.skipped_by_reason.quiet_hours === 1, '10 PM: held for quiet hours', r.json.counts);
  r = await run(at(NIGHT + 10 * H + 5 * MIN));
  ok(r.json.counts.sent === 1, '8:05 AM: the held reminder goes out', r.json.counts);
  r = await run('plus_minutes=0');
  ok(r.code === 200 && r.json.dry_run === false, 'no clock override: uses the real clock');

  console.log('== bad inputs');
  await fake('/_reset');
  await fake('/_set', { apptStatus: 503 });
  r = await run(at(T0));
  await sleep(1500);
  s = await fake('/_state');
  ok(r.code === 200 && r.json.problems.length === 1 && r.json.problems[0].kind === 'source_error' && s.alerts.length === 1, 'appointment API down (503): 200, one alert, no texts', r.json && r.json.problems);
  await fake('/_set', { apptStatus: 200, mode: 'wrapped', appointments: [appt('w1', T0 + 3 * H)] });
  r = await run(at(T0));
  ok(r.json.counts.sent === 1, 'wrapped {events:[...]} payload works');
  await fake('/_set', { mode: 'array', appointments: [] });
  r = await run(at(T0));
  ok(r.code === 200 && r.json.counts.read === 0, 'empty list: 200, nothing to do');
  await fake('/_set', { appointments: [{ id: 'x' }, { name: 'no id', start: iso(T0 + 3 * H) }, appt('k1', T0 + 3 * H, { phone: '+15550100777', start: 'soon' })] });
  r = await run(at(T0));
  ok(r.code === 200 && r.json.counts.sent === 0 && r.json.skipped_by_reason.bad_data === 3, 'junk rows: 3 bad_data, no crash', r.json.skipped_by_reason);

  console.log('== safety cap');
  await fake('/_reset');
  await fake('/_set', { appointments: Array.from({ length: 60 }, (_, i) => appt('c' + i, T0 + 3 * H, { phone: '+155501' + pad(2000 + i).slice(-5).padStart(5, '0') })) });
  r = await run(at(T0));
  ok(r.json.counts.sent === 50 && r.json.skipped_by_reason.run_cap === 10, '60 due, 50 sent, 10 wait for the next sweep', r.json.counts);
  r = await run(at(T0 + 15 * MIN));
  s = await fake('/_state');
  ok(r.json.counts.sent === 10 && s.texts.length === 60, 'next sweep sends the other 10 (60 total, none twice)', s.texts.length);

  console.log('== overlapping runs');
  await fake('/_reset');
  await fake('/_set', { delayMs: 400, appointments: [appt('r1', T0 + 3 * H), appt('r2', T0 + 3 * H, { phone: '+15550100222' })] });
  const par = await Promise.all([run(at(T0)), run(at(T0))]);
  s = await fake('/_state');
  console.log('INFO two overlapping Run Now calls sent ' + s.texts.length + ' texts for 2 appointments (4 would mean the overlap race is real)');
  global.OVERLAP = s.texts.length;

  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})();
