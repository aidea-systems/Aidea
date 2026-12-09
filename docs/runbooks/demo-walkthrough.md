# Demo walkthrough: one sale, from the counter to the owner

For whoever presents. About twelve minutes. It was rehearsed end to end in a browser on 2026-12-09 on a database built from zero; the steps below are the ones that run passed.

The story: an owner with several venues sees them side by side; a waiter in one of them rings up a sale on the tablet, and the owner sees it on his own screen seconds later. Everything shown is real: real receipts with numbers, tax and ledger entries, nothing on sample data.

## An hour before

Everything runs on your machine. Two browser windows: the till (the tablet) and the owner's app.

1. In the root `.env`, have `BI_DEV_USER_EMAIL`, `BI_DEV_USER_PASSWORD` and `BI_DEV_STAFF_PIN` set to values you will type in the room. Keep `BI_DEV_AUTH_BYPASS` empty.

2. Start from a clean database, so that the two venues have their eight weeks of history and nothing else. **This wipes the local database.**

   ```bash
   pnpm supabase:reset
   set -a; source .env; set +a
   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/bootstrap-roles.sql
   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/bootstrap-extensions.sql
   pnpm build
   pnpm db:migrate
   pnpm db:seed
   pnpm db:seed:organization     # about five minutes: 56 days of sales at two venues
   ```

   The last command should say "made 56 days of trading" twice, for "Caffe bar Centar" and for "Lobby bar". If it says the register "has receipts already", the database was not clean.

3. `pnpm dev`, then open:
   - the owner's app: http://localhost:5173
   - the till: http://localhost:5174 (narrow the window to a tablet's shape, or use a tablet on the same network)

4. Sign in to both with the email and password from `.env`. The till is in Croatian, the owner's app in English; the names of the till's buttons below are as they stand on screen. On the till choose "Caffe bar Centar", then the register "Šank". Leave the till at the list of names ("Tko je na blagajni?"). The owner's app opens on Portfolio; leave it there.

Do not ring anything up yet. The cafe's Today should read €0 beside last week's figures when you get to it.

## In the room

**0. Portfolio.** "This is what the owner sees when he signs in: all his venues." The group's revenue of the last four weeks against the four before, then a card per venue. Two of them sell through our till, the cafe in town and the bar in the hotel; the hotel, its restaurant and the night club say "No sales recorded" rather than showing invented figures. "Every number here comes from receipts." Click the card of Caffe bar Centar.

**1. The cafe's day.** "This is the cafe this morning." Today shows nothing sold yet, and beside it what the same weekday last week had made by this time of day; the chart shows last week's hours in grey. Point at "AIDEA Till · just now": the figures come from our own till, not from an import.

**2. The tablet.** Tap "Ana (demo)", enter the PIN, "Prijava". "Staff do not have passwords. They tap their name and type a PIN; five wrong tries lock them out for five minutes."

**3. Count the drawer in ("Otvaranje smjene").** Type 5, 0, 00 for 50,00 and tap "Otvori smjenu". "No sale without an open shift. The drawer is counted in and counted out."

**4. A sale.** Espresso twice, Sendvič once: 8,10 €. Pay "Gotovina". The receipt appears with its number, 3577/POSL1/1. "Number 3577: the register has eight weeks behind it. The tax is split by rate, on the receipt, as the law wants."

Say it before he asks: the orange line »OVO NIJE FISKALIZIRANI RAČUN« is there because fiscalization is simulated. The law requires that sentence on anything that is not a fiscalized receipt; the connection to the tax authority is the part still to be built.

**5. Back to the owner's screen. Do not touch it.** Within ten seconds Sales so far goes from €0 to €7 (6,80 without tax), one transaction, three items, and an orange bar appears in this hour. "Nobody pressed refresh."

**6. A mistake, on the tablet.** "The guest paid by card, and it was rung up as cash." "Nova prodaja", "Računi", tap the top receipt, "Storniraj račun", tap "Pogrešan način plaćanja", confirm with "Storniraj ovaj račun". "Nothing is deleted. The first receipt stays, a second one takes it back, with the waiter's name and the reason. Then one tap:" "Naplati ponovno", pay "Kartica".

