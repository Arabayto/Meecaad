# Meecaad Integrated Business Management System

One application for the three Meecaad businesses — **Restaurant & Cafe**, **Fuel Station** and **Store** — with one login, one navigation and one owner dashboard that shows what each business sells, spends, owes, is owed and holds, and where money or stock is going missing.

The look and feel (Inter, the green brand tokens, sidebar/topbar shell, cards, panels, tables, modals, toasts, sign-in screen) is reused from the Al-Hayat ERP (`Arabayto/al-hayat-erp-wms`, `web/src/styles/global.css` and its components). That repository was only read; nothing in it was changed.

## Stack

| Part | What |
|---|---|
| Frontend | React 18 + Vite + TypeScript SPA (`src/`), `react-router-dom`, `lucide-react` icons. No other UI libraries. |
| API | **One** Cloudflare Pages Function: `functions/api/[[path]].ts`, with the logic in `server/`. |
| Database | Cloudflare D1 (SQLite), schema in `migrations/`. Reached only through the `DB` binding inside the function — no credentials or tokens in the browser. |
| Hosting | Cloudflare Pages (static `dist/` + the function, same origin). |

```
migrations/0001_init.sql   database schema (tables, constraints, indexes, append-only triggers)
functions/api/[[path]].ts  router: auth, CSRF check, permission check, JSON errors
server/lib.ts              validation, roles/permissions, journal posting, atomic write batch (Tx)
server/auth.ts             sign-in, sessions, users
server/catalog.ts          products, stock adjustments, customers, suppliers, payment methods, tanks, pumps
server/ops.ts              sales, returns, purchases, expenses, debt payments (customers paying, suppliers paid), debts added by hand
server/fuel.ts             shift meter readings, tank dips, fuel reconciliation
server/reports.ts          owner dashboard, alerts, reports, daily closing, audit log
src/pages/*                one page per screen
tests/run.mjs              end-to-end test against the real stack (wrangler + local D1)
```

## How the money is recorded (the important part)

Every financial event writes one **balanced journal entry** (`journal_entries` + `journal_lines`, amounts in integer cents) in the same atomic D1 batch as the business record (sale, purchase, …), its stock movements and its audit row. Every number on the dashboard and in reports is a sum over those saved lines — there are no stored totals that can drift and no hard-coded figures.

The owner never sees accounting jargon; internally the accounts are:

| Account | Meaning |
|---|---|
| `cash` (per business **and** payment method) | Money in the drawer / Zaad / Edahab / any added method |
| `receivable` (per customer) | What a customer owes that business |
| `payable` (per supplier) | What that business owes a supplier |
| `inventory` | Stock at cost |
| `sales`, `cogs` | Revenue, and the cost of the goods sold or used |
| `expense` (with category) | Rent, salaries, electricity, … |
| `stock_loss` | Waste, damage, count corrections, fuel tank variance |
| `cash_diff` | Cash shortages/overages from closings and fuel shifts |
| `transfer`, `owner` | Old transfers between businesses and owner money (no longer possible; kept for history) |

**Profit = sales − cost of goods − expenses − stock losses − cash differences.** Money received is shown separately from profit.

How the common mistakes are avoided:

1. **Credit sale** → sales + customer debt. A later **debt payment** moves debt → cash; it is never a sale (and cannot exceed what is owed).
2. **No transfers.** Money moves only when a customer pays a debt or a supplier is paid. (Older transfers stay in the books, netting to zero.)
3. **Purchases** go to stock (weighted-average cost), not expenses. Cost of goods is recorded when an item is sold (store, stocked drinks) or used (restaurant ingredient usage) or pumped (fuel).
4. **Cancellations and returns** post reversing entries (dated the day they happen) and put stock back; the original record stays, marked cancelled, with who/when/why.
5. **Debts** are always the live sum of the journal, per business and per customer/supplier; statements show every charge and payment with a running balance.
6. **Adjustments** (waste, count corrections, tank dips, cash differences, meter resets, price changes, reopening a day) require a reason and are written to the audit log.
7. **Nothing is deleted.** Database triggers make `journal_entries`, `journal_lines` and `audit_log` append-only.

**Duplicate protection:** the browser sends an `Idempotency-Key` with every save (kept stable until the save succeeds), and the server stores it in the same transaction — a double click or retried request returns the first result instead of saving twice. Receipt numbers are unique per business; stock can never go below zero for shop/kitchen items (a `CHECK` constraint rolls back the whole sale).

## Business modules

