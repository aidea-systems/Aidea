# Demo walkthrough: one sale, from the counter to the owner

For whoever presents. About ten minutes. It was rehearsed end to end in a browser on 2026-12-09 on a database built from zero; the steps below are the ones that run passed.

The story: a waiter rings up a sale on the tablet, and the owner, somewhere else, sees it on his own screen seconds later. Everything shown is real: real receipts with numbers, tax and ledger entries, nothing on sample data.

## An hour before

Everything runs on your machine. Two browser windows: the till (the tablet) and the owner's app.

1. In the root `.env`, have `BI_DEV_USER_EMAIL`, `BI_DEV_USER_PASSWORD` and `BI_DEV_STAFF_PIN` set to values you will type in the room. Keep `BI_DEV_AUTH_BYPASS` empty.

2. Start from a clean database, so that the cafe has its three weeks of history and nothing else. **This wipes the local database.**

   ```bash
   pnpm supabase:reset
   set -a; source .env; set +a
   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/bootstrap-roles.sql
   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/bootstrap-extensions.sql
   pnpm build
   pnpm db:migrate
   pnpm db:seed
   pnpm db:seed:organization     # about a minute and a half: 21 days of sales
   ```

   The last command should end with "made 21 days of trading". If it says the register "has receipts already", the database was not clean.

3. `pnpm dev`, then open:
   - the owner's app: http://localhost:5173
   - the till: http://localhost:5174 (narrow the window to a tablet's shape, or use a tablet on the same network)

4. Sign in to both with the email and password from `.env`. On the till choose "Caffe bar Centar", then the register "Šank". Leave the till at the list of names. On the owner's app open "Caffe bar Centar" from the switcher at the top left: this is the Today screen.

Do not ring anything up yet. Today should read €0 beside last week's figures.

## In the room

**1. The owner's screen first.** "This is what the owner of the cafe sees this morning." Today shows nothing sold yet, and beside it what the same weekday last week had made by this time of day; the chart shows last week's hours in grey. Point at "AIDEA Till · just now": the figures come from our own till, not from an import.

**2. The tablet.** Tap "Ana (demo)", enter the PIN. "Staff do not have passwords. They tap their name and type a PIN; five wrong tries lock them out for five minutes."

**3. Count the drawer in.** Type 5, 0, 00 for 50,00 and open the shift. "No sale without an open shift. The drawer is counted in and counted out."

**4. A sale.** Espresso twice, Sendvič once: 8,10 €. Pay Cash. The receipt appears with its number, 1319/POSL1/1. "Number 1319: the register has three weeks behind it. The tax is split by rate, on the receipt, as the law wants."

Say it before he asks: the orange line »OVO NIJE FISKALIZIRANI RAČUN« is there because fiscalization is simulated. The law requires that sentence on anything that is not a fiscalized receipt; the connection to the tax authority is the part still to be built.

**5. Back to the owner's screen. Do not touch it.** Within ten seconds Sales so far goes from €0 to €7 (6,80 without tax), one transaction, three items, and an orange bar appears in this hour. "Nobody pressed refresh."

**6. A mistake, on the tablet.** "The guest paid by card, and it was rung up as cash." New sale, Receipts, tap the top receipt, Cancel receipt, tap "Wrong payment method", confirm. "Nothing is deleted. The first receipt stays, a second one takes it back, with the waiter's name and the reason. Then one tap:" Ring up again, pay Card.

On the owner's screen the day still shows one sale of €7: the cancellation took one off, the new sale put it back.

**7. Cash out of the drawer.** Cash in / out, "Take cash to the safe", 20,00, Record. "Every euro that leaves the drawer without a sale is recorded with a name."

**8. Close the shift.** Close shift. The figures show two sales, one cancellation, the 20,00 that went to the safe. Count 30,00 (50 in, the cash sale was cancelled, 20 to the safe): "The count matches." If you want to show the control, count 28,00 first: the till says what the drawer should hold and will not close without a note.

**9. Menu.** On the owner's app, Menu in the sidebar: the price list with what each product sold in the last four weeks, best seller first. Click a row for one product. "This is the same receipts again, counted by product. Espresso sells most; the sandwich brings in almost twice as much."

**10. The owner's side, once more.** Administration > Organization: the group, its companies, its five venues. "A hotel, a restaurant, a night club: the same owner, the same screen. Today the cafe is connected; the others say so honestly rather than showing sample figures." Administration > Modules: what is switched on for which venue.

## If he asks

- **Is this the screen design we saw before?** Yes. The owner's app is the frontend that was built on sample data, moving onto the real system piece by piece. Only connected screens are shown.
- **Where is the rest: stock, staff, the group overview?** The group overview is next; its figures already exist on the server (every sale is in the ledger per venue).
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
