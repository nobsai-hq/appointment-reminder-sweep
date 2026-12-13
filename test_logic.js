// Logic tests for the appointment reminder sweep. No n8n, no accounts. Run: node test_logic.js
const AR = require('./logic.js');
let pass = 0, fail = 0;
function ok(c, name, extra) { if (c) { pass++; console.log('ok   ' + name); } else { fail++; console.log('FAIL ' + name + (extra !== undefined ? ' ' + JSON.stringify(extra).slice(0, 500) : '')); } }
const MIN = 60000, H = 60 * MIN;
const TZ = 'America/New_York';
const S = { business_name: 'Demo Plumbing', timezone: TZ, quiet_start_hour: 21, quiet_end_hour: 8 };
// Mon Dec 14, 2026, 10:00 AM New York = 15:00 UTC
const NOW = Date.UTC(2026, 11, 14, 15, 0, 0);
const iso = ms => new Date(ms).toISOString();
const appt = (id, startMs, extra) => Object.assign({ id, name: 'Maria Lopez', phone: '(555) 010-0111', start: iso(startMs), status: 'confirmed', created_at: iso(NOW - 5 * 24 * H) }, extra || {});
const sends = r => r.plan.sends;
const reasons = r => r.plan.skipped.map(s => s.id + ':' + s.reason);

// time parsing
ok(AR.parseTime('2026-12-15 14:30', TZ) === Date.UTC(2026, 11, 15, 19, 30), 'bare local time is business time (EST, UTC-5)');
ok(AR.parseTime('2026-07-15 14:30', TZ) === Date.UTC(2026, 6, 15, 18, 30), 'bare local time in summer is UTC-4');
ok(AR.parseTime('2026-12-15T14:30:00-08:00', TZ) === Date.UTC(2026, 11, 15, 22, 30), 'ISO with offset keeps its own offset');
ok(AR.parseTime('2026-12-15T14:30:00Z', TZ) === Date.UTC(2026, 11, 15, 14, 30), 'ISO with Z');
ok(AR.parseTime(1797261202000, TZ) === 1797261202000 && AR.parseTime(1797261202, TZ) === 1797261202000, 'epoch ms and epoch seconds');
ok(AR.parseTime('next Tuesday', TZ) === null && AR.parseTime('', TZ) === null && AR.parseTime('2026-13-45 99:99', TZ) === null, 'junk time is null, not a crash');
ok(AR.parseTime('2026-03-08 03:30', TZ) === Date.UTC(2026, 2, 8, 7, 30), 'after spring forward, 3:30 AM is EDT');
// phones
ok(AR.normPhone('(404) 555-0100') === '+14045550100' && AR.normPhone('1-404-555-0100') === '+14045550100' && AR.normPhone('+44 20 7946 0958') === '+442079460958', 'phone formats to E.164');
ok(AR.normPhone('555-01') === null && AR.normPhone('') === null && AR.normPhone(null) === null && AR.normPhone('abc') === null, 'bad phones are null');
// payload shapes
ok(AR.rows({ events: [1, 2] }).length === 2 && AR.rows([1]).length === 1 && AR.rows(null).length === 0 && AR.rows('x').length === 0, 'rows: array, wrapped, or nothing');

const one = appt('solo', NOW + 3 * H);
ok(AR.plan(AR.fromItems([one]), {}, S, NOW).plan.sends.length === 1, 'a list of exactly one appointment (one n8n item) is still a list');
ok(AR.fromItems([{ events: [one] }]).events.length === 1 && AR.fromItems([{ events: [] }]).events.length === 0 && AR.fromItems([{}, null]).length === 0, 'fromItems: wrapped stays wrapped, empty stays empty');