- **Restaurant & Cafe** (kept simple) — **one Point of Sale page** for the whole sale: tap the picture menu (a badge shows how many), then either **Pay** at once (Cash / Zaad / Edahab / On credit in one tap; cash given → change; discount and split payment only when needed — the order and its sale are saved together) or **Send to kitchen — pay later**. Unpaid orders sit as chips at the top of the same page: tap one to add or change items and take its payment in the same step (or cancel it with a reason, print its kitchen ticket). After each sale a line offers the receipt or kitchen ticket to print; **today's sales history** (filters, returns, cancellations) is underneath. Table, name and kitchen note are optional; order numbers restart each day; optional table; sales history with returns/cancellations; expenses (paid when recorded); customer debts; dashboard and reports. No stock, kitchen screen, purchases, suppliers, money page or daily closing — profit is sales − expenses (minus any cash found short at shift closings). The owner can move restaurant money from the Owner Admin.
- **Fuel Station** — Dashboard, Sales, Shifts, Inventory, Expenses, Credit Customers, Suppliers, Reports, Users & Roles (owner), Settings (no pumps, fuel types, opening fuel/money, money page or daily closing). Everything reads in **Hargeisa time (UTC+3)**. **Shifts:** every salesman opens **their own shift** (several can be open at once; the shift whose time it is — Morning 06:00–14:00, Evening 14:00–22:00, Night 22:00–06:00 by default, editable in Settings → Shift times — is suggested), records the money collected — **Cash / Zaad / Edahab** (cash can be typed in Shillings at the day's rate) or a **customer debt** (the customer must exist; "+ New" adds one) — and closes the shift when their time finishes. Every sale is in the books as it happens. A manager or the owner can close a forgotten shift and cancel a wrong sale (reason required); the owner does not work shifts. **Inventory (kept by the sales staff, managers and the owner):** any number of items — diesel, petrol, oils, tools — like a normal shop: each has a **cost price** (US dollars per unit; becomes an average as stock comes in at different costs) and a **selling price** (US dollars or Somaliland Shillings), with the margin shown. **Receiving stock** records what it cost and how it was paid — Cash / Zaad / Edahab now, or owed to a supplier (who then appears under Suppliers with what we owe); it is not also an expense. Counts are corrected with a reason (the loss or gain is recorded at cost); every change is logged; low-stock and below-zero alerts. **Salesmen sell by item at that price** — they type a quantity or an amount, the system works out the total (Shilling prices are converted at the day's rate), and stock goes down with the sale and comes back if the sale is cancelled. Each sale also counts what the goods cost, so profit = sales − cost of goods − expenses. Selling is never blocked by stock. Changing a price never changes sales already made. Until the first item exists, a sale can be a plain amount. **Owner view:** the dashboard shows who is working now (live), today's sales vs yesterday, how the money came in, who owes, money held, who sold the most, which shift sells best (per shift averages), what sells and the stock levels, the last 7 days, plain-words insights, and alerts for shifts open past their time. **Shifts page:** every shift with who, when, how long and what was collected (salesmen see only their own). **Reports:** daily reconciliation (per day, with Shillings), per item, per salesman, per shift, compared with the period before; printable. **Expenses** are recorded by sales staff too, choosing the category from a list the manager keeps (Settings → Expense categories). Every business has its own category list (the restaurant and store lists are kept from their Expenses page → *Categories*). **Settings** (manager / owner): the daily USD → SLSH rate (history kept), shift times, expense categories. **Where people are registered:** employees and their roles in *Users & Roles* (owner; in the fuel portal or the owner admin); suppliers under *Suppliers* (fuel portal, store, or owner admin) or straight from "+ New" when receiving stock.
- **Store** — products (added with just **name, cost price, selling price and quantity in stock**; the form shows the profit per item — no barcode, picture or other extra fields), **Bulk upload** (an **Excel .xlsx** file — read in the browser, first sheet, columns found by their headings in any order, a title line above the table skipped — a CSV file, or rows pasted from Excel / Google Sheets; older .xls/.ods files are asked to be saved as .xlsx or CSV first: name, cost price, selling price, quantity, optional category — every row is checked on screen, problems such as a missing name, a name already used or a bad number are shown and skipped, and the rest is saved in parts that are all-or-nothing and safe to retry), **Delete / Restore** (see below), purchase/selling prices, suppliers, purchases, sales, returns, waste, stock counts, customer debts, supplier payments, best sellers, low-stock alerts. **Sales** is laid out like the pharmacy's sales page: Total Sales, Today's Sales, Today's Revenue and Available Products cards; Filters & Search (sale #, customer, phone or item; payment method; paid / debt / cancelled; dates); the Sales Records table (items sold, who sold it, payment badges, DEBT with what is owed) 20 per page, with buttons to print the receipt, view the items, return items and cancel. **New Sale** is always open at the top of the page (no window, no button): it empties after each sale and the cursor goes back to the product box. It has: customer search (or add a new one), *Add Product* — type “rice 2” and press Enter (↑↓ to choose, Esc clears) — the Sale Items table, payment method, the expected amount in Shillings at today's rate, “Customer did not pay (Mark as DEBT)”, and Complete Sale (Ctrl+Enter or F9; Ctrl+Delete removes the last item). **Purchases**: a *New purchase* button at the top opens the purchase form; the purchase history (search, supplier and status filters, totals) is below. **Expenses**: the category is chosen from a list (Salaries, Rent, Electricity, …) that a manager or the owner keeps with the *Categories* button — add, rename, hide. **Reports** (for any date range, compared with the period before): sales, gross profit, expenses, net profit, items sold, given on credit, customers owe, owed to suppliers, stock value, returns and cancellations as cards; how the profit is made (sales − cost of goods − expenses − losses); day by day; best sellers with cost, profit and margin; products not selling (money tied up); low or out of stock; how customers paid; sales by cashier; where the money went; purchases; best customers; who owes us and whom we owe. *All transactions* is a second tab; the report prints.

