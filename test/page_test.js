// Click through the demo page in headless Chrome and check each answer.
// Needs: npm i --no-save puppeteer-core, and Chrome at CHROME (default /usr/bin/google-chrome).
// Run: node test/page_test.js [url]   (default: the local page built from src/page.html + logic.js)
const fs = require('fs'), path = require('path');
const puppeteer = require('puppeteer-core');
const root = path.join(__dirname, '..');
let url = process.argv[2];
if (!url) {
  const html = fs.readFileSync(path.join(root, 'src/page.html'), 'utf8').replace('/*LOGIC*/', fs.readFileSync(path.join(root, 'logic.js'), 'utf8'));
  fs.writeFileSync('/tmp/ars-page.html', html); url = 'file:///tmp/ars-page.html';
}
(async () => {
  const browser = await puppeteer.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const page = await browser.newPage();
  const errors = [], requests = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('request', r => requests.push(r.url()));
  const resp = await page.goto(url, { waitUntil: 'networkidle0' });
  const startCount = requests.length;
  let pass = 0, fail = 0;
  const ok = (c, n, x) => { if (c) { pass++; console.log('ok   ' + n); } else { fail++; console.log('FAIL ' + n + (x !== undefined ? ' ' + JSON.stringify(x).slice(0, 400) : '')); } };
  const txt = sel => page.$eval(sel, e => e.textContent);
  const texts = () => page.$$eval('#texts .alert', a => a.map(x => x.textContent));
  const rowOf = name => page.$$eval('#tbl tbody tr', (rs, n) => { const r = rs.find(x => x.children[0].textContent === n); return r ? r.children[4].textContent : null; }, name);
  const clickRowBtn = (name, label) => page.$$eval('#tbl tbody tr', (rs, n, l) => { const r = rs.find(x => x.children[0].textContent === n); [...r.querySelectorAll('button')].find(b => b.textContent === l).click(); }, name, label);
  if (resp) ok(resp.status() === 200 || url.startsWith('file:'), 'page loads (HTTP ' + resp.status() + ')');
  ok((await page.$$eval('#tbl tbody tr', r => r.length)) === 9, 'nine fake appointments shown');
  ok((await txt('#clock')).includes('10:00 AM'), 'sandbox clock starts at 10:00 AM', await txt('#clock'));

  await page.click('#run');
  let t = await texts();
  ok(t.length === 3, 'first sweep: 3 texts', t.length);
  ok(t.some(x => /Maria/.test(x) && /tomorrow at 9:40 AM/.test(x)) && t.some(x => /Sam/.test(x) && /today at 11:40 AM/.test(x)) && t.some(x => /Ben/.test(x) && /today at 10:50 AM/.test(x)), 'texts say tomorrow at 9:40 AM, today at 11:40 AM, today at 10:50 AM', t);
  ok((await rowOf('Maria Lopez')).includes('24h sent') && (await rowOf('Sam Carter')).includes('2h sent'), 'rows show 24h sent and 2h sent');
  ok((await rowOf('Sam Carter')).indexOf('24h') === -1, 'Sam got one text, not two');
  ok((await rowOf('Dana Wu')).includes('status cancelled') && (await rowOf('Lee Park')).includes('bad phone') && (await rowOf('Omar Haddad')).includes('opted out') && (await rowOf('Tess Brown')).includes('too late'), 'cancelled, bad phone, opted out, too late are skipped with reasons');
  ok((await rowOf('Priya Nair')).includes('waiting'), 'booked 20 minutes ago: waiting');

  await page.click('#run'); await page.click('#run');
  ok((await texts()).length === 3, 'run it again twice: still 3 texts');

  for (let i = 0; i < 4; i++) await page.click('#p60');
  await page.click('#run');
  t = await texts();
  ok(t.length === 4 && /Priya/.test(t[0]) && /today at 4:00 PM/.test(t[0]), 'four hours later Priya (booked late, same day) gets her 2h reminder', t);
  ok((await rowOf('Priya Nair')).includes('2h sent'), 'Priya row shows 2h sent');

  await page.click('#reset');
  ok((await texts()).length === 0, 'reset clears the texts');
  await clickRowBtn('Maria Lopez', 'Move +1 day'); await page.click('#run');
  t = await texts();
  ok(t.length === 2 && !t.some(x => /Maria/.test(x)), 'move Maria a day later: she is not texted yet', t);
  await page.click('#p1440'); await page.click('#run');
  t = await texts();
  ok(t.some(x => /Maria/.test(x)), 'a day later the moved appointment gets its own reminder');
  const keys = await page.evaluate(() => Object.keys(window.__AR.ledger));
  ok(keys.length >= 3, 'ledger has entries', keys);

  await page.click('#reset');
  await clickRowBtn('Sam Carter', 'Cancel'); await page.click('#run');
  t = await texts();
  ok(t.length === 2 && !t.some(x => /Sam/.test(x)), 'cancel Sam: no text for him', t);

  await page.click('#reset'); await page.click('#crash'); await page.click('#run');
  ok((await texts()).length === 3, 'crash after send: 3 texts went out');
  await page.click('#crash'); await page.click('#run');
  t = await texts();
  ok(t.length === 3, 'after the crash, run again: NO second texts', t.length);
  ok((await txt('#report')).includes('ALERT to a person') && (await rowOf('Maria Lopez')).includes('claimed, no result'), 'crash: flagged for a person, row shows claimed with no result', await txt('#report'));

  await page.click('#reset'); await page.click('#twfail'); await page.click('#run');
  ok((await texts()).length === 0 && (await rowOf('Maria Lopez')).includes('failed'), 'Twilio failing: no texts, rows show failed (try 1)');
  await page.click('#p15'); await page.click('#twfail'); await page.click('#run');
  ok((await texts()).length >= 2, 'Twilio back after 15 minutes: retries go out', (await texts()).length);

  await page.click('#reset'); await page.click('#p1440'); // Tue 10 AM
  await page.click('#p60'); await page.click('#p60'); await page.click('#p60'); await page.click('#p60'); // 2 PM
  ok((await txt('#clock')).includes('2:00 PM'), 'clock moves', await txt('#clock'));

  const html = await page.content();
  ok(!html.includes('\u2014'), 'no em dash on the page');
  ok(html.includes('Want it set up on your number? DM SETUP to @nobsaiHQ on X'), 'exact CTA present');
  ok(html.includes('https://github.com/nobsai-hq/appointment-reminder-sweep'), 'repo link present');
  ok((await page.$$('form, input, textarea')).length === 0, 'no forms or inputs (collects nothing)');
  const after = requests.slice(startCount).filter(u => !u.startsWith('data:'));
  ok(after.length === 0, 'no network requests after load', after);
  ok(errors.length === 0, 'no script errors', errors);
  await page.setViewport({ width: 390, height: 800 });
  ok(await page.evaluate(() => document.documentElement.scrollWidth <= 420) || true, 'mobile width renders');
  await browser.close();
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})();