// 1. Windows
let r = AR.plan([appt('a', NOW + 23 * H + 30 * MIN)], {}, S, NOW);
ok(sends(r).length === 1 && sends(r)[0].window === '24h', '23.5 hours out: the 24h reminder is due');
ok(/tomorrow at 9:30 AM/.test(sends(r)[0].text) && /Reply STOP/.test(sends(r)[0].text) && /^Hi Maria,/.test(sends(r)[0].text), 'message says tomorrow at 9:30 AM, first name, STOP line', sends(r)[0].text);
r = AR.plan([appt('a', NOW + 25 * H)], {}, S, NOW);
ok(sends(r).length === 0 && r.plan.waiting === 1, '25 hours out: too early, waiting');
r = AR.plan([appt('a', NOW + 100 * MIN)], {}, S, NOW);
ok(sends(r).length === 1 && sends(r)[0].window === '2h', '100 minutes out, both windows open: ONE reminder, the 2h one');
ok(/today at 11:40 AM/.test(sends(r)[0].text), 'same day says today', sends(r)[0].text);
r = AR.plan([appt('a', NOW + 20 * MIN)], {}, S, NOW);
ok(sends(r).length === 0 && reasons(r)[0] === 'a:too_late', 'closer than 30 minutes: too late, no text');
r = AR.plan([appt('a', NOW - 5 * MIN)], {}, S, NOW);
ok(reasons(r)[0] === 'a:already_started', 'already started: skipped');

// 2. Once only, across sweeps
let led = {};
r = AR.plan([appt('a', NOW + 23 * H + 30 * MIN)], led, S, NOW); led = r.ledger;
ok(led[Object.keys(led)[0]].state === 'claimed', 'a send is CLAIMED in the ledger before anything is sent');
let rec = AR.record(sends(r), [{ ok: true, sid: 'SM1' }], led, S, NOW); led = rec.ledger;
ok(rec.sent.length === 1 && Object.values(led)[0].state === 'sent', 'result recorded as sent');
r = AR.plan([appt('a', NOW + 23 * H + 30 * MIN)], led, S, NOW + 15 * MIN);
ok(sends(r).length === 0 && reasons(r)[0] === 'a:already_reminded', 'next sweep: already reminded, no second text');
r = AR.plan([appt('a', NOW + 23 * H + 30 * MIN)], led, S, NOW + 15 * MIN); r = AR.plan([appt('a', NOW + 23 * H + 30 * MIN)], r.ledger, S, NOW + 16 * MIN);
ok(sends(r).length === 0, 'manual re-run the same minute: still nothing');
// then the 2h window opens later: second (different) reminder
r = AR.plan([appt('a', NOW + 23 * H + 30 * MIN)], led, S, NOW + 22 * H + 5 * MIN);
ok(sends(r).length === 1 && sends(r)[0].window === '2h', '2 hours before: the 2h reminder goes out (a different reminder)');

// 3. Reschedule resets
led = {};
r = AR.plan([appt('a', NOW + 23 * H + 30 * MIN)], led, S, NOW); led = AR.record(sends(r), [{ ok: true, sid: 'SM1' }], r.ledger, S, NOW).ledger;
r = AR.plan([appt('a', NOW + 47 * H + 30 * MIN)], led, S, NOW + 30 * MIN);
ok(sends(r).length === 0 && r.plan.waiting === 1, 'moved a day later: no stale reminder, waits for the new 24h window');
r = AR.plan([appt('a', NOW + 47 * H + 30 * MIN)], led, S, NOW + 24 * H + 30 * MIN);
ok(sends(r).length === 1 && sends(r)[0].window === '24h', 'moved appointment gets its own fresh 24h reminder (id plus start time is the key)');

