# PTB Bench CRM

A static, installable web app (served from GitHub Pages) for running the repair bench: customers, devices, tickets, estimates, invoices, services, expenses and follow-ups.

Records are encrypted in the browser (AES-256-GCM) and saved to a **private** data repository (`bench-crm-data`). The app signs in with `config.js`, an encrypted vault holding the GitHub token and the data key. `config.js` is never edited by hand or by the scanner; to change the login, use Settings > Security.

Keyboard: `N` new, `/` search, `Ctrl+S` save, `Alt+1`-`Alt+9` sections, `J`/`K` move through lists and the review queue.

## Expenses and the AI receipt scanner

Expenses has four tabs: **Ledger**, **Scan receipts**, **Needs review**, **Profit & Loss**.

**Ledger.** Date, vendor, description, subtotal, sales tax, total, tax category, business (Precision Tech Bench / Buzzinga Coffee), payment method, notes, source PDF and status (Posted / Needs Review). Filter by date range, category, business and status; totals by category (with the Meals 50% rule applied) sit above the table. **Export CSV** and **Totals CSV** give your accountant exactly what is on screen (filters and search included). Text cells that start with `=`, `+`, `-` or `@` are prefixed with an apostrophe so a spreadsheet never runs them as formulas.

**Tax categories** default to IRS Schedule C lines: Advertising, Car and truck, Contract labor, Insurance, Legal and professional, Office expense, Rent or lease, Repairs and maintenance, Supplies, Taxes and licenses, Travel, Meals, Utilities, Software and subscriptions, Parts and inventory (COGS), Other. Edit the list under Expenses > Edit fields > Tax category. They are suggestions only; **your CPA should confirm them.** Settings lets you choose which categories are only 50% deductible (Meals by default) and which count as cost of goods on the Profit & Loss report. Existing data on the old default category list is moved to these categories once, automatically. A list you had customized is left alone.

**Scanner.** Drop one or many PDFs on Scan receipts. Each PDF is sent to the Anthropic Messages API as a base64 document and the reply is validated (code fences stripped, dates, amounts, category and confidence checked) before anything is saved. Multi-page PDFs, scans and PDFs holding several receipts are handled; each receipt becomes its own row. Each file shows its own progress, errors have a Retry button, and rate limits (429), overload and server errors are retried automatically with a visible countdown. Files are scanned one at a time. The limit is 20 MB per PDF.

**Posting rules.** A receipt is posted automatically only when confidence is at least 85%, the vendor, date and total are all present, **and** it is not a possible duplicate, the subtotal plus tax matches the total, the date is not in the future and the PDF was saved. Anything else goes to **Needs review** with the reasons listed, the PDF beside editable fields, and Approve / Save edits / Reject. Needs Review rows are left out of ledger totals and the Profit & Loss report.

**Duplicates** (same vendor, date and total, in any status) are never posted silently: scanned ones go to review with a warning, and manual saves and approvals ask first. Scanning the exact same file twice is caught by its hash before any API call is made.

**Learning.** When you change a row's category, the app remembers vendor -> category (inside the encrypted data) and applies it on later scans. Settings lists what it has learned and lets you forget entries.

**PDF storage.** Each original PDF is encrypted with the same data key and saved as `<data folder>/receipts/<id>.pdf.enc` in the private data repository, linked from its ledger row. Click **View PDF** on a row to decrypt and view it. A file over the size limit is refused with a clear message (the receipt is still saved, for review, without its PDF). Rejecting or deleting a row keeps the PDF file on purpose, since these are tax records; delete the file in GitHub if you want it gone.

**Profit & Loss** counts only Posted expenses for the first business in the list (Precision Tech Bench), because it is built from this shop's invoices.

## Other income (grants, stipends, refunds)

**Expenses > Other income** records money you received that is not a customer invoice, such as the Main Street Program rent stipend. Add each payment yourself with **New income entry**: source, what it is for, date received, type (Grant or stipend, Rebate or refund, Interest, Other), amount, how it was received and a reference number. Nothing is created for you. The list can be searched, filtered by date and exported to CSV.

On the **Profit & Loss** report it appears in its own **Other income** section just below gross profit, apart from sales revenue, on the day it was received (cash or accrual basis). It is added into net profit, and the profit margin is net profit over sales plus other income. The section only shows in periods that have an entry. Whether a payment is income or a rent offset is a tax question: have your CPA confirm it.

## Hide data button

The pill in the very top-right corner of every page (**Hide data** / **Data hidden**, or `Alt+H`) blurs sensitive information when someone else can see the screen: dollar amounts, customer names and companies, email addresses and phone numbers, in lists, forms, reports and the dashboard. Click it again to show everything. The choice is remembered in this browser, including across a lock or reload.

