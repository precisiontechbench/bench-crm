// End-to-end test for the Mileage tracker: IRS rates by date, trip form, date-range search, totals, CSV, the rates-file check and upgrading an older data file.
// GitHub is mocked, the browser clock is frozen and the IRS rates file is served from here; nothing leaves this machine and config.js is never touched
// (a throwaway test vault is served in its place).
//
//   cd tests && node mileage.test.js                           (screenshots land in tests/screenshots/)
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const zlib = require('node:zlib');

const ROOT = path.join(__dirname, '..'), FIX = path.join(__dirname, 'fixtures'), SHOTS = path.join(__dirname, 'screenshots');
fs.mkdirSync(SHOTS, { recursive: true });
const TEST_KEY = 'sk-ant-api03-TESTKEY-not-a-real-key-0123456789';
const USER = 'tester', PASS = 'correct horse battery staple', OWNER = 'acme', REPO = 'bench-crm-data', DATA_PATH = 'data/crm.enc.json';
const DATA_KEY = crypto.randomBytes(32);
const DATA_AAD = Buffer.from('ptb-bench-crm:data:v1'), VAULT_AAD = Buffer.from('ptb-bench-crm:vault:v1');

/* ---- node copies of the app's crypto, to build the test vault and to read what the app stored ---- */
function makeVault() {
  const secret = { u: USER, owner: OWNER, repo: REPO, path: DATA_PATH, token: 'github_pat_TEST', dataKey: DATA_KEY.toString('base64') };
  const salt = crypto.randomBytes(16), iv = crypto.randomBytes(12);
  const key = crypto.pbkdf2Sync(USER + '\u0000' + PASS, salt, 600000, 32, 'sha256');
  const c = crypto.createCipheriv('aes-256-gcm', key, iv); c.setAAD(VAULT_AAD);
  const ct = Buffer.concat([c.update(JSON.stringify(secret)), c.final(), c.getAuthTag()]);
  return { v: 1, kdf: 'PBKDF2-SHA256', iter: 600000, salt: salt.toString('base64'), iv: iv.toString('base64'), ct: ct.toString('base64') };
}
function sealData(obj) {
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', DATA_KEY, iv); c.setAAD(DATA_AAD);
  const ct = Buffer.concat([c.update(zlib.gzipSync(JSON.stringify(obj))), c.final(), c.getAuthTag()]);
  return JSON.stringify({ v: 1, z: 'gzip', iv: iv.toString('base64'), ct: ct.toString('base64') });
}
function openData(text) {
  const e = JSON.parse(text), ct = Buffer.from(e.ct, 'base64');
  const d = crypto.createDecipheriv('aes-256-gcm', DATA_KEY, Buffer.from(e.iv, 'base64')); d.setAAD(DATA_AAD); d.setAuthTag(ct.subarray(ct.length - 16));
  return JSON.parse(zlib.gunzipSync(Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()])).toString());
}