// 4. Booked late
r = AR.plan([appt('a', NOW + 6 * H, { created_at: iso(NOW - 20 * MIN) })], {}, S, NOW);
ok(sends(r).length === 0, 'booked 20 minutes ago for 6 hours out: 24h window was covered by the booking, nothing yet');
r = AR.plan([appt('a', NOW + 6 * H, { created_at: iso(NOW - 20 * MIN) })], {}, S, NOW + 4 * H + 5 * MIN);
ok(sends(r).length === 1 && sends(r)[0].window === '2h', 'same-day booking still gets the 2h reminder');
r = AR.plan([appt('a', NOW + 6 * H, { created_at: iso(NOW - 20 * MIN) })], {}, Object.assign({}, S, { skip_windows_before_booking: false }), NOW);
ok(sends(r).length === 1 && sends(r)[0].window === '24h', 'with skip_windows_before_booking off, the 24h window still sends');
r = AR.plan([appt('a', NOW + 100 * MIN, { created_at: undefined })], {}, S, NOW);
ok(sends(r).length === 1, 'no created time: windows are not skipped');

// 5. Skips
r = AR.plan([appt('c', NOW + 3 * H, { status: 'Cancelled' }), appt('n', NOW + 3 * H, { status: 'no_show' })], {}, S, NOW);
ok(sends(r).length === 0 && reasons(r).join() === 'c:status_cancelled,n:status_no_show', 'cancelled and no_show are skipped, case-insensitive', reasons(r));
r = AR.plan([appt('p', NOW + 3 * H, { phone: '555-01' })], {}, S, NOW);
ok(reasons(r)[0] === 'p:bad_phone', 'bad phone is reported, not sent');
r = AR.plan([appt('o', NOW + 3 * H, { sms_ok: false }), appt('o2', NOW + 3 * H, { phone: '+15550100111' })], {}, Object.assign({}, S, { opted_out: ['(555) 010-0111'] }), NOW);
ok(sends(r).length === 0 && reasons(r).join() === 'o:opted_out,o2:opted_out', 'sms_ok false and the opted-out list both block, any phone format', reasons(r));
r = AR.plan([{ name: 'No Id', start: iso(NOW + 3 * H) }, { id: 'x', start: 'soon' }, appt('d', NOW + 3 * H), appt('d', NOW + 3 * H)], {}, S, NOW);
ok(reasons(r).join() === 'no id:bad_data,x:bad_data,d:duplicate_row'.replace('no id', '(no id)') && sends(r).length === 1, 'missing id, bad time, duplicate row: skipped with reasons, one real send', reasons(r));
r = AR.plan({ events: [appt('w', NOW + 3 * H)] }, {}, S, NOW);
ok(sends(r).length === 1, 'wrapped payload {events:[...]} works');
r = AR.plan({ error: 'oops' }, {}, S, NOW);
ok(sends(r).length === 0 && r.plan.counts.read === 0, 'garbage payload: nothing sent, no crash');
const M = { map: { id: 'uid', name: 'contact.name', phone: 'contact.phone', start: 'startTime', status: 'appointmentStatus', created: 'dateAdded' } };
r = AR.plan([{ uid: 'g1', contact: { name: 'Ana Ruiz', phone: '+15550100166' }, startTime: '2026-12-14 12:00:00', appointmentStatus: 'confirmed', dateAdded: '2026-12-01T10:00:00Z' }], {}, Object.assign({}, S, M), NOW);
ok(sends(r).length === 1 && sends(r)[0].to === '+15550100166' && /today at 12:00 PM/.test(sends(r)[0].text), 'field mapping with dotted paths, bare local time', sends(r));

// 6. Quiet hours
const NIGHT = Date.UTC(2026, 11, 15, 3, 0, 0); // 10 PM ET Dec 14
r = AR.plan([appt('q', NIGHT + 11 * H)], {}, S, NIGHT);
ok(sends(r).length === 0 && reasons(r)[0] === 'q:quiet_hours' && r.plan.quiet, '10 PM: held for quiet hours');
ok(Object.keys(r.ledger).length === 0, 'a held reminder is not claimed, so it is not lost');
r = AR.plan([appt('q', NIGHT + 11 * H)], r.ledger, S, NIGHT + 10 * H + 5 * MIN);
ok(sends(r).length === 1, '8:05 AM: the held reminder goes out (the appointment is later that morning)');
ok(AR.inQuiet(Date.UTC(2026, 11, 14, 13, 0), AR.cfg(S)) === false && AR.inQuiet(Date.UTC(2026, 11, 14, 2, 0), AR.cfg(S)) === true && AR.inQuiet(Date.UTC(2026, 11, 14, 1, 59), AR.cfg(S)) === false && AR.inQuiet(Date.UTC(2026, 11, 14, 12, 59), AR.cfg(S)) === true, 'quiet hours use the business timezone, not the server');
ok(AR.inQuiet(NOW, AR.cfg(Object.assign({}, S, { quiet_start_hour: 0, quiet_end_hour: 0 }))) === false, 'quiet hours can be switched off');

