# Demo walkthrough: the owner's group, a sale, and a day at the hotel

For whoever presents. About twenty-five minutes; the group and the sale alone take twelve. It was rehearsed end to end by a headless browser on 2026-12-15 on a database built from zero: every role in a browser of its own, twenty-four steps, all passed. The sale (steps 5 to 12) is the run of 2026-12-09, unchanged.

The story: an owner with several venues sees them side by side, with what needs attention; a waiter in the cafe rings up a sale on the tablet and the owner sees it seconds later; at the hotel the reception checks guests in and out and takes payments, and housekeeping cleans the rooms they leave. Everything shown is real: receipts with numbers, tax and ledger entries, invoices, stays and rooms. Nothing runs on sample data. The figures are eight weeks of history the seed made through the same services a real day uses.

## An hour before

Everything runs on your machine. Four windows: the owner, the reception, a phone-sized window for housekeeping, and the till.

1. In the root `.env`, have `BI_DEV_USER_EMAIL`, `BI_DEV_USER_PASSWORD` and `BI_DEV_STAFF_PIN` set to values you will type in the room. Keep `BI_DEV_AUTH_BYPASS` empty.

2. Start from a clean database, so that the venues have their eight weeks of history and nothing else. **This wipes the local database.**

   ```bash
   pnpm supabase:reset
   set -a; source .env; set +a
   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/bootstrap-roles.sql
   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/bootstrap-extensions.sql
   pnpm build
   pnpm db:migrate
   pnpm db:seed
   pnpm db:seed:organization     # about twenty minutes: 56 days at two bars, 60 days at the hotel
   ```

   Read the last lines. They should say "made 56 days of trading" for "Caffe bar Centar" and for "Lobby bar", "made 330 reservations of the last 60 days" for "Hotel Dunav", that it "entered" about 500 guests, and that the hotel checked out about 300 stays, nearly all "paid at the reception". If it says a register "has receipts already", the database was not clean.

3. `pnpm dev`, then sign in. Every account has the password from `.env`; the addresses are the one in `.env` with a tag after a plus sign (`name+reception@…` for `name@…`):

   | Window | Address | Who | Lands on |
   |---|---|---|---|
   | Owner, http://localhost:5173 | the one in `.env` | owner of the group | Portfolio |
   | Reception, http://localhost:5173 in a private window | `+reception` | front office at Hotel Dunav, linked to the staff member "Marta (demo)" | Front desk |
   | Housekeeping, http://localhost:5173 in another private window, narrowed to a phone | `+housekeeping` | housekeeping at Hotel Dunav, linked to "Jasna (demo)" | My rooms |
   | Till, http://localhost:5174 | `+till` | the tablet's account at Caffe bar Centar | the list of names |

   The till is in Croatian, the web app in English; the till's buttons below are named as they stand on screen. On the till choose the register "Šank" if it asks, and leave it at the list of names ("Tko je na blagajni?").

Do not ring anything up or check anyone in yet. The cafe's Today should read €0 beside last week's figures when you get to it.

## In the room

### The group (owner's window)

**1. Portfolio.** "This is what the owner sees on signing in: every venue, side by side." The group's revenue of the last four weeks against the four before, then a card per venue. Three sell through our system: the cafe in town, the bar in the hotel, and the hotel itself, whose guests' invoices are receipts of the same till. The restaurant and the night club say "No sales recorded" rather than showing invented figures. The hotel's card also shows **occupancy**, about half its room nights in the last four weeks. Each card counts its open exceptions. "Every number here comes from receipts and stays."

**2. The company.** Click the company's name above the cards: the same figures for the company alone, its venues, and who has access to it, by role and place.

**3. Compare.** In the sidebar. One row per venue: revenue and its change; the "Operations" tab has utilization. Only the hotel has one: a cafe's would need guests and time at a table, which nothing records, so it shows "—" rather than an estimate. Click the hotel's row: the drawer has this period beside the one before.

**4. Exceptions.** In the sidebar. "What needs someone's attention now, found in the records: nobody types these in." On the seeded data: stays of the last two weeks that ended with the bill still open, as a company's stay does until it is invoiced. Click it: it opens the Front desk on its "Unpaid" tab. Leave a stay you check in today without its guests until tomorrow, and it is a critical finding here.

