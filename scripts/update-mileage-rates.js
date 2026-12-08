#!/usr/bin/env node
/* Copies the IRS standard mileage rates into irs-mileage-rates.json, which the CRM reads.
 * Run weekly by .github/workflows/mileage-rates.yml. The browser cannot read irs.gov itself.
 *   node scripts/update-mileage-rates.js                   read the live IRS page
 *   node scripts/update-mileage-rates.js --html page.html  read a saved copy (used by the tests)
 * Fails (exit 1) and writes nothing if the page does not look the way it should, so a changed page can never put bad rates in the CRM. */
'use strict';
const fs = require('fs'), path = require('path');
const URL_IRS = 'https://www.irs.gov/tax-professionals/standard-mileage-rates';
const OUT = path.join(__dirname, '..', 'irs-mileage-rates.json');
const MONTHS = {jan:1, feb:2, mar:3, apr:4, may:5, jun:6, jul:7, aug:8, sep:9, oct:10, nov:11, dec:12};

const text = html => html.replace(/<[^>]*>/g, ' ').replace(/&nbsp;|&#160;/g, ' ').replace(/&ndash;|&#8211;/g, '-').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const pad = n => String(n).padStart(2, '0');

// "2026 (July 1 - Dec. 31)", "2025", "7/1/2022-12/31/2022", "2018 TCJA" -> the date the rate took effect
function startOf(period){
  const p = period.replace(/[–—]/g, '-');
  let m = p.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/); if (m) return `${m[3]}-${pad(m[1])}-${pad(m[2])}`;
  m = p.match(/^(\d{4})\s*\(\s*([A-Za-z]+)\.?\s+(\d{1,2})/); if (m && MONTHS[m[2].slice(0, 3).toLowerCase()]) return `${m[1]}-${pad(MONTHS[m[2].slice(0, 3).toLowerCase()])}-${pad(m[3])}`;
  m = p.match(/^(\d{4})\b/); if (m) return `${m[1]}-01-01`;
  return null;
}

function parse(html){
  for (const t of html.match(/<table[\s\S]*?<\/table>/gi) || []){
    const head = [...(t.match(/<th[\s\S]*?<\/th>/gi) || [])].map(text);
    const col = re => head.findIndex(x => re.test(x));
    const c = {period:col(/period/i), business:col(/business/i), charity:col(/charit/i), medical:col(/medical|moving/i)};
    if (Object.values(c).some(i => i < 0)) continue;
    const rates = [];
    for (const tr of t.match(/<tr[\s\S]*?<\/tr>/gi) || []){
      const cells = [...(tr.match(/<td[\s\S]*?<\/td>/gi) || [])].map(text); if (cells.length <= Math.max(...Object.values(c))) continue;
      const from = startOf(cells[c.period]); if (!from || from < '2022-01-01') continue;
      const num = s => { const m = s.match(/^\$?\s*(\d+(?:\.\d+)?)\s*(?:¢|cents)?$/i); return m ? +m[1] : NaN; };
      const r = {from, business:num(cells[c.business]), medical:num(cells[c.medical]), charity:num(cells[c.charity])};
      if (![r.business, r.medical, r.charity].every(Number.isFinite)) throw new Error(`Could not read the rates in the row for "${cells[c.period]}".`);
      rates.push(r);
    }
    if (rates.length) return rates;
  }
  throw new Error('The IRS standard mileage rates table was not found on the page.');
}

function check(rates, now){
  if (rates.length < 3) throw new Error(`Only ${rates.length} rates were found; expected several years of them.`);
  const froms = new Set();
  for (const r of rates){
    if (froms.has(r.from)) throw new Error(`Two rows start on ${r.from}.`); froms.add(r.from);
    if (!(r.business >= 30 && r.business <= 150)) throw new Error(`Business rate ${r.business} for ${r.from} looks wrong.`);
    if (!(r.medical >= 5 && r.medical <= 100) || !(r.charity >= 5 && r.charity <= 100)) throw new Error(`Medical or charity rate for ${r.from} looks wrong.`);
  }
  const newest = rates.map(r => r.from).sort().pop();
  if (newest > `${+now.slice(0, 4) + 1}-12-31`) throw new Error(`The newest rate starts on ${newest}, which is too far ahead.`);
  if (newest < `${+now.slice(0, 4) - 1}-01-01`) throw new Error(`The newest rate on the page starts on ${newest}, which is out of date.`);
}

function build(html, existing, now){
  const found = parse(html); check(found, now);
  const by = new Map((existing && existing.rates || []).map(r => [r.from, r]));   // keeps older entries even if the IRS page drops them
  for (const r of found) by.set(r.from, r);
  const rates = [...by.values()].sort((a, b) => a.from.localeCompare(b.from));
  if (existing && JSON.stringify(existing.rates) === JSON.stringify(rates)) return {changed:false, doc:existing};
  return {changed:true, doc:{source:URL_IRS, updated:now, rates}};
}
module.exports = {parse, startOf, check, build};

if (require.main === module){
  (async () => {
    const i = process.argv.indexOf('--html');
    const html = i > 0 ? fs.readFileSync(process.argv[i + 1], 'utf8')
      : await fetch(URL_IRS, {headers:{'User-Agent':'Mozilla/5.0 (compatible; bench-crm-rate-check)'}}).then(r => { if (!r.ok) throw new Error(`The IRS page answered HTTP ${r.status}.`); return r.text(); });
    let existing = null; try { existing = JSON.parse(fs.readFileSync(OUT, 'utf8')); } catch(e) {}
    const {changed, doc} = build(html, existing, new Date().toISOString().slice(0, 10));
    if (!changed){ console.log('IRS mileage rates are unchanged.'); return; }
    fs.writeFileSync(OUT, JSON.stringify(doc, null, 2) + '\n');
    console.log(`Wrote ${doc.rates.length} IRS mileage rates; newest starts ${doc.rates[doc.rates.length - 1].from}.`);
  })().catch(e => { console.error('Mileage rate update failed: ' + e.message); process.exit(1); });
}