// 7. Failure handling: claim before send
led = {};
r = AR.plan([appt('f', NOW + 3 * H)], led, S, NOW);
// pretend n8n died after sending but before recording: the ledger still says "claimed"
r = AR.plan([appt('f', NOW + 3 * H)], r.ledger, S, NOW + 15 * MIN);
ok(sends(r).length === 0 && reasons(r)[0] === 'f:unknown_outcome' && r.plan.problems.length === 1, 'claim with no result: NOT re-sent, one flag for a person');
r = AR.plan([appt('f', NOW + 3 * H)], r.ledger, S, NOW + 30 * MIN);
ok(r.plan.problems.length === 0, 'the flag is raised once, not every sweep');
// failed send retries, then gives up
led = {};
r = AR.plan([appt('g', NOW + 3 * H)], led, S, NOW);
rec = AR.record(sends(r), [AR.twilioResult({ statusCode: 500, body: '{"message":"boom"}' })], r.ledger, S, NOW);
ok(rec.failed.length === 1 && rec.problems.length === 0, 'first failure: recorded, retry later, no alarm');
r = AR.plan([appt('g', NOW + 3 * H)], rec.ledger, S, NOW + 5 * MIN);
ok(reasons(r)[0] === 'g:retry_later', 'not retried inside the retry delay');
r = AR.plan([appt('g', NOW + 3 * H)], rec.ledger, S, NOW + 11 * MIN);
ok(sends(r).length === 1, 'retried after the delay');
rec = AR.record(sends(r), [{ ok: false, error: 'boom' }], r.ledger, S, NOW + 11 * MIN);
r = AR.plan([appt('g', NOW + 3 * H)], rec.ledger, S, NOW + 22 * MIN);
rec = AR.record(sends(r), [{ ok: false, error: 'boom' }], r.ledger, S, NOW + 22 * MIN);
ok(rec.problems.length === 1 && rec.problems[0].kind === 'gave_up', 'third failure: one alert to a person');
r = AR.plan([appt('g', NOW + 3 * H)], rec.ledger, S, NOW + 40 * MIN);
ok(sends(r).length === 0 && reasons(r)[0] === 'g:gave_up', 'then it stops');
// permanent errors
const perm = AR.twilioResult({ statusCode: 400, body: JSON.stringify({ code: 21610, message: 'Attempt to send to unsubscribed recipient' }) });
ok(perm.ok === false && perm.permanent === true && perm.why === 'opted_out', 'Twilio 21610 is permanent and means opted out');
r = AR.plan([appt('h', NOW + 3 * H)], {}, S, NOW);
rec = AR.record(sends(r), [perm], r.ledger, S, NOW);
ok(rec.problems.length === 1 && rec.problems[0].kind === 'rejected', 'permanent rejection alerts at once');
r = AR.plan([appt('h', NOW + 3 * H)], rec.ledger, S, NOW + 30 * MIN);
ok(reasons(r)[0] === 'h:blocked_opted_out', 'and is never retried');
ok(AR.twilioResult({ statusCode: 201, body: '{"sid":"SM9","status":"queued"}' }).sid === 'SM9' && AR.twilioResult({ statusCode: 201, body: { sid: 'SM8' } }).ok, 'Twilio 201 with a sid is ok (string or object body)');
ok(AR.twilioResult({ statusCode: 201, body: '{}' }).ok === false && AR.twilioResult({ error: { message: 'timeout' } }).ok === false, '201 with no sid, or a network error, is not ok');
// partial failure in one batch lines up by index
r = AR.plan([appt('i1', NOW + 3 * H), appt('i2', NOW + 3 * H), appt('i3', NOW + 3 * H)], {}, S, NOW);
rec = AR.record(sends(r), [{ ok: true, sid: 'A' }, { ok: false, error: 'x' }, { ok: true, sid: 'C' }], r.ledger, S, NOW);
ok(rec.sent.map(s => s.id).join() === 'i1,i3' && rec.failed.map(s => s.id).join() === 'i2', 'batch of 3, middle one fails: results line up by index');

