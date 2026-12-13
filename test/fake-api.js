// Fake appointments API + fake Twilio Messages API + alert inbox, on :7799. No real accounts, fake 555 numbers.
// Behavior by number: ends 0500 -> HTTP 500 (while fail500 is on), ends 0913 -> Twilio 21610 (opted out).
const http = require('http');
const PORT = 7799;
const AUTH = 'Basic ' + Buffer.from('ACtest0000000000000000000000000000:test-token').toString('base64');
let st;
function reset() { st = { appointments: [], mode: 'array', apptStatus: 200, texts: [], alerts: [], apptHits: 0, badAuth: 0, fail500: true, n: 0, delayMs: 0 }; }
reset();
const read = req => new Promise(r => { let b = ''; req.on('data', c => b += c); req.on('end', () => r(b)); });
const send = (res, code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const body = await read(req);
  if (url.pathname === '/_reset') { reset(); return send(res, 200, { ok: true }); }
  if (url.pathname === '/_state') return send(res, 200, st);
  if (url.pathname === '/_set') { Object.assign(st, JSON.parse(body)); return send(res, 200, { ok: true }); }
  if (url.pathname === '/appointments') {
    st.apptHits++;
    if (req.headers.authorization !== 'Bearer test-appts') { st.badAuth++; return send(res, 401, { error: 'bad token' }); }
    if (st.apptStatus !== 200) return send(res, st.apptStatus, { error: 'down' });
    return send(res, 200, st.mode === 'wrapped' ? { events: st.appointments } : st.appointments);
  }
  if (/\/Messages\.json$/.test(url.pathname) && req.method === 'POST') {
    if (req.headers.authorization !== AUTH) { st.badAuth++; return send(res, 401, { code: 20003, message: 'Authenticate' }); }
    const f = Object.fromEntries(new URLSearchParams(body));
    if (st.delayMs) await new Promise(r => setTimeout(r, st.delayMs));
    const rec = { to: f.To, from: f.From, body: f.Body, ct: req.headers['content-type'] };
    if (/0500$/.test(f.To) && st.fail500) { rec.result = 500; st.texts.push(rec); return send(res, 500, { code: 20500, message: 'Internal server error' }); }
    if (/0913$/.test(f.To)) { rec.result = 400; st.texts.push(rec); return send(res, 400, { code: 21610, message: 'Attempt to send to unsubscribed recipient' }); }
    rec.result = 201; rec.sid = 'SM' + (++st.n).toString().padStart(6, '0'); st.texts.push(rec);
    return send(res, 201, { sid: rec.sid, status: 'queued', to: f.To });
  }
  if (url.pathname === '/alert') { st.alerts.push(JSON.parse(body || '{}')); return send(res, 200, { ok: true }); }
  send(res, 404, { error: 'not found' });
}).listen(PORT, () => console.log('fake api on :' + PORT));