It is a screen privacy cover only. It changes no data, and printing, CSV exports, backups and what is stored in GitHub are not affected. A field you click into is shown while you edit it, and the customer drop-down list shows names while it is open.

## Invoice line categories and the Profit & Loss report

Every invoice line has a **Category**, chosen from a list you control under Settings > Invoice line categories. It starts as **Services: Labor** (the default) and **Parts: Hardware**. A line with no category counts as the first one in the list, so your existing invoices report as Services: Labor until you change a line. Picking a service from your Services list sets the category too (a Parts service becomes Parts: Hardware).

The **Profit & Loss** report now splits revenue by that category (Services: Labor, Parts: Hardware, and so on) above the total. Each invoice's lines are scaled to its subtotal, so the revenue total never changes, and sales tax is still left out. **Cost of goods** still comes from your expenses (the categories ticked under Settings > Profit & Loss), so a part you bought for a customer shows as revenue on the Parts: Hardware line and as a cost of goods expense.

To tie a purchase to the job it was for, use **Billable to invoice** on the expense. It then shows under that invoice's related records. The scanner also reads a category for each invoice line from the PDF, using the same list.

## Invoices and the AI invoice scanner

Invoices has three tabs: **All invoices**, **Scan invoices**, **Needs review**. Use it to bring paid invoices over from QuickBooks Online (or anywhere else) as PDFs. It uses the same Anthropic key, model, PDF storage and review screen as the receipt scanner.

**What gets read.** Customer (bill to), invoice number, date, terms and due date, every line (description, quantity, price, taxable or not), subtotal, sales tax, tax rate, total, amount paid, balance, payment date and method, and the memo. The figures are stored exactly as printed on the PDF; they are only recalculated if you change a line or the tax rate in review.

**Posting rules.** An invoice is posted automatically, with status **Closed**, only when confidence is at least 85%, it shows a customer, date and total, it is fully paid (a PAID stamp or a zero balance), it is not a duplicate, subtotal plus tax equals the total, the lines add up to the subtotal, and it is a real invoice (not a credit memo, estimate or voided invoice). Anything else, including **invoices with a balance still due**, goes to **Needs review** with the reasons listed.

**Customers.** The bill-to name is matched to your customers by email or by name (ignoring case, punctuation and words like LLC or Inc). A match is linked. A name that is only a near match (for example "Jane M Doe" against "Jane Doe") is never guessed: the invoice goes to review so you pick the right customer. A customer that is not in your list is added automatically, but only by an invoice that posts cleanly. In review, leave the customer blank to add the one on the PDF as a new customer when you approve.

**Duplicates** (the same original invoice number, or the same customer, date and total) are never posted silently. Scanning the exact same file twice is caught by its hash before any API call is made.

**What imported invoices do not do.** They never start the automatic follow-up reminders, even if you later edit and save them. Needs Review invoices are left out of the unpaid total, the Profit & Loss report and the dashboard figures until you approve them. Each invoice keeps the original invoice number in **Original invoice number**; the CRM still gives it its own INV number.

**PDF storage.** Each original PDF is encrypted with the same data key and saved as `<data folder>/invoices/<id>.pdf.enc` in the private data repository, linked from the invoice (View PDF). Rejecting a row keeps the PDF file, since these are business records.

**Tips for a big import.** Files are scanned one at a time and every PDF is sent to Anthropic, so a large import takes a while and uses your API credit. A PDF holding many invoices is fine (up to 40 per file; split it if the scanner says it is too big). Start with a small batch to check the results, and keep the monthly spend limit on the key.

## Mileage (IRS standard mileage rates)

**Expenses > Mileage** is a trip log priced at the IRS standard mileage rate. Add each trip with **New trip**: date, category (Business, Medical or moving, Charitable), business purpose, from and to, miles, and optionally the customer. The **rate per mile** (in cents) is filled in from the IRS rate for that date and category, and the deduction is miles times rate. Each trip keeps the rate it was saved with, so a new IRS rate never changes older trips. A date before 2022, or a rate you want to set yourself, can be typed into the rate box; a typed rate is not overwritten when you change the date.

**Search.** Pick **Today, Yesterday, A single day, This week, Last week, This month, Last month, This quarter, Last quarter, This 6-month block** (Jan-Jun or Jul-Dec), **Last 6-month block, Last 6 months, Year to date, Last year** or **Custom range**. The From and To boxes always show the dates being searched, and changing either one turns it into a custom range. The category filter and search box combine with the dates. Totals by category (trips, miles, deduction) sit above the list, and **Export CSV** gives exactly what is on screen, oldest first, with a total row.