### A sale (till and owner)

**5. The cafe's day.** Back on Portfolio, click the card of Caffe bar Centar. "This is the cafe this morning." Today shows nothing sold yet, and beside it what the same weekday last week had made by this time of day; the chart shows last week's hours in grey. Point at "AIDEA Till · just now": the figures come from our own till, not from an import.

**6. The tablet.** Tap "Ana (demo)", enter the PIN, "Prijava". "Staff do not have passwords. They tap their name and type a PIN; five wrong tries lock them out for five minutes."

**7. Count the drawer in ("Otvaranje smjene").** Type 5, 0, 00 for 50,00 and tap "Otvori smjenu". "No sale without an open shift. The drawer is counted in and counted out."

**8. A sale.** Espresso twice, Sendvič once: 8,10 €. Pay "Gotovina". The receipt appears with its number, 3578/POSL1/1. "Number 3578: the register has eight weeks behind it. The tax is split by rate, on the receipt, as the law wants."

Say it before they ask: the orange line »OVO NIJE FISKALIZIRANI RAČUN« is there because fiscalization is simulated. The law requires that sentence on anything that is not a fiscalized receipt; the connection to the tax authority is the part still to be built.

**9. Back to the owner's screen. Do not touch it.** Within ten seconds Sales so far goes from €0 to €7 (6,80 without tax), one transaction, three items, and an orange bar appears in this hour. "Nobody pressed refresh."

**10. A mistake, on the tablet.** "The guest paid by card, and it was rung up as cash." "Nova prodaja", "Računi", tap the top receipt, "Storniraj račun", tap "Pogrešan način plaćanja", confirm with "Storniraj ovaj račun". "Nothing is deleted. The first receipt stays, a second one takes it back, with the waiter's name and the reason. Then one tap:" "Naplati ponovno", pay "Kartica".

On the owner's screen the day still shows one sale of €7: the cancellation took one off, the new sale put it back.

**11. Cash out of the drawer.** "Ulaz / izlaz gotovine", "Odnesi gotovinu u sef", 20,00, "Zabilježi", then "Natrag na prodaju". "Every euro that leaves the drawer without a sale is recorded with a name."

**11a. A table (if there is time).** "Stolovi": the cafe's ten tables, all free. Tap "Stol 5", then Točeno pivo twice and Espresso once, "Dodaj na stol": the table now owes 9,40 €. "Nothing is charged yet. The waiter can come back with the next round, or a colleague can from another tablet." Back with "Stolovi": table 5 is coloured and shows its total; "Natrag na prodaju" shows a 1 on the "Stolovi" button. Open the table again and take the espresso off with the ✕: it asks why ("Pogrešan artikl"). "Nothing is deleted. What was taken off a table, by whom and why, stays on record." Then pay with "Kartica": an ordinary receipt for 7,60 €, and the table is free. Pay by card, so that the cash count in the next step stays as written there.

On the owner's screen the day rises by this sale within ten seconds; from here on it no longer shows the one sale of step 10.

**12. Close the shift.** "Zatvori smjenu". The figures show two receipts ("Računi") and one cancellation ("Storna"), three receipts if you served the table, and the 20,00 that went to the safe. Count 30,00 (50 in, the cash sale was cancelled, 20 to the safe) and tap "Zatvori smjenu": "Izbrojeno odgovara očekivanom." If you want to show the control, count 28,00 first: the till says what the drawer should hold and will not close without a note. "Prebroji ponovno" goes back to an empty count; type 30,00.

### A day at the hotel (reception, housekeeping, owner)