On the owner's screen the day still shows one sale of €7: the cancellation took one off, the new sale put it back.

**7. Cash out of the drawer.** "Ulaz / izlaz gotovine", "Odnesi gotovinu u sef", 20,00, "Zabilježi", then "Natrag na prodaju". "Every euro that leaves the drawer without a sale is recorded with a name."

**7a. A table (if you want to show table service).** "Stolovi": the cafe's ten tables, all free. Tap "Stol 5", then Točeno pivo twice and Espresso once, "Dodaj na stol": the table now owes 9,40 €. "Nothing is charged yet. The waiter can come back with the next round, or a colleague can from another tablet." Back with "Stolovi": table 5 is coloured and shows its total; "Natrag na prodaju" shows a 1 on the "Stolovi" button. Open the table again and take the espresso off with the ✕: it asks why ("Pogrešan artikl"). "Nothing is deleted. What was taken off a table, by whom and why, stays on record." Then pay with "Kartica": an ordinary receipt for 7,60 €, and the table is free. Pay by card, so that the cash count in the next step stays as written there.

On the owner's screen the day rises by this sale within ten seconds; from here on it no longer shows the one sale of step 6.

**8. Close the shift.** "Zatvori smjenu". The figures show two receipts ("Računi") and one cancellation ("Storna"), three receipts if you served the table, and the 20,00 that went to the safe. Count 30,00 (50 in, the cash sale was cancelled, 20 to the safe) and tap "Zatvori smjenu": "Izbrojeno odgovara očekivanom." If you want to show the control, count 28,00 first: the till says what the drawer should hold and will not close without a note. "Prebroji ponovno" goes back to an empty count; type 30,00.

**9. Menu.** On the owner's app, Menu in the sidebar: the price list with what each product sold in the last four weeks, best seller first. Click a row for one product. "This is the same receipts again, counted by product. Espresso sells most; the sandwich brings in almost twice as much."

**10. The second venue.** Switch to "Lobby bar" at the top left (or click its card on Portfolio). The same two screens, another business: fewer guests, dearer drinks, busiest in the evening. "Adding a venue is switching the till on for it. Nothing was built twice."

**11. The owner's side, once more.** Administration > Organization: the group, its company, its five venues. "A hotel, a restaurant, a night club: the same owner, the same screen. Today two bars are connected; the others say so honestly rather than showing sample figures." Administration > Modules: what is switched on for which venue.

## If he asks

- **Is this the screen design we saw before?** Yes. The owner's app is the frontend that was built on sample data, moving onto the real system piece by piece. Only connected screens are shown.
- **Why does Portfolio show only revenue?** Because revenue is what the system records today. Costs, targets and the result come when purchases and wages reach the ledger; the screens for them exist.
- **Where is the rest: stock, staff, reservations?** Not connected yet. Tables are served from the till (step 7a); guests paying separately and the hotel's booking system are next.
- **Where is the margin on Menu?** It needs recipes and supplier prices, which are not built. The screen shows what sells; what earns comes with recipes.
- **Are the tax rates right?** They are placeholders (25 % and 13 % VAT, 3 % consumption tax on drinks). The real ones are for the accountant to confirm.
- **Can it print?** Not yet.
- **Does it work without internet?** No. That is a decision of its own.
- **Is it hosted?** Not yet; today it runs on this machine.

## If something goes wrong

- **Sign-in is refused.** The password is the one in `.env` at the time of the last `pnpm db:seed:organization`. Run that command again and sign in.
- **The PIN is refused.** The same: the PIN is the one from `.env` when the waiter was created. After a few wrong tries the till says when to try again.
- **The till says the register cannot sell, or lists no venue.** The seed did not finish; run `pnpm db:seed:organization` again and read its last lines.
- **The owner's screen does not move.** It reads every ten seconds while its window is visible; bring the window to the front.
- **Today already shows sales.** Someone rang up a sale before the demo. It still works; the numbers in this script will differ.
- **The waiter at the Lobby bar** is "Ivan (demo)", with the same PIN. The till there is the register "Lobby bar".