Only Business miles are a Schedule C car and truck deduction. Medical and charitable miles are itemized deductions with their own limits, and the standard rate cannot be used with some vehicle choices, so have your CPA confirm how to use this log. **Profit & Loss.** Business trips are an operating expense on the report, in their own row, **Car and truck (standard mileage)**, at the IRS-rate deduction on the date of each trip (cash or accrual basis alike). Only trips for the first business in the list are counted, like other expenses. Medical or moving and Charitable trips are left out, because they are not business expenses. The row is kept apart from any "Car and truck" expenses in your ledger: the IRS does not allow the standard mileage rate and actual vehicle costs (gas, repairs) for the same vehicle, so have your CPA confirm which method you use and remove the other.

**Keeping the IRS rates current.** The IRS has changed the rate in the middle of a year before (it did in July 2026: business 72.5 to 76 cents), so rates are stored by the date they took effect. A browser cannot read irs.gov directly, so a GitHub Action (`.github/workflows/mileage-rates.yml`) runs every Monday, reads the IRS rates table with `scripts/update-mileage-rates.js`, and commits `irs-mileage-rates.json` only when a rate changed. The CRM reads that file about once a day (at sign-in, and every hour it stays open) and whenever you press **Check now** on the Mileage page, and saves any new rates in your encrypted data. If the file is missing, damaged or has nonsense numbers, it is ignored and the saved rates keep working; the script also refuses to write anything if the IRS page stops looking like a rates table, and the Action then shows as failed in GitHub. You can run it by hand from the repository's Actions tab (**Run workflow**). The built-in rates in `app.js` (`IRS_RATES`) are the starting point. `connect-src` in the page's Content Security Policy now also allows `'self'` for this one file.

## Setup

1. Deploy as before (GitHub Pages) and sign in. No change to `config.js` is needed.
2. In the [Anthropic console](https://console.anthropic.com) create an API key just for this app.
3. **Set a low monthly spend limit on that key / workspace** (for example $10-$20) under the console's limits and billing settings. The key lives in a browser, so a spend cap is your safety net.
4. In Bench CRM open **Settings > Receipt scanner (AI)**, paste the key and press Save key. The default model is `claude-sonnet-5-5`; change it in the same section.
5. Pick the business on Scan receipts and drop your PDFs.

### Where the API key lives

- Only inside the AES-256-GCM encrypted data file (`db.secrets`), decrypted after you sign in and held in memory. It is not in `config.js`, not in the page, not in the backup JSON (Export backup leaves it out) and never logged. The settings field shows only the last four characters.
- Erase all data and Restore backup keep the stored key. Use Remove key to delete it. Locking the app clears it from memory.
- Because the key is read in the browser, the request carries `anthropic-dangerous-direct-browser-access: true`. Anyone who can sign in to the CRM can use the key, which is another reason to cap its spend.

### Content Security Policy

`connect-src` now also allows `https://api.anthropic.com` and nothing else new. The PDF viewer needs `frame-src blob:` so the browser can show the decrypted PDF in an iframe; it only allows frames from blob URLs this page created.

## Tests

`tests/mileage.test.js` covers the Mileage tracker: an older data file gaining it, the rate for a date (including the July 2026 change), the trip form, every date search, category and text search, totals, CSV, the rates-file check and its failure cases, and the once-a-day check. `tests/mileage-rates.test.js` tests the IRS page reader offline against a saved copy of the real table. Run them with `node mileage.test.js` and `node mileage-rates.test.js`.

`tests/invoices.test.js` does the same for the invoice scanner: auto-post and review rules, customer matching and creation, duplicates, encrypted PDF storage, no follow-ups, review edits and approval, Profit & Loss, and upgrading an older data file. Run it with `node invoices.test.js`.

`tests/expenses.test.js` drives the real app in Chromium with GitHub and Anthropic both mocked (a stateful fake repository, including 409 conflicts and size rejections, and per-file fake AI replies including a 429 and a fenced reply). It uses a throwaway vault, so `config.js` is untouched. It covers sign-in, key storage, scanning, posting rules, duplicates, learning, review, PDF storage and viewing, ledger filters, CSV export, merge on conflict, and keyboard shortcuts, and writes screenshots to `tests/screenshots/`.

```
cd tests
npm install
python3 make_fixtures.py        # only to rebuild the sample PDFs (needs reportlab and Pillow)
node expenses.test.js           # headless
HEADED=1 xvfb-run -a node expenses.test.js    # headed; needed for the PDF to draw in screenshots
```
