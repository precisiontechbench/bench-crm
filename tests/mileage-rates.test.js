// Offline test for scripts/update-mileage-rates.js, using a saved copy of the IRS rates table (fixtures/irs-rates-table.html).
//   cd tests && node mileage-rates.test.js
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parse, startOf, check, build } = require('../scripts/update-mileage-rates.js');

const html = fs.readFileSync(path.join(__dirname, 'fixtures', 'irs-rates-table.html'), 'utf8');
const app = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
let failures = 0;
const step = (name, fn) => { try { fn(); console.log('  ok   ' + name); } catch (e) { failures++; console.log('  FAIL ' + name + '\n       ' + String(e.message).split('\n').slice(0, 6).join('\n       ')); } };

step('period text becomes the date a rate took effect', () => {
  for (const [p, d] of [['2026 (July 1 – Dec. 31)', '2026-07-01'], ['2026 (Jan. 1 – June 30)', '2026-01-01'], ['2025', '2025-01-01'], ['7/1/2022-12/31/2022', '2022-07-01'], ['1/1/2022-6/30/2022', '2022-01-01'], ['2018 TCJA', '2018-01-01'], ['2026 (Sept. 1 – Dec. 31)', '2026-09-01']])
    assert.equal(startOf(p), d, p);
  assert.equal(startOf('Source'), null);
});

step('the real IRS table is read by its column names, from 2022 on', () => {
  const r = parse(html);
  assert.equal(r.length, 7); assert.deepEqual(r[0], { from: '2026-07-01', business: 76, medical: 23.5, charity: 14 });
  assert.deepEqual(r.find(x => x.from === '2026-01-01'), { from: '2026-01-01', business: 72.5, medical: 20.5, charity: 14 });
  assert.deepEqual(r.find(x => x.from === '2022-07-01'), { from: '2022-07-01', business: 62.5, medical: 22, charity: 14 });
  check(r, '2026-12-08');
});

step('the app\'s built-in rates are the same as what the IRS page gives', () => {
  const builtIn = eval(app.match(/const IRS_RATES = (\[[\s\S]*?\]);/)[1]);
  assert.deepEqual(builtIn, parse(html).sort((a, b) => a.from.localeCompare(b.from)));
});

step('columns are found by name, so a re-ordered table still reads correctly', () => {
  const swapped = html.replace(/<th[^>]*>Business use<\/th>/, '@@B@@').replace(/<th[^>]*>Charity use<\/th>/, '<th>Business use</th>').replace('@@B@@', '<th>Charity use</th>');
  const r = parse(swapped); assert.equal(r[0].business, 14, 'after swapping only the headers, the first column is read as charity'); assert.equal(r[0].charity, 76);
});

step('build keeps older entries, reports no change when nothing is new, and stamps the date when something is', () => {
  const first = build(html, null, '2026-12-08'); assert.equal(first.changed, true); assert.equal(first.doc.updated, '2026-12-08'); assert.equal(first.doc.rates.length, 7); assert.equal(first.doc.rates[0].from, '2022-01-01');
  const again = build(html, first.doc, '2027-01-05'); assert.equal(again.changed, false); assert.equal(again.doc.updated, '2026-12-08');
  const kept = build(html, { ...first.doc, rates: [{ from: '2021-01-01', business: 56, medical: 16, charity: 14 }, ...first.doc.rates] }, '2027-01-05');
  assert.equal(kept.changed, false, 'an older entry that the page no longer lists stays, and that alone is not a change');
  const raised = build(html.replace('<td>76</td>', '<td>77</td>'), first.doc, '2027-02-01'); assert.equal(raised.changed, true); assert.equal(raised.doc.rates.at(-1).business, 77); assert.equal(raised.doc.updated, '2027-02-01');
});

step('a page that does not look right is refused, so bad rates never reach the CRM', () => {
  assert.throws(() => parse('<html><body><p>Down for maintenance</p></body></html>'), /table was not found/);
  assert.throws(() => parse(html.replace('<td>72.5</td>', '<td>n/a</td>')), /Could not read the rates/);
  assert.throws(() => check(parse(html.replace('<td>76</td>', '<td>760</td>')), '2026-12-08'), /looks wrong/);
  assert.throws(() => check(parse(html).slice(0, 2), '2026-12-08'), /Only 2 rates/);
  assert.throws(() => check(parse(html), '2029-06-01'), /out of date/);
  assert.throws(() => check(parse(html.replace('2026 (July', '2031 (July')), '2026-12-08'), /too far ahead/);
  assert.throws(() => check([...parse(html), { from: '2026-07-01', business: 70, medical: 21, charity: 14 }], '2026-12-08'), /Two rows/);
});

console.log(failures ? `\n${failures} step(s) failed` : '\nall steps passed'); process.exit(failures ? 1 : 0);