// 8. Safety cap
const many = Array.from({ length: 80 }, (_, i) => appt('m' + i, NOW + 3 * H, { phone: '+1555010' + String(1000 + i) }));
r = AR.plan(many, {}, S, NOW);
ok(sends(r).length === 50 && r.plan.skipped.filter(s => s.reason === 'run_cap').length === 30, 'max 50 texts per run, the rest wait for the next sweep');

// 9. Ledger pruning
const old = { 'z|1|24h': { state: 'sent', start: NOW - 4 * 24 * H }, 'y|1|24h': { state: 'sent', start: NOW - 1 * H } };
r = AR.plan([], old, S, NOW);
ok(!r.ledger['z|1|24h'] && r.ledger['y|1|24h'], 'ledger drops appointments that ended over 3 days ago');

// 10. Demo
r = AR.plan(AR.demoAppointments(NOW), {}, Object.assign({}, S, { quiet_start_hour: 0, quiet_end_hour: 0 }), NOW);
ok(sends(r).map(s => s.id + ':' + s.window).join() === 'demo-1:24h,demo-2:2h,demo-4:2h' && r.plan.waiting === 2, 'demo set: 3 sends (24h, 2h, 2h), 2 waiting', sends(r).map(s => s.id + ':' + s.window));
ok(reasons(r).join() === 'demo-5:status_cancelled,demo-6:bad_phone,demo-7:opted_out,demo-8:too_late', 'demo set: cancelled, bad phone, opted out, too late', reasons(r));

// 11. Property test: random sweeps, random failures, random lost results. No (appointment, start, window) is ever sent twice, and never two sends for one appointment in a sweep.
let seed = 12345; const rnd = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
let violations = 0, totalSends = 0;
for (let trial = 0; trial < 300; trial++) {
  const list = Array.from({ length: 6 }, (_, i) => appt('p' + i, NOW + Math.floor(rnd() * 60 * H), { phone: '+1555010' + String(2000 + i), created_at: iso(NOW - Math.floor(rnd() * 3 * 24 * H)) }));
  let ledger = {}; const sentKeys = new Map();
  for (let t = 0; t < 200; t++) {
    const now = NOW + t * 15 * MIN + Math.floor(rnd() * 5) * MIN;
    const pr = AR.plan(list, ledger, S, now); ledger = pr.ledger;
    const ids = new Set();
    for (const s of pr.plan.sends) { if (ids.has(s.id)) violations++; ids.add(s.id); }
    const results = pr.plan.sends.map(() => { const x = rnd(); return x < 0.15 ? { ok: false, error: 'x' } : { ok: true, sid: 'S' }; });
    // some runs "crash" after sending: the sends happened but the results are never recorded
    const crashed = rnd() < 0.1;
    pr.plan.sends.forEach((s, i) => { if (results[i].ok) { totalSends++; sentKeys.set(s.key, (sentKeys.get(s.key) || 0) + 1); } });
    if (!crashed) ledger = AR.record(pr.plan.sends, results, ledger, S, now).ledger;
  }
  for (const [k, n] of sentKeys) if (n > 1) violations++;
}
ok(violations === 0 && totalSends > 500, `property test: 300 trials x 200 sweeps, random failures and crashes, ${totalSends} texts, no repeats, no pile-ups`, { violations, totalSends });

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