**13. The Front desk** (reception's window). "The receptionist signs in and lands here: arrivals, guests in the house, departures, and what is still to register or to invoice." The receptionist sees no takings and no other venue.

**14. Check-in.** On "Arrivals", "Check in" on a guest due today, then "Check in" in the dialog. The room was assigned when the reservation was made and must be ready; another ready room of the same type can be chosen instead.

**15. The guests.** Open the reservation just checked in and its Guests section: the particulars from an identity document go here, and are reported to eVisitor at once. Every earlier stay of the seed has its guests entered and reported (invented people); this one is on the "To register" tab until you enter them. Say it before they ask: **the eVisitor connection is simulated**, as fiscalization is; the section says so. Each guest's tourist tax follows from their age and any exemption.

**16. Check-out and payment.** On "Departures", "Check out" on a guest due out today. The dialog shows what the stay comes to and takes the payment: "Taken by Marta (demo) (you)", no PIN. "The receptionist's sign-in is linked to a staff record, so the invoice carries that person's name and OIB. A colleague without a sign-in uses 'Someone else' with name and PIN, as at a till." "Take … and check out": the invoice is a receipt of the reception's register, and the stay is closed. The room goes to housekeeping.

**17. The guest bill** (optional). From a guest in the house, "Bill": room nights, tourist tax, extras by department. A charge can be added or taken off with a reason; a paid invoice can be cancelled, which issues the receipt that takes it back.

**18. Housekeeping, the supervisor's board** (owner's window). Hotel Dunav, Housekeeping: rooms by cleaning status. The room just left is "To clean", not assigned. Click it and assign it to "Jasna (demo)".

**19. My rooms** (phone window). Reload: the room is on Jasna's list. Tap it, "Start cleaning", then "Complete room", with a note if the clean found something. "The attendant sees their own rooms and nothing else: no guest names, no board." On the owner's board the room moves to "To inspect"; at the Front desk it is ready.

### Who may do what (owner's window)

**20. Users and roles.** Administration > Users and roles: one person per role in the demo, each with a role at a place: the owner at the group, front office and housekeeping at the hotel, the till device at the cafe. "Every screen and every request asks the role. The receptionist cannot see takings; housekeeping cannot see a guest; the tablet can only sell." A role can be handed out or taken back here, and works from the next request.

**21. The organisation.** Administration > Organization: the group, its company, its five venues. Administration > Modules: what is switched on for which venue. "A hotel, a restaurant, a night club: the same owner, the same screen. Adding a venue is switching modules on for it."

**22. Back to Portfolio.** The cafe's figures include the sale; the hotel's include the check-out you just took.

## If they ask

- **Is this the screen design we saw before?** Yes. The web app is the frontend that was built on sample data, moving onto the real system piece by piece. Only connected screens are shown.
- **Why only revenue on Portfolio?** Because revenue is what the system records today. Costs, targets and the result come when purchases and wages reach the ledger; the screens for them exist.
- **How is occupancy counted?** Room nights stayed out of room nights there were to sell. A room out of order still counts as available, because when it was out of order is not recorded yet.
- **Where do exceptions come from?** From the records, each time the list is read: receipts not delivered for fiscalization, guests not registered, a bill left open, a till shift left open from an earlier day, a drawer that did not count right, a guest who never arrived, a room out of order. Dealing with the record makes the exception go away.
- **Is it fiscalized? Does it report to eVisitor?** Both are simulated. Receipts carry the sentence the law requires on anything that is not fiscalized. The real connections are still to be built.
- **Are the tax rates and the tourist tax right?** They are placeholders. The real ones are for the accountant to confirm.
- **Where are stock, staff rotas, the hotel's revenue screens?** Not connected yet.
- **Can it print? Does it work offline? Is it hosted?** Not yet, to all three.

## If something goes wrong

- **Sign-in is refused.** The password is the one in `.env` at the time of the last `pnpm db:seed:organization`. Run that command again and sign in.
- **The PIN is refused.** The same: the PIN is the one from `.env` when the staff were created. After a few wrong tries the till says when to try again.
- **The till says the register cannot sell, or lists no venue.** The seed did not finish; run `pnpm db:seed:organization` again and read its last lines.
- **The owner's screen does not move.** It reads every ten seconds while its window is visible; bring the window to the front.
- **The receptionist is asked for a name and PIN.** The sign-in is not linked to "Marta (demo)": link it in Users and roles ("Link to staff member"), or take the payment with name and PIN.
- **The payment says the reception's drawer is not counted in.** The seed leaves a shift open at the reception; if someone closed it, open one on the till app at the hotel's register.
- **My rooms is empty.** Nothing is assigned to Jasna yet: do step 18 first.
- **Today already shows sales, or the hotel's numbers differ.** Someone used the system before the demo. It still works; the numbers in this script will differ.
- **The waiter at the Lobby bar** is "Ivan (demo)", with the same PIN.
