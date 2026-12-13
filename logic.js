// Appointment reminder sweep rules (No BS AI). MIT license.
// Shared by the n8n Code nodes, test_logic.js, and the demo page, so all three run the same code.
// The one rule: each appointment gets each reminder at most once, even if you re-run, restart, reschedule, or a write fails.
const AR = (() => {
  const MIN = 60000;
  const DEFAULTS = {
    business_name: 'Demo Plumbing',
    timezone: 'America/New_York',
    callback_phone: '(555) 010-0100',
    windows: [{ key: '24h', minutes: 1440 }, { key: '2h', minutes: 120 }],
    min_lead_minutes: 30,            // never text when the appointment is closer than this
    quiet_start_hour: 21,            // no reminders from 9 PM ...
    quiet_end_hour: 8,               // ... until 8 AM, business time. They wait, they are not dropped.
    skip_windows_before_booking: true, // a window that opened before the booking was made is covered by the booking confirmation
    skip_statuses: ['cancelled', 'canceled', 'no_show', 'noshow', 'completed', 'done', 'invalid'],
    max_attempts: 3,
    retry_after_minutes: 10,
    max_per_run: 50,                 // a safety cap, so a bug cannot text everyone at once
    opted_out: [],                   // E.164 numbers that replied STOP
    map: { id: 'id', name: 'name', phone: 'phone', start: 'start', status: 'status', created: 'created_at', sms_ok: 'sms_ok' },
  };

  function cfg(s) {
    const c = Object.assign({}, DEFAULTS, s || {});
    c.map = Object.assign({}, DEFAULTS.map, (s && s.map) || {});
    c.windows = (c.windows || DEFAULTS.windows).map(w => ({ key: String(w.key), minutes: Number(w.minutes) })).filter(w => w.minutes > 0).sort((a, b) => b.minutes - a.minutes);
    return c;
  }

  // ---- time helpers (no libraries, Intl only) ----
  function parts(ms, tz) {
    const f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', weekday: 'short' });
    const o = {};
    for (const p of f.formatToParts(new Date(ms))) o[p.type] = p.value;
    return { y: +o.year, mo: +o.month, d: +o.day, h: +o.hour % 24, mi: +o.minute, s: +o.second, wd: o.weekday };
  }
  function offsetMs(ms, tz) { const p = parts(ms, tz); return Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s) - Math.floor(ms / 1000) * 1000; }
  // Local wall time in a zone to a real instant. Handles DST. In the spring-forward gap it lands one hour later, like most calendars.
  function zonedToUtc(y, mo, d, h, mi, s, tz) {
    const guess = Date.UTC(y, mo - 1, d, h, mi, s || 0);
    let t = guess - offsetMs(guess, tz);
    t = guess - offsetMs(t, tz);
    return t;
  }
  // Accepts ISO with Z or offset, epoch ms or seconds, or a bare "2026-12-14 14:30" which means business time.
  function parseTime(v, tz) {
    if (v === null || v === undefined || v === '') return null;
    if (typeof v === 'number' && isFinite(v)) return v > 1e12 ? v : (v > 1e9 ? v * 1000 : null);
    const s = String(v).trim();
    if (/^\d{10,13}$/.test(s)) return parseTime(Number(s), tz);
    const m = s.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?\s*(Z|[+-]\d{2}:?\d{2})?$/i);
    if (!m) return null;
    const [, y, mo, d, h, mi, sec, z] = m;
    if (+mo < 1 || +mo > 12 || +d < 1 || +d > 31 || +h > 23 || +mi > 59) return null;
    if (z) { const t = Date.parse(`${y}-${mo}-${d}T${h}:${mi}:${sec || '00'}${/^z$/i.test(z) ? 'Z' : (z.length === 5 ? z.slice(0, 3) + ':' + z.slice(3) : z)}`); return isNaN(t) ? null : t; }
    return zonedToUtc(+y, +mo, +d, +h, +mi, +(sec || 0), tz);
  }
  function normPhone(v) {
    if (v === null || v === undefined) return null;
    const raw = String(v).trim();
    const digits = raw.replace(/\D/g, '');
    if (raw.startsWith('+')) return digits.length >= 8 && digits.length <= 15 ? '+' + digits : null;
    if (digits.length === 10) return '+1' + digits;
    if (digits.length === 11 && digits[0] === '1') return '+' + digits;
    return null;
  }
  const WRAP = ['appointments', 'events', 'items', 'data', 'results', 'rows'];
  // n8n's HTTP node turns a JSON array into one item per row. A list of exactly one row looks like a single object,
  // and a wrapped payload {events:[...]} is also a single object. This tells them apart.
  function fromItems(items) {
    const list = (items || []).filter(x => x && typeof x === 'object' && Object.keys(x).length);
    if (list.length === 1 && WRAP.some(k => Array.isArray(list[0][k]))) return list[0];
    return list;
  }
  function getPath(o, path) { if (!path) return undefined; return String(path).split('.').reduce((a, k) => (a === null || a === undefined ? undefined : a[k]), o); }
  function rows(payload) {
    if (Array.isArray(payload)) return payload;
    if (payload && typeof payload === 'object') for (const k of WRAP) if (Array.isArray(payload[k])) return payload[k];
    return [];
  }
  function localDay(ms, tz) { const p = parts(ms, tz); return p.y * 10000 + p.mo * 100 + p.d; }
  function when(startMs, nowMs, tz) {
    const f = (o) => new Intl.DateTimeFormat('en-US', Object.assign({ timeZone: tz }, o)).format(new Date(startMs));
    const t = f({ hour: 'numeric', minute: '2-digit' });
    const dn = localDay(startMs, tz), tn = localDay(nowMs, tz);
    if (dn === tn) return 'today at ' + t;
    const np = parts(nowMs, tz), nx = new Date(Date.UTC(np.y, np.mo - 1, np.d + 1));
    if (dn === nx.getUTCFullYear() * 10000 + (nx.getUTCMonth() + 1) * 100 + nx.getUTCDate()) return 'tomorrow at ' + t;
    return f({ weekday: 'short', month: 'short', day: 'numeric' }) + ' at ' + t;
  }
  function inQuiet(nowMs, c) {
    const h = parts(nowMs, c.timezone).h, a = c.quiet_start_hour, b = c.quiet_end_hour;
    if (a === b) return false;
    return a > b ? (h >= a || h < b) : (h >= a && h < b);
  }

  // ---- rules ----
  function normalize(raw, c) {
    const m = c.map;
    const id = getPath(raw, m.id);
    const start = parseTime(getPath(raw, m.start), c.timezone);
    const createdRaw = getPath(raw, m.created);
    const smsOk = getPath(raw, m.sms_ok);
    return {
      id: id === undefined || id === null || id === '' ? null : String(id),
      name: String(getPath(raw, m.name) || '').trim(),
      phone: normPhone(getPath(raw, m.phone)),
      phone_raw: getPath(raw, m.phone),
      startMs: start,
      status: String(getPath(raw, m.status) || '').trim().toLowerCase(),
      createdMs: createdRaw ? parseTime(createdRaw, c.timezone) : null,
      sms_ok: !(smsOk === false || /^(false|no|0|stop)$/i.test(String(smsOk))),
    };
  }
  const keyOf = (a, w) => `${a.id}|${a.startMs}|${w}`;

  function messageText(a, c, nowMs) {
    const first = (a.name.split(/\s+/)[0] || 'there');
    return `Hi ${first}, this is ${c.business_name}. Reminder: your appointment is ${when(a.startMs, nowMs, c.timezone)}. Need to change it? Call ${c.callback_phone}. Reply STOP to opt out.`;
  }

  // plan(): decide what to send now. Pure. Returns the sends, the skips, and the new ledger with sends CLAIMED before anything is sent.
  function plan(payload, ledgerIn, settings, nowMs) {
    const c = cfg(settings);
    const ledger = JSON.parse(JSON.stringify(ledgerIn || {}));
    const out = { sends: [], skipped: [], waiting: 0, problems: [], quiet: false, counts: {} };
    const list = rows(payload);
    const quiet = inQuiet(nowMs, c);
    out.quiet = quiet;
    const optedOut = new Set((c.opted_out || []).map(normPhone).filter(Boolean));
    const seen = new Set();
    for (const raw of list) {
      const a = normalize(raw, c);
      const label = a.id || '(no id)';
      const skip = (reason, extra) => out.skipped.push(Object.assign({ id: label, name: a.name, reason }, extra || {}));
      if (!a.id) { skip('bad_data', { detail: 'no id' }); continue; }
      if (a.startMs === null) { skip('bad_data', { detail: 'start time not understood' }); continue; }
      const dupe = a.id + '|' + a.startMs;
      if (seen.has(dupe)) { skip('duplicate_row'); continue; }
      seen.add(dupe);
      if (c.skip_statuses.includes(a.status)) { skip('status_' + a.status); continue; }
      if (a.startMs - nowMs < c.min_lead_minutes * MIN) { skip(a.startMs <= nowMs ? 'already_started' : 'too_late'); continue; }
      // windows that have opened (and are not covered by the booking itself)
      const open = c.windows.filter(w => nowMs >= a.startMs - w.minutes * MIN);
      const usable = open.filter(w => !(c.skip_windows_before_booking && a.createdMs && a.startMs - w.minutes * MIN < a.createdMs));
      if (!usable.length) { out.waiting++; continue; }
      const w = usable[usable.length - 1]; // the closest window to the appointment. One reminder, never a pile of them.
      const key = keyOf(a, w.key);
      const e = ledger[key];
      if (e && e.state === 'sent') { skip('already_reminded', { window: w.key, sid: e.sid || null }); continue; }
      if (e && e.state === 'claimed') {
        // A claim with no result: the send may or may not have gone out. Never guess. A person checks the Twilio log.
        if (!e.flagged) { e.flagged = true; out.problems.push({ id: a.id, name: a.name, window: w.key, kind: 'unknown_outcome', text: `Reminder for ${a.name || a.id} (${w.key} window) was started but no result was recorded. It may or may not have sent. It will NOT be sent again on its own. Check the text log, then ask for a resend if needed.` }); }
        skip('unknown_outcome', { window: w.key }); continue;
      }
      if (e && e.state === 'failed') {
        if (e.attempts >= c.max_attempts) { skip('gave_up', { window: w.key, attempts: e.attempts }); continue; }
        if (nowMs - e.at < c.retry_after_minutes * MIN) { skip('retry_later', { window: w.key }); continue; }
      }
      if (e && e.state === 'blocked') { skip('blocked_' + (e.why || 'unknown'), { window: w.key }); continue; }
      if (!a.sms_ok || (a.phone && optedOut.has(a.phone))) { skip('opted_out', { window: w.key }); continue; }
      if (!a.phone) { skip('bad_phone', { window: w.key, detail: String(a.phone_raw || '') }); continue; }
      if (quiet) { skip('quiet_hours', { window: w.key }); continue; }
      if (out.sends.length >= c.max_per_run) { skip('run_cap', { window: w.key }); continue; }
      const attempts = e && e.state === 'failed' ? e.attempts : 0;
      ledger[key] = { state: 'claimed', at: nowMs, attempts, start: a.startMs };
      out.sends.push({ key, id: a.id, name: a.name, to: a.phone, window: w.key, start: a.startMs, text: messageText(a, c, nowMs) });
    }
    out.counts = { read: list.length, to_send: out.sends.length, skipped: out.skipped.length, waiting: out.waiting };
    return { plan: out, ledger: prune(ledger, nowMs) };
  }

  // record(): put the send results in the ledger. results[i] is the result for sends[i].
  function record(sends, results, ledgerIn, settings, nowMs) {
    const c = cfg(settings);
    const ledger = JSON.parse(JSON.stringify(ledgerIn || {}));
    const sent = [], failed = [], problems = [];
    sends.forEach((s, i) => {
      const r = results[i] || { ok: false, error: 'no result' };
      const e = ledger[s.key] || { attempts: 0, start: s.start };
      if (r.ok) { ledger[s.key] = { state: 'sent', at: nowMs, sid: r.sid || null, attempts: (e.attempts || 0) + 1, start: s.start }; sent.push({ id: s.id, name: s.name, to: s.to, window: s.window, sid: r.sid || null, text: s.text }); return; }
      const attempts = (e.attempts || 0) + 1;
      const permanent = r.permanent === true;
      ledger[s.key] = permanent ? { state: 'blocked', why: r.why || 'rejected', at: nowMs, attempts, start: s.start, error: r.error } : { state: 'failed', at: nowMs, attempts, start: s.start, error: r.error };
      failed.push({ id: s.id, name: s.name, window: s.window, attempts, error: r.error, permanent });
      if (permanent || attempts >= c.max_attempts) problems.push({ id: s.id, name: s.name, window: s.window, kind: permanent ? 'rejected' : 'gave_up', text: `Reminder for ${s.name || s.id} (${s.window} window) did not send${permanent ? ' and will not be retried' : ' after ' + attempts + ' tries'}: ${r.error}. Call or text them yourself.` });
    });
    return { ledger: prune(ledger, nowMs), sent, failed, problems };
  }

  // Twilio result to ok / retryable / permanent. 201 with a sid is ok. 400s with known "do not retry" codes are permanent.
  function twilioResult(res) {
    const code = res && (res.statusCode !== undefined ? res.statusCode : res.status);
    const body = res && res.body !== undefined ? res.body : res;
    const b = typeof body === 'string' ? safeJson(body) : (body || {});
    if ((code === 201 || code === 200) && b && b.sid) return { ok: true, sid: b.sid };
    const ec = b && b.code;
    const permanentCodes = [21211, 21610, 21614, 21408, 21612];
    const msg = (b && b.message) ? String(b.message) : (res && res.error ? String(res.error.message || res.error) : 'HTTP ' + code);
    return { ok: false, permanent: permanentCodes.includes(ec), why: ec === 21610 ? 'opted_out' : (ec ? 'twilio_' + ec : 'rejected'), error: (ec ? 'Twilio ' + ec + ': ' : '') + msg };
  }
  function safeJson(s) { try { return JSON.parse(s); } catch (e) { return {}; } }

  // Keep the ledger small: drop entries for appointments that ended more than 3 days ago.
  function prune(ledger, nowMs) {
    for (const k of Object.keys(ledger)) if (ledger[k].start && nowMs - ledger[k].start > 3 * 24 * 60 * MIN) delete ledger[k];
    return ledger;
  }

  // Demo appointments, relative to "now", so the demo always has something to show.
  function demoAppointments(nowMs) {
    const m = x => x * MIN, iso = ms => new Date(ms).toISOString();
    return [
      { id: 'demo-1', name: 'Maria Lopez', phone: '(555) 010-0111', start: iso(nowMs + m(23 * 60 + 40)), status: 'confirmed', created_at: iso(nowMs - m(3 * 1440)) },
      { id: 'demo-2', name: 'Sam Carter', phone: '+15550100122', start: iso(nowMs + m(100)), status: 'confirmed', created_at: iso(nowMs - m(1440)) },
      { id: 'demo-3', name: 'Priya Nair', phone: '555-010-0133', start: iso(nowMs + m(6 * 60)), status: 'confirmed', created_at: iso(nowMs - m(20)) },
      { id: 'demo-4', name: 'Ben Ortiz', phone: '5550100144', start: iso(nowMs + m(50)), status: 'confirmed', created_at: iso(nowMs - m(2 * 1440)) },
      { id: 'demo-5', name: 'Dana Wu', phone: '+15550100155', start: iso(nowMs + m(180)), status: 'cancelled', created_at: iso(nowMs - m(1440)) },
      { id: 'demo-6', name: 'Lee Park', phone: '555-01', start: iso(nowMs + m(300)), status: 'confirmed', created_at: iso(nowMs - m(1440)) },
      { id: 'demo-7', name: 'Omar Haddad', phone: '+15550100177', start: iso(nowMs + m(150)), status: 'confirmed', created_at: iso(nowMs - m(1440)), sms_ok: false },
      { id: 'demo-8', name: 'Tess Brown', phone: '+15550100188', start: iso(nowMs + m(10)), status: 'confirmed', created_at: iso(nowMs - m(1440)) },
      { id: 'demo-9', name: 'Kai Mensah', phone: '+15550100199', start: iso(nowMs + m(2 * 1440)), status: 'confirmed', created_at: iso(nowMs - m(1440)) },
    ];
  }

  return { DEFAULTS, cfg, parseTime, zonedToUtc, normPhone, rows, fromItems, when, inQuiet, normalize, plan, record, twilioResult, prune, messageText, demoAppointments, keyOf };
})();
if (typeof module !== 'undefined') module.exports = AR;