/* ---- fake GitHub ---- */
const gh = { files: new Map(), puts: [], n: 0 };
const sha1 = b => crypto.createHash('sha1').update(b).digest('hex');
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': 'retry-after' };
async function githubRoute(route) {
  const req = route.request(), url = new URL(req.url()), m = req.method();
  if (m === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
  const p = decodeURIComponent(url.pathname);
  const json = (status, body) => route.fulfill({ status, headers: { ...CORS, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const base = `/repos/${OWNER}/${REPO}`;
  if (p === base) return json(200, { private: true });
  if (p.startsWith(base + '/git/blobs/')) {
    const sha = p.split('/').pop(), f = [...gh.files.values()].find(x => x.sha === sha);
    return f ? json(200, { content: f.content, encoding: 'base64' }) : json(404, { message: 'Not Found' });
  }
  if (p.startsWith(base + '/contents/')) {
    const fp = p.slice((base + '/contents/').length);
    if (m === 'GET') { const f = gh.files.get(fp); return f ? json(200, { content: f.content, encoding: 'base64', sha: f.sha }) : json(404, { message: 'Not Found' }); }
    if (m === 'PUT') {
      const body = JSON.parse(req.postData()), cur = gh.files.get(fp);
      gh.puts.push({ path: fp, body });
      if (cur && cur.sha !== body.sha) return json(409, { message: 'does not match' });
      const sha = sha1(String(++gh.n) + body.content); gh.files.set(fp, { content: body.content, sha });
      return json(cur ? 200 : 201, { content: { sha } });
    }
  }
  return json(404, { message: 'Not Found: ' + p });
}
const storedDb = () => openData(Buffer.from(gh.files.get(DATA_PATH).content, 'base64').toString());


/* ---- harness ---- */
let failures = 0;
async function step(name, fn) {
  try { await fn(); console.log('  ok   ' + name); }
  catch (e) { failures++; console.log('  FAIL ' + name + '\n       ' + String(e.message).split('\n').slice(0, 10).join('\n       ')); }
}
const shot = async (page, name, fullPage = false) => {
  await page.waitForFunction(() => !document.querySelector('#toast.on'), null, { timeout: 8000 }).catch(() => {});
  await page.screenshot({ path: path.join(SHOTS, name + '.png'), fullPage });
};
const TODAY = '2026-08-12';   // a Wednesday; the browser clock is frozen here

(async () => {
  // the repository's own rates file is what the browser fetches, unless a step swaps it for another
  const realRates = JSON.parse(fs.readFileSync(path.join(ROOT, 'irs-mileage-rates.json'), 'utf8'));
  let ratesReply = () => ({ status: 200, body: JSON.stringify(realRates) }), rateHits = 0;
  // an older data file: it has customers and no mileage records, counters or schema
  gh.files.set(DATA_PATH, { content: Buffer.from(sealData({ v: 1, schema: {}, records: { customers: [{ id: 'c1', no: 1001, created: '2026-01-01T00:00:00.000Z', updated: '2026-01-01T00:00:00.000Z', data: { name: 'Jane Doe', email: 'jane@example.com' } }] },
    counters: { customers: 1001 }, settings: {}, deleted: {}, meta: { updated: 1, configUpdated: 0, mig: [] }, vendorCats: {}, secrets: {} })).toString('base64'), sha: 'seed1' });

  const server = http.createServer((req, res) => {
    const f = path.join(ROOT, decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/^\/$/, '/index.html'));
    if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'content-type': { '.html': 'text/html', '.js': 'text/javascript', '.png': 'image/png', '.svg': 'image/svg+xml' }[path.extname(f)] || 'application/octet-stream' }); res.end(fs.readFileSync(f));
  }).listen(0);
  const base = `http://localhost:${server.address().port}/`;
  const vault = makeVault();
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || undefined, args: ['--headless=new'] });
  const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 }, acceptDownloads: true });
  await ctx.clock.setFixedTime(new Date(TODAY + 'T12:00:00'));
  const page = await ctx.newPage();
  const consoleLines = []; page.on('console', m => consoleLines.push(m.text())); page.on('pageerror', e => consoleLines.push('PAGEERROR ' + e.message));
  const cspViolations = []; page.on('console', m => { if (/Content Security Policy/i.test(m.text())) cspViolations.push(m.text()); });
  page.on('dialog', d => d.accept());   // delete asks for a confirmation
  await page.route('**/config.js', r => r.fulfill({ contentType: 'text/javascript', body: 'window.PTB_VAULT = ' + JSON.stringify(vault) + ';' }));
  await page.route('https://api.github.com/**', githubRoute);
  await page.route('https://fonts.googleapis.com/**', r => r.fulfill({ contentType: 'text/css', body: '' }));
  await page.route('**/irs-mileage-rates.json*', r => { rateHits++; const x = ratesReply(); return r.fulfill({ status: x.status, contentType: 'application/json', body: x.body }); });
  const settle = async () => { await page.waitForTimeout(100); await page.waitForFunction(() => document.querySelector('#syncstat')?.dataset.s === 'saved', null, { timeout: 20000 }); };
  const go = async h => { await page.evaluate(x => { location.hash = x; }, h); await page.waitForTimeout(150); };
  const signIn = async () => { await page.fill('input[name=u]', USER); await page.fill('input[name=p]', PASS); await page.click('button[type=submit]'); await page.waitForSelector('#rail a'); await settle(); };
  const trips = () => (storedDb().records.mileage || []).map(r => r.data);
  const trip = async ({ date, cat, miles, purpose, rate, from, to, customer }) => {
    await go('#/list/mileage'); await go('#/new/mileage'); await page.waitForSelector('#recform');   // the same hash would not redraw the form
    await page.fill('#f_date', date); if (cat) await page.selectOption('#f_category', cat);
    await page.fill('#f_purpose', purpose || ''); if (from) await page.fill('#f_from', from); if (to) await page.fill('#f_to', to);
    if (customer) await page.selectOption('#f_customer', customer);
    await page.fill('#f_miles', String(miles)); if (rate !== undefined) await page.fill('#f_rate', String(rate));
    await page.click('#recform button[type=submit]'); await settle();
  };
  const count = () => page.$$eval('#rows tr[data-href]', r => r.length);
  const pick = async (preset) => { await page.selectOption('[data-in=mlf][data-k=preset]', preset); await page.waitForTimeout(120); };

  await step('an older data file with no mileage data signs in and gets the Mileage tab under Expenses', async () => {
    await page.goto(base); await signIn();
    assert.equal(await page.evaluate(() => new Date().toISOString().slice(0, 10)), TODAY, 'the clock is frozen');
    assert.equal(await page.$$eval('#rail a', a => a.map(x => x.textContent.trim()).filter(t => /mileage/i.test(t)).length), 0, 'Mileage is not a top-level sidebar item');
    await go('#/list/expenses');
    const tabs = await page.$$eval('nav.tabs a', a => a.map(x => x.textContent.trim()));
    assert.deepEqual(tabs.slice(0, 6).filter(t => !/Needs review/.test(t)), ['Ledger', 'Scan receipts', 'Other income', 'Mileage', 'Profit & Loss'].filter(t => true).slice(0, 5), JSON.stringify(tabs));
    await page.click('nav.tabs a[href="#/list/mileage"]'); await page.waitForFunction(() => /Mileage/.test(document.querySelector('h1')?.textContent || ''));
    assert.equal(await page.getAttribute('#rail a[aria-current=page]', 'href'), '#/list/expenses', 'the Expenses item stays highlighted');
    assert.match(await page.innerText('#rows'), /No mileage yet/);
  });

  await step('the rates panel shows today\'s IRS rates, and the mid-2026 increase', async () => {
    const t = await page.innerText('.panel');
    assert.match(t, /Business\s+76¢/); assert.match(t, /Medical or moving\s+23\.5¢/); assert.match(t, /Charitable\s+14¢/);
    await page.click('details summary');
    const rows = await page.$$eval('details tbody tr', r => r.map(x => x.textContent.trim().replace(/\s+/g, ' ')));
    assert.ok(rows[0].includes('7/1/2026') && rows[0].includes('76¢'), rows.join(' | ')); assert.ok(rows[1].includes('1/1/2026') && rows[1].includes('72.5¢'));
  });

  await step('the trip form fills the rate from the date and category, works out the deduction, and respects a typed rate', async () => {
    await go('#/new/mileage'); await page.waitForSelector('#recform');
    assert.equal(await page.inputValue('#f_date'), TODAY); assert.equal(await page.inputValue('#f_category'), 'Business');
    assert.equal(await page.inputValue('#f_rate'), '76'); assert.equal(await page.getAttribute('#f_deduction', 'readonly'), '');
    await page.fill('#f_miles', '10'); assert.equal(await page.inputValue('#f_deduction'), '7.60');
    await page.fill('#f_date', '2026-06-30'); assert.equal(await page.inputValue('#f_rate'), '72.5', 'the day before the July increase'); assert.equal(await page.inputValue('#f_deduction'), '7.25');
    await page.fill('#f_date', '2026-07-01'); assert.equal(await page.inputValue('#f_rate'), '76', 'the day the increase took effect');
    await page.selectOption('#f_category', 'Medical or moving'); assert.equal(await page.inputValue('#f_rate'), '23.5');
    await page.selectOption('#f_category', 'Charitable'); assert.equal(await page.inputValue('#f_rate'), '14'); assert.equal(await page.inputValue('#f_deduction'), '1.40');
    await page.fill('#f_rate', '50'); await page.fill('#f_date', '2025-03-01'); assert.equal(await page.inputValue('#f_rate'), '50', 'a rate you typed is not overwritten');
    assert.equal(await page.inputValue('#f_deduction'), '5.00');
    await shot(page, 'mileage-form');
  });

  await step('miles must be more than zero, and a date before every known rate needs a typed rate', async () => {
    await go('#/list/mileage'); await go('#/new/mileage'); await page.waitForSelector('#recform');
    await page.fill('#f_miles', '0'); await page.click('#recform button[type=submit]');
    assert.match(await page.innerText('#toast'), /Miles must be more than zero/); assert.equal(trips().length, 0);
    await page.fill('#f_miles', '12'); await page.fill('#f_date', '2019-05-01'); assert.equal(await page.inputValue('#f_rate'), '');
    await page.click('#recform button[type=submit]'); assert.match(await page.innerText('#toast'), /no IRS rate on file/i); assert.equal(trips().length, 0);
    await page.fill('#f_rate', '58'); await page.click('#recform button[type=submit]'); await settle();
    assert.deepEqual(trips().map(t => [t.date, t.rate, t.deduction]), [['2019-05-01', 58, 6.96]]);
    await go('#/rec/mileage/' + storedDb().records.mileage[0].id); await page.click('[data-act=del-rec]'); await page.waitForTimeout(300);
    await settle(); assert.equal(trips().length, 0);
  });

  const TRIPS = [
    { date: '2026-08-12', cat: 'Business', miles: 10, purpose: 'Zeta customer visit', customer: 'c1' },
    { date: '2026-08-10', cat: 'Business', miles: 20.5, purpose: 'Parts run' },
    { date: '2026-08-05', cat: 'Charitable', miles: 8, purpose: 'Food bank delivery' },
    { date: '2026-07-04', cat: 'Medical or moving', miles: 30, purpose: 'Clinic' },
    { date: '2026-06-30', cat: 'Business', miles: 100, purpose: 'Install job' },
    { date: '2026-05-20', cat: 'Business', miles: 50, purpose: 'Network cabling' },
    { date: '2026-02-13', cat: 'Business', miles: 12, purpose: 'Bank' },
    { date: '2026-02-12', cat: 'Business', miles: 5, purpose: 'Post office' },
    { date: '2025-12-31', cat: 'Business', miles: 40, purpose: 'Year-end pickup' }];

  await step('trips save with the rate that applied on their date, and keep it', async () => {
    for (const t of TRIPS) await trip(t);
    const by = Object.fromEntries(trips().map(t => [t.date, t]));
    assert.equal(trips().length, 9);
    const want = { '2026-08-12': [76, 7.6], '2026-08-10': [76, 15.58], '2026-08-05': [14, 1.12], '2026-07-04': [23.5, 7.05], '2026-06-30': [72.5, 72.5], '2026-05-20': [72.5, 36.25], '2026-02-13': [72.5, 8.7], '2026-02-12': [72.5, 3.63], '2025-12-31': [70, 28] };
    for (const [d, [rate, ded]] of Object.entries(want)) assert.deepEqual([by[d].rate, by[d].deduction], [rate, ded], d);
    assert.equal(typeof by['2026-08-10'].miles, 'number'); assert.equal(by['2026-08-12'].customer, 'c1'); assert.equal(by['2026-08-12'].business, 'Precision Tech Bench');
    const db = storedDb(); assert.equal(db.counters.mileage, 1010, 'ten numbers used: the deleted 2019 trip and nine more'); assert.ok(db.schema.mileage, 'schema was added to the older data file');
    await go('#/list/mileage'); await page.waitForSelector('#rows tr[data-href]');
    await shot(page, 'mileage-list');
  });

  await step('the list shows the rate in cents and the deduction', async () => {
    await go('#/list/mileage'); await pick('all');
    const row = await page.innerText('#rows tr[data-href]:first-child');
    assert.match(row, /8\/12\/2026/); assert.match(row, /Business/); assert.match(row, /76¢/); assert.match(row, /\$7\.60/);
  });

  await step('search by day, week, month, quarter, 6-month block and custom range', async () => {
    const cases = [['all', 9], ['today', 1], ['yesterday', 0], ['week', 2], ['lastweek', 1], ['month', 3], ['lastmonth', 1], ['quarter', 4], ['lastquarter', 2], ['half', 4], ['lasthalf', 4], ['last6', 7], ['ytd', 8], ['lastyear', 1]];
    for (const [p, n] of cases) { await pick(p); assert.equal(await count(), n, `${p} should show ${n} trips`); }
    await pick('quarter'); assert.equal(await page.inputValue('[data-k=from]'), '2026-07-01'); assert.equal(await page.inputValue('[data-k=to]'), '2026-09-30');
    await pick('half'); assert.equal(await page.inputValue('[data-k=from]'), '2026-07-01'); assert.equal(await page.inputValue('[data-k=to]'), '2026-12-31');
    await pick('lasthalf'); assert.equal(await page.inputValue('[data-k=from]'), '2026-01-01'); assert.equal(await page.inputValue('[data-k=to]'), '2026-06-30');
    await pick('last6'); assert.equal(await page.inputValue('[data-k=from]'), '2026-02-13'); assert.equal(await page.inputValue('[data-k=to]'), '2026-08-12');
    await pick('lastweek'); assert.equal(await page.inputValue('[data-k=from]'), '2026-08-03'); assert.equal(await page.inputValue('[data-k=to]'), '2026-08-09');
    // a single day
    await pick('day'); assert.equal(await page.inputValue('[data-k=day]'), TODAY); assert.equal(await count(), 1);
    await page.fill('[data-k=day]', '2026-08-05'); await page.press('[data-k=day]', 'Tab'); await page.waitForTimeout(150);
    assert.equal(await count(), 1); assert.match(await page.innerText('#rows'), /Food bank/);
    await page.fill('[data-k=day]', '2026-08-06'); await page.press('[data-k=day]', 'Tab'); await page.waitForTimeout(150); assert.equal(await count(), 0);
    // a custom range, by typing either end
    await pick('custom'); await page.fill('[data-k=from]', '2026-05-01'); await page.press('[data-k=from]', 'Tab'); await page.waitForTimeout(150);
    await page.fill('[data-k=to]', '2026-06-30'); await page.press('[data-k=to]', 'Tab'); await page.waitForTimeout(150);
    assert.equal(await page.inputValue('[data-k=preset]'), 'custom'); assert.equal(await count(), 2);
    assert.deepEqual(await page.$$eval('#rows tr[data-href] td:nth-child(3)', c => c.map(x => x.textContent)), ['6/30/2026', '5/20/2026']);
    // editing one end of a preset turns it into a custom range that starts from that preset
    await pick('month'); await page.fill('[data-k=from]', '2026-08-11'); await page.press('[data-k=from]', 'Tab'); await page.waitForTimeout(150);
    assert.equal(await page.inputValue('[data-k=preset]'), 'custom'); assert.equal(await page.inputValue('[data-k=to]'), '2026-08-31'); assert.equal(await count(), 1);
  });

  await step('category filter and text search combine with the dates, and totals follow what is shown', async () => {
    await pick('quarter');
    const tot = await page.innerText('#milsum');
    assert.match(tot, /Business\s+2\s+30\.5\s+\$23\.18/); assert.match(tot, /Medical or moving\s+1\s+30\s+\$7\.05/); assert.match(tot, /Charitable\s+1\s+8\s+\$1\.12/);
    assert.match(tot, /All shown\s+4\s+68\.5\s+\$31\.35/);
    assert.match(await page.innerText('#rowsum'), /Showing 4 trips, 68\.5 miles, \$31\.35/);
    await page.selectOption('[data-in=mlf][data-k=cat]', 'Charitable'); await page.waitForTimeout(150); assert.equal(await count(), 1);
    await pick('all'); assert.equal(await count(), 1); await page.selectOption('[data-in=mlf][data-k=cat]', ''); await page.waitForTimeout(150); assert.equal(await count(), 9);
    await page.fill('input[data-in=search]', 'zeta'); await page.waitForTimeout(150); assert.equal(await count(), 1);
    await page.fill('input[data-in=search]', ''); await page.waitForTimeout(150);
    await pick('quarter'); await shot(page, 'mileage-quarter');
  });

  await step('Export CSV follows the filters and ends with totals', async () => {
    await pick('quarter');
    const [dl] = await Promise.all([page.waitForEvent('download'), page.click('[data-act=mil-csv]')]);
    const csv = fs.readFileSync(await dl.path(), 'utf8').replace(/^﻿/, '').trim().split('\r\n');
    assert.match(dl.suggestedFilename(), /^mileage-2026-08-12\.csv$/);
    assert.equal(csv[0], 'Date,Category,Business purpose,From,To,Customer,Business,Miles,Rate (cents per mile),Deduction,Notes,Record');
    assert.equal(csv.length, 1 + 4 + 1, csv.join('\n'));
    assert.deepEqual(csv.slice(1, 5).map(l => l.split(',').slice(0, 2).join(' ')), ['2026-07-04 Medical or moving', '2026-08-05 Charitable', '2026-08-10 Business', '2026-08-12 Business'], 'oldest first');
    assert.match(csv[4], /Jane Doe/); assert.match(csv[4], /,10\.00,76\.00,7\.60,/); assert.equal(csv[5].split(',')[0], 'Total'); assert.equal(csv[5].split(',')[7], '68.50'); assert.equal(csv[5].split(',')[9], '31.35');
  });

  await step('a trip linked to a customer shows on that customer, and editing keeps a typed rate but follows a new date', async () => {
    await go('#/rec/customers/c1'); await page.waitForSelector('#recform');
    assert.match(await page.innerText('.related'), /Mileage[\s\S]*1/); assert.match(await page.innerText('.related'), /Zeta customer visit/);
    const id = storedDb().records.mileage.find(r => r.data.purpose === 'Parts run').id;
    await go('#/rec/mileage/' + id); await page.waitForSelector('#recform');
    assert.equal(await page.inputValue('#f_rate'), '76');
    await page.fill('#f_rate', '60'); await page.click('#recform button[type=submit]'); await settle();
    await go('#/rec/mileage/' + id); await page.waitForSelector('#recform'); assert.equal(await page.inputValue('#f_deduction'), '12.30');
    await page.fill('#f_date', '2026-05-01'); assert.equal(await page.inputValue('#f_rate'), '60', 'a rate that was typed earlier stays');
    await page.fill('#f_rate', '72.5'); await page.click('#recform button[type=submit]'); await settle();
    const t = storedDb().records.mileage.find(r => r.id === id).data; assert.deepEqual([t.date, t.rate, t.deduction], ['2026-05-01', 72.5, 14.86]);
    await go('#/rec/mileage/' + id); await page.waitForSelector('#recform'); await page.fill('#f_date', '2026-08-10'); assert.equal(await page.inputValue('#f_rate'), '76', 'a saved rate that matches the table for its date follows the date');
  });

  await step('the check at sign-in already saved the IRS rates; Check now then finds nothing new and writes nothing', async () => {
    await go('#/list/mileage'); rateHits = 0;
    assert.equal(storedDb().settings.mileageRates.length, realRates.rates.length, 'the automatic check at sign-in saved the rates');
    const puts = gh.puts.length; await page.click('[data-act=mil-rates]'); await page.waitForTimeout(500);
    assert.equal(rateHits, 1); assert.match(await page.innerText('.panel'), /up to date/); assert.equal(gh.puts.length, puts, 'an unchanged check does not write to GitHub');
  });

  await step('a newer IRS rate is picked up for new trips only; old trips keep their rate', async () => {
    const next = { ...realRates, rates: [...realRates.rates, { from: '2027-01-01', business: 80.5, medical: 25, charity: 14 }] };
    ratesReply = () => ({ status: 200, body: JSON.stringify(next) });
    await page.click('[data-act=mil-rates]'); await settle(); await page.waitForTimeout(300);
    assert.equal(storedDb().settings.mileageRates.at(-1).business, 80.5);
    await trip({ date: '2027-01-15', cat: 'Business', miles: 100, purpose: 'January' });
    const jan = trips().find(t => t.date === '2027-01-15'); assert.deepEqual([jan.rate, jan.deduction], [80.5, 80.5]);
    assert.equal(trips().find(t => t.date === '2026-08-12').rate, 76); assert.equal(trips().find(t => t.date === '2026-06-30').rate, 72.5);
    await go('#/list/mileage'); assert.match(await page.innerText('.panel'), /Business\s+76¢/, 'the 2027 rate is not in force yet');
  });

  await step('a missing, broken or nonsense rates file is ignored and the saved rates keep working', async () => {
    const saved = JSON.stringify(storedDb().settings.mileageRates);
    for (const [name, reply, msg] of [['404', { status: 404, body: 'nope' }, /HTTP 404/], ['not JSON', { status: 200, body: '<html>oops' }, /could not be read/], ['no rates', { status: 200, body: '{"rates":[]}' }, /no usable rates/],
      ['bad numbers', { status: 200, body: JSON.stringify({ rates: [{ from: '2028-01-01', business: 9999, medical: -1, charity: 'x' }, { from: 'soon', business: 70, medical: 21, charity: 14 }] }) }, /no usable rates/]]) {
      ratesReply = () => reply; await go('#/list/mileage'); await page.click('[data-act=mil-rates]'); await page.waitForTimeout(500);
      assert.match(await page.innerText('.panel'), msg, name); assert.equal(JSON.stringify(storedDb().settings.mileageRates), saved, name + ' must not change the saved rates');
    }
    await page.waitForFunction(() => document.querySelector('#syncstat')?.dataset.s === 'saved');
  });

  await step('the app checks by itself at sign-in about once a day', async () => {
    ratesReply = () => ({ status: 200, body: JSON.stringify(realRates) });
    const signOut = async () => { await page.click('[data-act=lock]'); await page.waitForSelector('input[name=u]'); };
    await signOut(); rateHits = 0; await signIn(); await page.waitForTimeout(3500);
    assert.equal(rateHits, 0, 'checked less than a day ago, so no new request');
    await ctx.clock.setFixedTime(new Date('2026-08-13T15:00:00')); await signOut(); await signIn(); await page.waitForTimeout(3500);
    assert.equal(rateHits, 1, 'more than a day later it checks again');
    await ctx.clock.setFixedTime(new Date(TODAY + 'T12:00:00'));
    assert.deepEqual(cspViolations, [], 'CSP blocked something: ' + cspViolations.join('; '));
  });

  await step('Business miles are an operating expense on the Profit & Loss report; medical, charitable and other-business miles are not', async () => {
    await trip({ date: '2026-08-11', cat: 'Business', miles: 10, purpose: 'Coffee shop errand' });
    const id = storedDb().records.mileage.find(r => r.data.purpose === 'Coffee shop errand').id;
    await go('#/rec/mileage/' + id); await page.waitForSelector('#recform'); await page.selectOption('#f_business', 'Buzzinga Coffee'); await page.click('#recform button[type=submit]'); await settle();
    const pnl = async (from, to, basis) => {
      await go('#/pnl'); await page.selectOption('[data-in=pnl][data-k=preset]', 'custom');
      await page.fill('[data-in=pnl][data-k=from]', from); await page.press('[data-in=pnl][data-k=from]', 'Tab');
      await page.fill('[data-in=pnl][data-k=to]', to); await page.press('[data-in=pnl][data-k=to]', 'Tab');
      await page.selectOption('[data-in=pnl][data-k=basis]', basis); await page.waitForTimeout(200);
      return page.innerText('#pnlout');
    };
    for (const basis of ['cash', 'accrual']) {
      const t = await pnl('2026-07-01', '2026-09-30', basis);
      // One Business trip in the quarter (10 mi at 76 cents; the 20.5-mile trip was moved to May earlier). The 8 charitable and 30 medical miles and the other business's 10 miles are left out.
      assert.match(t, /Car and truck \(standard mileage\)\s+\$7\.60/, basis + ': ' + t); assert.match(t, /Total operating expenses\s+\$7\.60/); assert.match(t, /Net profit\s+-\$7\.60/);
      assert.match(t, /1 business trip in/);
    }
    await shot(page, 'mileage-pnl');
    // the day before the July increase and a day with only a charitable trip
    const june = await pnl('2026-06-30', '2026-06-30', 'cash'); assert.match(june, /Car and truck \(standard mileage\)\s+\$72\.50/, june);
    const charity = await pnl('2026-08-05', '2026-08-05', 'cash'); assert.ok(!/Car and truck/.test(charity), 'a period with no Business miles has no mileage row: ' + charity);
    // month by month, and the CSV
    await go('#/pnl'); await page.selectOption('[data-in=pnl][data-k=preset]', 'custom');
    await page.fill('[data-in=pnl][data-k=from]', '2026-06-01'); await page.press('[data-in=pnl][data-k=from]', 'Tab');
    await page.fill('[data-in=pnl][data-k=to]', '2026-08-31'); await page.press('[data-in=pnl][data-k=to]', 'Tab');
    await page.check('[data-in=pnl][data-k=monthly]'); await page.waitForTimeout(200);
    const row = (await page.$$eval('#pnlout table tr', r => r.map(x => x.textContent.replace(/\s+/g, ' ').trim()))).find(x => x.startsWith('Car and truck'));
    assert.equal(row.replace(/\s+/g, ''), 'Carandtruck(standardmileage)$72.50$0.00$7.60$80.10', row);
    const [dl] = await Promise.all([page.waitForEvent('download'), page.click('[data-act=pnl-csv]')]);
    assert.match(fs.readFileSync(await dl.path(), 'utf8'), /Car and truck \(standard mileage\)/);
  });

  await step('the privacy button blurs mileage amounts, and nothing broke in the console', async () => {
    await go('#/list/mileage'); await page.click('#privbtn'); await page.waitForTimeout(300);
    assert.ok(await page.$('body.priv'), 'privacy is on');
    assert.ok((await page.$$('#rows .sx')).length > 0, 'dollar amounts in the list are covered');
    await page.click('#privbtn');
    assert.ok(!consoleLines.some(l => /PAGEERROR/.test(l)), consoleLines.filter(l => /PAGEERROR/.test(l)).join('\n'));
  });

  await browser.close(); server.close();
  console.log(failures ? `\n${failures} step(s) failed` : '\nall steps passed');
  process.exit(failures ? 1 : 0);
})();