## Expiry dates (store)

Each store product can have an **expiry date** (Add / Edit product, a column in Bulk upload — 2027-03-31, 31/03/2027 or an Excel date — and a date on each purchase line). The product's date is that of the stock on the shelf: a delivery with an earlier date replaces it, a later one does not (the older stock still expires first), and when the shelf was empty the new delivery's date is used; every delivery keeps its own date. Products & Stock shows *Expired N days ago* / *Expires in N days* (within 30 days) and a button to list only those; the dashboard alerts list them; New Sale shows the warning on the item and before completing (the cashier checks the item; selling is not blocked). **Reports → Expiry** (as of today): an *Expiring stock (at cost)* card, the counts and stock value expired / within 30 days / 31–60 / 61–90 days, every product on the shelf soonest first with its date, quantity, value at cost and at selling price and the days left, and how many products in stock have no date yet.

## Products sold by weight (any product)

Rice, sugar, flour, dates, lentils, xalwad — any store product can be marked **Sold by weight** in Products & Stock (one setting, no special code per product):
- **Selling unit** and its weight (presets: nus-rodol = 250 g, rodol = 500 g, kg = 1 kg, 100 g), the **supplier pack** (e.g. bag of 25 kg → 100 nus-rodol) and the **quick buttons** for the till (default 1, 2, 3, 4).
- **Stock, prices and cost are kept in the selling unit**, so sales, returns, stock counts, cost of goods, profit and the books work exactly as for any product. Selling price is per unit (the per-kg price is shown).
- **Buying:** a new product takes *bags in stock* and *cost of one bag* ($33 a 25 kg bag → $0.33 per nus-rodol); Purchases take the number of bags and their cost — stock goes up by bags × units per bag and the average cost per unit is kept; the purchase reads “3 bag Rice (300 nus-rodol)”.
- **Selling (New Sale):** the line shows 1× 250 g · 2× 500 g · 3× 750 g · 4× 1 kg (the product's quick buttons) and a box for any other amount (e.g. 1.5); the subtotal, the weight, the total weight of the sale, the receipt (“3 nus-rodol (750 g) × $0.40”) and the sales records follow; stock goes down by the units sold.
- **From a sale, one tap:** a product not yet sold by weight shows **⚖ Sell by weight** under its name in New Sale (for those who keep the products). One tap sets 1 nus-rodol = 250 g and a bag of 25 kg (or the kg in the name, e.g. “Rice 50kg”), turns the stock from bags into nus-rodol and the price per nus-rodol from the bag price (same value), and the 1×–4× buttons appear in the same sale. A line says what it did, with **Change** (the full settings) and **Undo** (back to whole bags, same value).
- **Switching a product that has stock:** the form asks what that stock is — packs (43 bags → 4,300 nus-rodol, cost per bag ÷ 100 per unit, the same value; recorded in Stock history, no money moves) or already selling units (nothing changes) — and reminds that the selling price is now per unit.
- Settings can be changed or removed later; nothing already sold changes.
- The store Sales page and its New Sale window use the system's own colours (Meecaad green), in the pharmacy's layout.

## Several prices per product: retail, half sack, sack (store)

On the product form, tick **Has retail (several prices)**: give the small unit (nus-rodol = 250 g) and the whole pack (sack, 50 kg), then fill **only the prices you sell** — each one set on its own, never worked out from another:
- **Retail** — per small unit. At the till: 1× (250 g), 2× (500 g), 3× (750 g), and a **kg** box (1 kg, 2 kg, 5 kg … at the 1 kg price).
- **Half sack** — its own price.
- **Wholesale (whole sack)** — its own price.

A price left empty means the product is not sold that way (e.g. sugar with retail and sack only has no half sack). On the sale line everything is one row of buttons: `1× 2× 3× [kg] ½ sack 1 sack`, with − / + for how many half sacks or sacks. Stock goes down by the weight sold; the receipt shows e.g. "2 half sack (50 kg) × $16". Products set up before keep working (a whole pack at the retail price × pack size) until their prices are filled in.

## Sold as one item: piece, offer, carton (store)

For goods sold by the piece (coca-cola, soap, oil…), tick **Sold as one item (several prices)** — the same form as the sacked products: what one item is (pcs), the **offer** size (e.g. 6) and the **wholesale pack** and its size (carton of 24), then fill only the prices you sell, each set on its own:
- **Retail** — one piece ($1): 1 = $1, 2 = $2, 4 = $4.
- **Offer** — e.g. 6 for $5. An offer, not a discount: the sale shows $5 and stock goes down by 6.
- **Wholesale** — e.g. a carton of 24 for $20.

At the till the line has one row of buttons — `1 pcs $1` `Offer 6 $5` `1 carton (24) $20` — and − / + for how many. The receipt shows e.g. "2 × offer (12 pcs) × $5.00".

## Unfinished sale kept (store)

Items, quantities, discounts, the customer and the payment method of a sale not yet completed are kept on that device: going to another page (or refreshing) and coming back brings the sale back. Completing or *Clear* empties it. The **kg** box works out the price while you type. The store's **Daily Closing** page was removed — the day's money is checked in **Xisaab Xidh**.

## Wholesale, retail and discounts (store)

- **Wholesale price** (next to *Sold by weight* on the product form): the product is sold only in whole units — a full haaf, sack or kartoon (1, 2, 3 …). No nus-nus, rubuc, nus-rodol, half units or decimals: the till takes whole numbers only and the server refuses anything else (returns too). A wholesale product is not sold by weight; ticking it on a product sold by weight turns its stock and price back into whole packs (same value).
- **Retail rice (sold by weight with a pack)**: typing “rice 1” adds **1 haaf** (25 kg, priced from the nus-rodol price); the line has a *haaf / nus-rodol* switch. “rice 1x” adds 1 nus-rodol, “rice 4x4” adds 16; the 1× 2× 3× 4× buttons and “4x4” in the quantity box work too.
- **Discounts**: each sale line and the whole sale take a discount as a dollar amount ($2 off). The line total is after its discount; the sale discount comes off the subtotal; returns, profit and reports use what was actually paid. The receipt shows each discount (with its %), the subtotal, what the customer saved, and whether each line — and the sale — was **Wholesale** or **Retail**.

## Profit tracking and Xisaab Xidh (every business on its own)

Each portal — store, restaurant, fuel station — has its own two pages, and each shows **only that business** (the owner admin keeps the combined view).
- **Profit Tracking** (owner / manager) — the pharmacy's page and colours: Today / Week / Month / Year / Custom; Total Revenue (purple), Total Cost (amber), Expenses (orange), Net Profit (green when profitable, red at a loss, grey at break-even), Profit Margin (teal) and, when there are any, Losses (red: stock lost, cash short); the profit trend chart (at least 7 days: revenue, cost, losses, profit) and the top profitable items with units sold, profit, margin and any loss from selling below cost.
- **Xisaab Xidhka Maanta** (owner / manager; in the store also whoever closes the day) — the pharmacy's layout: one day at a time. Money received (sales paid + debts collected), sales (number, on credit), money paid out (expenses, suppliers), net money of the day; per payment method what came in, went out and the net (tap one to filter); every transaction with time, who, type, what, customer/supplier, in/out and how it was paid; filter by source and payment method; printable. Counting the drawer and locking the day stays on the closing pages (store Daily Closing, restaurant shift closings, fuel shifts).
- **Sales — store only:** the pharmacy's sales page (see Store above). Profit per item and per period is on Profit Tracking; cashiers do not see cost or profit.

All of it is read from the same journal as the rest of the system, so it always agrees with Reports and the closings.

## Customer debts (store, restaurant, fuel station)

Each business's **Customers & debts** page (fuel: Credit Customers) lists who owes what, with the last credit and last payment.

- **Debt from a sale:** a sale marked *debt* / *on credit* (store, restaurant) or a fuel sale given as a customer debt.
- **Debt added by hand:** *Add debt* on a customer (amount, date, what for), or *Already owes* when adding a new customer, for an old debt from the notebook or goods given outside the till. In the books it is the customer's debt against the owner's opening balance: no money leaves the till, and it is not a sale or profit. Whoever sells in that business can add one (the fuel staff at the fuel station). A debt added by mistake is cancelled from the customer's statement (*Cancel debt*, manager or owner, reason required), but only while it is still owed: cancel the payment first.
- **Payments:** *Receive payment* takes any amount up to what is owed (*All* / *Half* buttons; it shows what will still be owed), in Cash / Zaad / Edahab. A wrong payment is cancelled from the statement.
- **Statement:** every debt and payment with the running balance, printable. A customer who still owes cannot be deleted.
- **Bulk upload customers** (every business, *Bulk upload* on the Customers page): an Excel (.xlsx) or CSV file, or rows pasted from Excel / Google Sheets — name, phone, already owes, notes (only the name is needed; columns found by their headings, a title line skipped). Every row is checked on screen (no name, already in your customers — same name and phone —, in the file twice, amount not a number) and only the good rows are saved, in all-or-nothing parts that are safe to retry. *Already owes* is added as an old debt (not a sale).

### Two currencies: dollars (USD) and Shillings (SLSH)

A customer can owe dollars and Shillings at the same time (e.g. $103 and 15,000 SLSH). The two are **two separate debts**: never converted with the rate, never added into one total.

- **Where Shilling debts come from:** *Add debt* → *Shillings (SLSH)*, *Already owes in SLSH* when adding a customer, or the *owes slsh* column in the bulk upload. Sales (and their credit) stay in dollars.
- **Paying:** *Receive payment* → choose *Dollars* or *Shillings*; each is paid in parts or in full, never more than owed in that currency.
- **Everywhere both are shown apart:** the customer list (Owes USD / Owes SLSH), the cards on the Customers page, the customer's *Account* (both balances and both lists, each with its own running balance; wrong Shilling entries are cancelled there), dashboards, Reports, the owner overview, and Xisaab Xidh (Shillings collected and added that day, in their own section).
- **In the books:** dollar debts are in the journal as always. Shilling debts are their own ledger (`slsh_entries`) and are not part of the dollar books, sales or profit. A customer who owes either cannot be deleted.
- **Exchange rate per business:** each business sets its own *1 USD = ? SLSH* in its **Settings** (store, restaurant and fuel station), with history. It is used for prices and cash typed in Shillings, never to convert debts.

## Deleting things (products, customers, suppliers)

The books never lose a record, so Delete is safe by design:
- **Never used** (no sale, purchase, stock or money record) → removed completely.
- **Used** → marked *deleted*: gone from the lists, the till and every picker, but past sales, purchases, statements and reports keep it by name. It can be brought back from **Deleted** (Products → Deleted tab; Customers / Suppliers → "Deleted …").
- **A product with stock left** asks what happened to it: *Added by mistake* undoes opening stock that was never sold or bought (no loss), or *It is gone* writes it off as a stock loss (reason required). A product in an open restaurant order cannot be deleted until that order is paid or changed.
- **A customer who still owes, or a supplier we still owe**, cannot be deleted until it is paid.
- Two products in one business cannot have the same name. Every delete and restore is in the audit log.

## Roles: Super Admin, Branch Admin, Sales

- **Super Admin** — the owner: every business, the owner admin, all users, settings, payment methods, clean start.
- **Branch Admin** — the admin of one business (restaurant, store or fuel station): runs it (sales, expenses, cancellations, products / menu, purchases, reports, settings) and its sales team in *Users & Roles*: sees only that business's Sales people, adds them with the Sales role only, never touches owners, other admins or other businesses.
- **Sales** — sells and takes payments, records small expenses, keeps the stock (fuel station: pump sales and shifts). The old Cashier and Staff roles are both Sales now.

## Categories, menu import, gas inventory, dashboards and reports

- **Categories first**: Products and Menu have a *Categories* button (add, rename, hide); the product and menu forms choose a category from that list. The server refuses a category that is not registered; renaming moves the products with it.
- **Restaurant menu**: *Bulk menu import* (Excel, CSV or pasted rows: name, category, price) and *Load the common menu* — 80 common items (breakfast, rice / pasta / meat as Nafar and Haaf plates, the tea menu, sambuus, sandwiches, fresh juices such as Liin cambe, Avocado and Saytuun, soft drinks, sweets) to check the prices of and add in one go.
- **Gas inventory** (fuel station → Inventory): one card per fuel type with its price, litres in stock, value and 30-day sales, each with its own *Change price · Receive · Count · History*; the dashboard lists the fuel types with price and stock.
- **Newest first**: a product picked in a sale (store) or an order (restaurant) goes to the top of the list.
- **Dashboard** in four parts: how the business is doing (sales, cost of goods, expenses, profit), money now (held per method, received today, who owes, stock), needs attention, compared with before.
- **Reports** in tabs: *Summary · Sales · Stock · Money & debts · All transactions* (store); the restaurant, fuel station and owner admin the same way. *All transactions* is in plain words: money in, money out, other (no cash), with totals; the debit / credit view is folded away for the accountant.
- **Tablets and iPads**: the menu becomes a drawer on portrait iPads; buttons and boxes are finger-sized; sale lines stack on tablets.

## Users, roles and security

- **Users & Roles** (owner only; in the Owner Admin and the restaurant portal): one account per person with a role in each business; search and filter by business, role and status; last sign-in and devices signed in; sign a person out on every device (e.g. a lost phone); unlock an account; a table of what each role can do; sign-in history (successful and failed attempts, with address).
- **Passwords:** at least 8 characters with letters and numbers, not the username, not a well-known password; stored with PBKDF2-SHA256. Changing a password signs out every other device.
- **Sign-in protection:** 5 wrong passwords lock an account for 15 minutes; 20 failures from one address in 15 minutes block that address for 15 minutes (even across usernames). Sign-ins are written to the audit log.
- **Sessions:** random token in an HttpOnly, Secure, SameSite=Strict cookie (only its hash is stored); ends after 12 hours unused and after 7 days at most. Changing someone's role, password or blocking them signs them out.
- **Requests:** changes must come from the app's own page (header + same-origin check), only GET/POST/PATCH, size-limited, strict JSON. Every permission is checked on the server; the screens only hide what cannot be used.
- **Browser headers:** strict Content-Security-Policy, HSTS, no framing, no referrer, no sniffing, cross-origin isolation; search engines are told not to index the site.
- There is always at least one active owner. Records are never deleted: the journal and audit log are append-only.
- **Who did what:** lists show who recorded each entry (sales, expenses, orders, closings), and can be searched and filtered by person, status, category and payment method.

## Owner admin (all businesses together)

Kept short on purpose. **Overview:** one card per business with **Sales, Spent and Profit** (Today / This week / This month, with the change against the period before; tap a card to open that business), then the three totals, a few lines in plain words (which business brings the most, who is losing money, what customers owe), the top things that need attention, and a small money-position box. **Reports:** summary cards for the period (sales, spent, profit, number of sales, compared with the period before) and the money position now (customers owe, we owe suppliers, stock value), a card per business, best sellers, by business, where the money went (expenses by kind), how customers paid, and day by day; "All transactions" is a second tab. *Spent* = cost of goods + expenses + losses and cash shortages; *Profit* = Sales − Spent. There is no Money page and no transfers anywhere: money moves only when a customer pays a debt or a supplier is paid (from Customers / Suppliers; a wrong payment is cancelled from the person's statement). Transfers between businesses and owner money in/out were removed; any made before stay in the books and can be seen.

## Owner dashboard, closing, alerts

- Switch **All Businesses / Restaurant & Cafe / Fuel Station / Store**; **Today / This week / This month**, each compared with yesterday / the same days last week / the same days last month. Combined figures are always shown next to each business's own figures.
- Sales, cost of goods, expenses, losses, estimated profit, money available (per business × payment method), customers owe us, we owe suppliers, stock value, money received/paid today, recent activity, and alerts: out-of-stock/low stock, low or negative tanks, fuel missing in dips, fuel shift shortages, meter gaps, cash shortages at closing, days not closed, overdue debts (no payment for 30 days), negative money balances.
- **Restaurant shift closing (xisaab xidh)** — every person who takes money closes their own shift: everything they did since their last closing (no fixed hours). Per payment method (Cash, Zaad, Edahab) the system shows sales, debts collected and expenses paid from the drawer, so the **expected** amount; the person enters what they **have** (optional: change money that was already in the drawer). Any difference needs an explanation, is booked as a cash difference under their name, and appears in alerts. The money is handed to a named owner/manager, unpaid orders are handed over to the next shift, and a slip can be printed. Someone who still has an unclosed shift started on an earlier day cannot take payments or pay expenses until they close it (taking orders still works). Owner/manager see **Closings**: all shifts (reopen the latest with a reason), who has not closed yet, per-day and per-cashier totals (short/over). The owner can **close a finished month or year**: nothing dated in it can be added, changed or cancelled until reopened with a reason (all shifts with money in it must be closed first).
- **Daily closing** (store): the day at a glance — sales, given on credit, expenses, purchases, profit of the day, top items and expenses — then one card per money account (Cash, Zaad, Edahab): *start of the day*, *+ came in*, *− went out* (each with what it was), *= should have*, and the amount counted, marked **Matches / Short / Over**; a total line, then **difference** (explanation required). The difference is posted as a cash difference so the books match the real money — it is never hidden. Closed days are locked; only the owner/manager can reopen the latest day, with a reason, which reverses the difference.

## Portals and roles

Three independent business portals plus an owner area. Each has its own sign-in page, sidebar, dashboard and navigation; there is no business switcher.

| Address | For |
|---|---|
| `/restaurant` | Restaurant & Cafe: point of sale (orders, payment and sales history on one page), close my shift, menu, expenses, customers, closings, reports |
| `/store` | Store: point of sale, products & stock, purchases |
| `/fuel` | Fuel Station: pumps & shifts, tanks, deliveries, fuel prices |
| `/admin` | Owner only: all businesses together, users & roles, settings, audit log |
| `/` | Choose a portal (one portal → straight in) |

A person has one account and a **role in each business** they work in:

| Role | Restaurant / Store | Fuel Station |
|---|---|---|
| Manager | Everything for that business except users | Same, with pump shifts instead of a till |
| Cashier | Sell, collect debts, close the day (restaurant: take orders and payments, pay small expenses, close own shift) | Record pump shifts, collect debts, close the day |
| Staff | Sell, record stock usage/waste (restaurant: take orders and payments) | Pump readings and tank dips |
| Owner | Everything, every business, the owner admin | |

Customers and suppliers belong to the business(es) they are linked to. The server enforces every business boundary and permission; the screens only hide what cannot be used. Audit findings, changes and the data migration are in [docs/BUSINESS_SEPARATION.md](docs/BUSINESS_SEPARATION.md).

## Run locally

```bash
npm install
```

```bash
npm run db:migrate:local
```

```bash
npm run build && npm run pages:dev
```

Open http://localhost:8788 — the first visit asks you to create the owner account. For hot-reload UI work run `npm run dev` in a second terminal (Vite proxies `/api` to port 8788).

## Tests

```bash
npm test
```

Starts `wrangler pages dev` on a fresh local D1 and walks through the real workflows, checking every figure against hand-calculated values: first-run setup and auth guards, cash sale with idempotent retry, split mobile payment, credit sale + debt collection, purchase on part credit (average cost), supplier payment, expense, return, cancelled sale, oversell rejection, restaurant usage/waste, fuel tank/pump/delivery/shift shortage/dip/reconciliation, inter-business transfer, daily closing with difference + lock + reopen, restaurant shift closing (explanation, hand-over, reopen, earlier-day block, month/year lock), consolidated dashboard (all = sum of businesses), cashier permissions, and database integrity (every entry balances, stock = movements, inventory ledger = stock value, transfers net to zero, journal append-only).

## Deploy to Cloudflare (first time)

**No computer?** Follow [docs/SETUP_FROM_PHONE.md](docs/SETUP_FROM_PHONE.md). It does everything in the Cloudflare and GitHub websites and includes a 10-minute test.

The app creates its database tables itself on the first request (`server/migrate.ts`). It records them in wrangler's `d1_migrations` table, so step 2 below is optional.

This is a new, separate Pages project and D1 database; it does not touch the Al-Hayat deployment or its PostgreSQL data.

1. Create the database and copy the printed `database_id` into `wrangler.toml`:
   ```bash
   npx wrangler d1 create meecaad
   ```
2. (Optional) Apply the schema ahead of time:
   ```bash
   npm run db:migrate:remote
   ```
3. Create the Pages project once, then deploy:
   ```bash
   npx wrangler pages project create meecaad --production-branch main
   ```
   ```bash
   npm run deploy
   ```
4. Open the site and create the owner account. Then add employees, products, tanks/pumps, and opening cash ("Money & Accounts → Owner adds money").

The D1 binding is declared in `wrangler.toml` (`binding = "DB"`); Pages picks it up on deploy. If you connect the repo through the Cloudflare dashboard instead, use build command `npm run build`, output `dist`, and add the D1 binding `DB` → `meecaad` in the project settings.

## Database changes (migrations)

- Never edit an applied migration. Add a new file `migrations/0002_<what>.sql` — the build embeds it (`scripts/embed-migrations.mjs`). The app applies it on the next request, or you can run `npm run db:migrate:remote`. Both record it in `d1_migrations`.
- Take a backup first (below). Migrations must only add or alter — never drop tables holding financial data.

## Clean start before real use (one time)

`scripts/wipe-test-data.sql` removes all test activity in every business — products and stock, sales, returns, orders, purchases, expenses, debt payments, customers, suppliers, the books and their summaries, closings and month locks, the fuel station's shifts/sales/inventory/tanks, profit summaries and the audit log — and keeps the setup: users and roles, businesses, payment methods, settings, expense categories, restaurant tables and exchange rates. The journal and audit log are append-only again afterwards, and the new audit log's first line records the clean start. Run it once, from the project folder:

```bash
npx wrangler d1 time-travel info meecaad
npx wrangler d1 execute meecaad --remote --file=scripts/wipe-test-data.sql
```

The first command shows the database's current restore point (in case it is ever needed). The script is tested end to end in `npm test` (the last group).

**Without the Cloudflare dashboard:** Owner Admin → Settings → **Clean start → Delete all test data** runs the very same statements (embedded from the script at build time) in one transaction, after the owner's password and typing DELETE. It works once: afterwards the card disappears and the server refuses it, so real data can never be wiped this way.

## Backup and recovery

- **Point-in-time recovery (built into D1):** D1 Time Travel keeps 7 days of history on the free plan and 30 days on Workers Paid ($5/month).
  ```bash
  npx wrangler d1 time-travel info meecaad
  ```
  ```bash
  npx wrangler d1 time-travel restore meecaad --timestamp=2026-10-30T18:00:00Z
  ```
  A restore replaces the current database with the state at that time (it prints a bookmark so the restore itself can be undone).
- **Full SQL export** (do this before every migration and regularly, e.g. weekly, and keep copies off Cloudflare):
  ```bash
  npm run db:backup
  ```
  writes `backups/meecaad-<date>.sql` (git-ignored).
- **Restore an export into a new database** (safe test of a backup, or disaster recovery):
  ```bash
  npx wrangler d1 create meecaad-restore
  ```
  ```bash
  npx wrangler d1 execute meecaad-restore --remote --file=backups/meecaad-YYYYMMDD-HHMMSS.sql
  ```
  then point the `DB` binding at it.

## Costs and limits

Everything runs on Cloudflare's free plan. Cloudflare bills D1 by **rows read**: the free plan allows 5 million per day.

Screens never re-add the whole history. Two summary tables are updated in the same atomic save as every money record (`migrations/0002_summaries.sql`), and the tests check they always equal the full journal:
- `account_balances`: current balance of every money account, customer and supplier.
- `daily_totals`: per business, day and kind of transaction.

All list screens read through indexes, limited to the dates they show.

Measured with `npm run test:volume`, which simulates a year of activity: ~33,000 sales, 106,000 money records, 730 fuel shifts and daily closings. Rows read per screen visit:

| Screen | Rows read |
|---|---:|
| Owner dashboard (all businesses) | ~3,500 (was ~288,000 before the summary tables) |
| Sell (till) | ~500 |
| Daily closing | ~3,300 |
| Stock & products (incl. sold in 30 days) | ~8,200 |
| Reports for a month | ~22,000 (depends on the date range, not on total history) |
| Saving a sale | ~26 |

At these rates, even hundreds of screen visits a day stay far below the free limit. `npm run test:volume` fails if any screen goes over 30,000 rows, so a slow query can't slip back in. Every API response carries an `X-Rows-Read` header, and requests over 50,000 rows are logged in Cloudflare (Workers & Pages → meecaad → Logs).

Still worth checking monthly: **D1 → meecaad → Metrics → Rows read**. If the limit is ever reached, the API stops working until midnight UTC. **Workers Paid ($5/month)** raises the limits far beyond this workload and gives 30 days of Time Travel instead of 7.

## Security notes

- Passwords: PBKDF2-SHA256 (100k iterations, per-user salt). 5 wrong attempts lock the account for 15 minutes.
- Sessions: random token in an `HttpOnly; SameSite=Strict; Secure` cookie; only its SHA-256 is stored. Changing a user's password, role or disabling them ends their sessions.
- CSRF: every non-GET request must carry `X-Requested-With: meecaad` (cross-site pages cannot set it).
- Strict Content-Security-Policy and security headers in `public/_headers`; the API is never cached.

## WhatsApp debt reminders

On **Customers & Debts** (store, restaurant, fuel station) each customer who owes has a green **WhatsApp** button, and **WhatsApp reminders** lists everyone who owes (those not reminded for the longest first). WhatsApp opens (wa.me) with the message ready, showing what is owed in dollars and Shillings; staff press send in WhatsApp. Numbers typed locally (063 4123456) get the country code 252 added. Each reminder is recorded (who, when, what was owed) and the list shows "Reminded 3 days ago". A reminder never changes a balance. The message wording is in **Settings** per business (Branch Admin / owner); `{name}`, `{amount}`, `{usd}`, `{slsh}` and `{business}` are filled in.
