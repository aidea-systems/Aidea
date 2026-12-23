# Demo walkthrough: the owner's group, a cafe, a restaurant and a hotel

For whoever presents. About forty-five minutes; the group and the sale alone take twelve, and the steps marked optional can be dropped. The demo is the three kinds of venue the first version is for: a hotel, a restaurant and a cafe or bar.

**For someone from a hotel's reception**, show the hotel alone: step 16, then the shift at the reception as it runs (17, R1, 18, R2, R3, R4, 20, R5). About twenty minutes, with no till and no group. The windows for it are the owner's, the reception's and the two phone-sized ones.

How it was checked: on 2026-12-17 all 28 steps were rehearsed end to end by a headless browser on a database seeded from zero: the owner, the till's tablet, the receptionist and the housekeeper, each in a browser of their own, in the order written here. Every step passed. On 2026-12-21 the hotel, the reception's shift and the roles were rehearsed again on a database seeded from zero that morning, with the technician as a fifth person: steps 16 to 28 passed on it as seeded, and R1 to R5 passed after the seed had been run on it again, with two things the first tries found put right (the seed now always leaves the front office a note to read and the housekeeper a room to clean). Later that day, with step R2a added, steps 16 to 28 and R1 to R5 with R2a passed in one run on a copy of the development database seeded forward to that day. With the bell added to R2 that afternoon, the same steps passed again on such a copy, in three runs (the hotel, the reception's shift, the roles); the sound was not heard, only the count, the title and the notice were looked at. With step R2b added later that day, the reception's shift (R1 to R5 with R2a and R2b) passed once more on such a copy. The group, the cafe and the restaurant (1 to 15) were not run again that day. The script that does it is in the repository, so it can be run again before the meeting; see "Rehearsing it" at the end.

The story: an owner with several venues sees them side by side, with what needs attention; a waiter in the cafe rings up a sale on the tablet and the owner sees it seconds later, and can look back over the weeks; the restaurant shows its services and its open tables; at the hotel the reception checks guests in and out and takes payments, housekeeping cleans the rooms they leave, and the owner reads occupancy and room revenue; and through a reception's shift a guest's request is said once and lands on housekeeping's phone, a fault goes from the room to the technician, and one shift leaves the next a note. Everything shown is real: receipts with numbers, tax and ledger entries, invoices, stays and rooms. Nothing runs on sample data. The figures are eight weeks of history the seed made through the same services a real day uses.

## An hour before

Everything runs on your machine. Five windows: the owner, the reception, a phone-sized window for housekeeping, another for the technician, and the till.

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
   pnpm db:seed:organization     # about half an hour: 56 days at the cafe, the bar and the restaurant, 60 days at the hotel
   ```

   Read the last lines. They should say "made 56 days of trading" for "Caffe bar Centar", "Lobby bar" and "Restoran Dunav", that it "left 3 tables" at the restaurant with a bill open, "made" about 330 "reservations of the last 60 days" at "Hotel Dunav", that it "entered" about 500 guests, and that the hotel checked out about 300 stays, nearly all "paid at the reception". If it says a register "has receipts already", the database was not clean. For the reception's shift the lines to find are that sample requests were "added", "2 sample faults reported" and "3 sample handover notes written" at "Hotel Dunav", that the staff member "Stjepan (demo)" was created, and that "Jasna (demo)" was given rooms to clean or that a room "needs one and is" hers.

3. `pnpm dev`, then sign in. Every account has the password from `.env`; the addresses are the one in `.env` with a tag after a plus sign (`name+reception@…` for `name@…`):

   | Window | Address | Who | Lands on |
   |---|---|---|---|
   | Owner, http://localhost:5173 | the one in `.env` | owner of the group | Portfolio |
   | Reception, http://localhost:5173 in a private window | `+reception` | front office at Hotel Dunav, linked to the staff member "Marta (demo)" | Front desk |
   | Housekeeping, http://localhost:5173 in another private window, narrowed to a phone | `+housekeeping` | housekeeping at Hotel Dunav, linked to "Jasna (demo)" | My rooms |
   | The technician, http://localhost:5173 in a window of another browser, narrowed to a phone | `+maintenance` | maintenance at Hotel Dunav, linked to "Stjepan (demo)" | Tasks |
   | Till, http://localhost:5174 | `+till` | the tablet's account at Caffe bar Centar | the list of names |

   The till is in Croatian, the web app in English; the till's buttons below are named as they stand on screen. The till asks where the tablet stands: choose "Caffe bar Centar", then the register "Šank", and leave it at the list of names ("Tko je na blagajni?").

Do not ring anything up or check anyone in yet. The cafe's Today should read €0 beside last week's figures when you get to it.

## In the room

### The group (owner's window)

**1. Portfolio.** "This is what the owner sees on signing in: every venue, side by side." The group's revenue of the last four weeks against the four before, then a card per venue. Four sell through our system: the cafe in town, the bar and the restaurant inside the hotel, and the hotel itself, whose guests' invoices are receipts of the same till. The hotel's card also shows **occupancy**, about half its room nights in the last four weeks. Each card counts its open exceptions. "Every number here comes from receipts and stays." The night club is not part of this demo; its card says "No sales recorded" rather than showing invented figures.

**2. The company.** Click the company's name above the cards: the same figures for the company alone, its venues, and who has access to it, by role and place.

**3. Compare.** In the sidebar. One row per venue: revenue and its change; the "Operations" tab has utilization. Only the hotel has one: a cafe's or a restaurant's would need guests and time at a table, which nothing records, so it shows "—" rather than an estimate. Click the hotel's row: the drawer has this period beside the one before.

**4. Exceptions.** In the sidebar. "What needs someone's attention now, found in the records: nobody types these in." On the seeded data: stays of the last two weeks that ended with the bill still open, as a company's stay does until it is invoiced. Click it: it opens the Front desk on its "Unpaid" tab. Leave a stay you check in today without its guests until tomorrow, and it is a critical finding here.

### The cafe: a sale (till and owner)

**5. The cafe's day.** Back on Portfolio, click the card of Caffe bar Centar. "This is the cafe this morning." Today shows nothing sold yet, and beside it what the same weekday last week had made by this time of day; the chart shows last week's hours in grey. Point at "AIDEA Till · just now": the figures come from our own till, not from an import.

**6. The tablet.** Tap "Ana (demo)", enter the PIN, "Prijava". "Staff do not have passwords. They tap their name and type a PIN; five wrong tries lock them out for five minutes."

**7. Count the drawer in ("Otvaranje smjene").** Type 5, 0, 00 for 50,00 and tap "Otvori smjenu". "No sale without an open shift. The drawer is counted in and counted out."

**8. A sale.** Espresso twice, Sendvič once: 8,10 €. Pay "Gotovina". The receipt appears with its number, something like 3582/POSL1/1. "A number in the thousands: the register has eight weeks behind it. The tax is split by rate, on the receipt, as the law wants."

Say it before they ask: the orange line »OVO NIJE FISKALIZIRANI RAČUN« is there because fiscalization is simulated. The law requires that sentence on anything that is not a fiscalized receipt; the connection to the tax authority is the part still to be built.

**9. Back to the owner's screen. Do not touch it.** Within ten seconds Sales so far goes from €0 to €7 (6,80 without tax), one transaction, three items, and an orange bar appears in this hour. "Nobody pressed refresh."

**10. A mistake, on the tablet.** "The guest paid by card, and it was rung up as cash." "Nova prodaja", "Računi", tap the top receipt, "Storniraj račun", tap "Pogrešan način plaćanja", confirm with "Storniraj ovaj račun". "Nothing is deleted. The first receipt stays, a second one takes it back, with the waiter's name and the reason. Then one tap:" "Naplati ponovno", pay "Kartica".

On the owner's screen the day still shows one sale of €7: the cancellation took one off, the new sale put it back.

**11. Cash out of the drawer.** "Ulaz / izlaz gotovine", "Odnesi gotovinu u sef", 20,00, "Zabilježi", then "Natrag na prodaju". "Every euro that leaves the drawer without a sale is recorded with a name."

**11a. A table (if there is time).** "Stolovi": the cafe's ten tables, all free. Tap "Stol 5", then Točeno pivo twice and Espresso once, "Dodaj na stol": the table now owes 9,40 €. "Nothing is charged yet. The waiter can come back with the next round, or a colleague can from another tablet." Back with "Stolovi": table 5 is coloured and shows its total; "Natrag na prodaju" shows a 1 on the "Stolovi" button. Open the table again and take the espresso off with the ✕: it asks why ("Pogrešan artikl"). "Nothing is deleted. What was taken off a table, by whom and why, stays on record." Then pay with "Kartica": an ordinary receipt for 7,60 €, and the table is free. Pay by card, so that the cash count in the next step stays as written there.

On the owner's screen the day rises by this sale within ten seconds; from here on it no longer shows the one sale of step 10.

**12. Close the shift.** "Zatvori smjenu". The figures show two receipts ("Računi") and one cancellation ("Storna"), three receipts if you served the table, and the 20,00 that went to the safe. Count 30,00 (50 in, the cash sale was cancelled, 20 to the safe) and tap "Zatvori smjenu": "Izbrojeno odgovara očekivanom." If you want to show the control, count 28,00 first: the till says what the drawer should hold and will not close without a note. "Prebroji ponovno" goes back to an empty count; type 30,00.

**13. The weeks behind today** (owner's window, at the cafe). "Analytics" in the sidebar: sales, transactions, the average transaction and items sold for the last four weeks against the four before, and sales day by day with the earlier period in grey. The breakdown beside the chart is by article group; switch "By category" to "By time of day". Below, "When sales happen": the average of every weekday and hour over four weeks, with the busiest hour named. "This is the owner's question: what sells, and when." The period at the top right goes to 7 or 90 days. Today's sale is not in it: the day that is still trading is left out until it is over. "Menu" in the sidebar is the price list with what each product sold; the "Products" tab here says the same with each product's share.

### The restaurant (owner's window)

**14. Today's service.** In the venue switcher at the top left choose Restoran Dunav, the restaurant inside the hotel. The same four figures as the cafe, then the day by service: breakfast, lunch and dinner, the one running now marked "In service", and what each has sold so far beside the same service a week earlier. Under it, "Floor now": the restaurant's plan, with three tables occupied and nine free; an occupied table carries what is on its bill (44 and 90 euros in the dining room, 15 on the terrace). "Open the floor plan" leads to "Floor and tables": the same plan with the open bills counted, and a click on table 7 lists its bill dish by dish. "The waiter's tablet puts rounds on a table; the owner sees the open bills as they stand. It becomes a receipt when the table pays." The bills on screen were opened when the demo data was made. Nothing here seats guests or takes reservations yet: the restaurant's screens for those are still to come.

**15. Its menu and its weeks** (optional). "Menu": the dishes by section with what each sold in four weeks. "Analytics": the same screen as the cafe's, with the breakdown "By service period".

### A day at the hotel (owner, reception, housekeeping)

**16. The hotel today** (owner's window). Choose Hotel Dunav in the venue switcher. "Whoever runs the hotel starts here." Tonight's occupancy, ADR (the average room rate) and RevPAR (revenue per available room) against last night, without VAT; arrivals, departures and guests in the house; the rooms by status; how far housekeeping is; what needs attention; and the two outlets, the bar and the restaurant, with their sales of today. It reads again every ten seconds: leave it open while the reception works.

**17. The Front desk** (reception's window). "The receptionist signs in and lands here: arrivals, guests in the house, departures, and what is still to register or to invoice." The receptionist sees no takings and no other venue.

**18. Check-in.** On "Arrivals", "Check in" on a guest due today, then "Check in" in the dialog. The room was assigned when the reservation was made and must be ready; another ready room of the same type can be chosen instead. On the owner's Today the arrival moves from expected to arrived.

**19. The guests.** The stay just checked in is now on the "To register" tab; "Enter guests" opens its reservation at the Guests section: the particulars from an identity document go here, and are reported to eVisitor at once. Every earlier stay of the seed has its guests entered and reported (invented people); this one is on the "To register" tab until you enter them. Say it before they ask: **the eVisitor connection is simulated**, as fiscalization is; the section says so. Each guest's tourist tax follows from their age and any exemption.

**20. Check-out and payment.** On "Departures", "Check out" on a guest due out today. The dialog shows what the stay comes to and takes the payment: "Taken by Marta (demo) (you)", no PIN. "The receptionist's sign-in is linked to a staff record, so the invoice carries that person's name and OIB. A colleague without a sign-in uses 'Someone else' with name and PIN, as at a till." "Take … and check out": the invoice is a receipt of the reception's register, and the stay is closed. The room goes to housekeeping.

**21. The guest bill** (optional). On "In house", "Guest bill" beside a guest: room nights, tourist tax, extras by department. A charge can be added or taken off with a reason; a paid invoice can be cancelled, which issues the receipt that takes it back.

**22. Housekeeping, the supervisor's board** (owner's window). "Housekeeping" in the hotel's sidebar: rooms by cleaning status. The room just left is "To clean", not assigned. Click it and assign it to "Jasna (demo)".

**23. My rooms** (phone window). Reload: the room is on Jasna's list. Tap it, "Start cleaning", then "Complete room", with a note if the clean found something. "The attendant sees their own rooms and their own tasks, and nothing else: no guest names, no board." On the owner's board the room moves to "To inspect"; at the Front desk it is ready.

**24. The hotel's figures** (owner's window). "Revenue" in the hotel's sidebar: occupancy, ADR and RevPAR for the last four weeks against the four before, night by night. The tabs: "Pickup and pace", how full the coming eight weeks are and what was booked in the last seven days; "Channels", where the reservations came from and how many were lost; "Rate plans", the nights stayed on each. "All of it from the reservations and the stays; room revenue is without VAT."

### A shift at the reception (reception, the two phones, owner)

Requests, faults and the handover: what a hotel otherwise keeps in a reception system, a separate staff-task tool and a logbook. About ten minutes. The steps fit between those above: R1 after step 17, R2 to R4 after a check-in, R5 after the check-out.

**R1. The handover** (reception's window). Above the Front desk's tabs: "1 handover note from the last shift not read yet". "The shift starts with what the last one left, in place of the logbook at the desk." Click it: Tasks opens on its "Handover" tab, the newest note first. "Mark as read", and the note says "Read by Marta (demo)". "A note belongs to a department. The reception reads the front office's, housekeeping and the technician their own, and whoever runs the hotel all of them. A receptionist's note can name a guest, and housekeeping never sees it."

**R2. A guest asks for towels** (reception, then the housekeeping phone). "Rooms", click an occupied room. Under "Requests", "Add request": choose "Extra towels · Housekeeping", write "2" under "Anything more", "Add request". "That is the whole entry: said once, and nobody phones." On the phone, whatever screen it is on: within ten seconds the bell at the top counts one more, a notice says "New: Extra towels · Room …" and a short sound plays. "The phone is told; nobody has to keep a list open." Tap the bell, then the line: the task opens, with the room and no guest's name. "Start", then "Mark as done". Back at the reception a notice says "Done: Extra towels · Room … · Jasna (demo)", the bell keeps that line for half an hour, and the room's request reads "Housekeeping · Jasna (demo) · done at …", all without a reload. "An urgent one sounds again every twenty seconds until someone looks. And if nobody starts a request by its time, the desk's bell says so, 'Not started: Extra towels', so the receptionist does not have to remember to check." A reservation's drawer has the same "Requests" section, and a request made there stays with the stay.

**R2a. A guest stays a night longer** (reception's window; if there is time). "Reservations", click a guest who is in the house on the booking chart, then "Extend or shorten stay": one night more, and the form says what the room nights come to. "Change the departure". "The price of a night stays the one the stay was made at, and the bill follows by itself." If the room is held by someone else for that night, nothing is changed and the form says by which reservation: that is worth showing too, with "Change room" on the reservation named. "Edit guest and note" beside it corrects the name, the contact and the number of people, and changes the reservation's note ("arrives at 23:00"), which the Front desk shows on the guest's row and at check-in.

**R2b. The hotel keeps its own list** (owner's window, then reception; if there is time, or when they ask whether the list can be changed). In the hotel, "Tasks", the "Request types" tab: what "Add request" offers, each with its department and how long it may take. "Add request type": "Hair dryer", Housekeeping, due within 20 min, "Add request type". "Nobody calls us to add it." At the reception, any room's "Add request" now offers "Hair dryer" at the end of its list. Back in the owner's window, "Change" on a kind: "Requests already made keep their words." "Switch off" takes a kind out of the form without deleting anything; "Switch on" brings it back. "The reception picks from this list and cannot change it: that is for whoever runs the hotel." **Each kind you add stays in the list for good** (it can only be switched off), so add one you would keep.

**R3. Something is broken** (the housekeeping phone, the technician's phone, reception). On the housekeeping phone, "Housekeeping" in the bar, tap a room, "Report an issue": "Tap drips", "How urgent" High, "Report issue". "She goes on cleaning." On the technician's phone the bell rings the same way, and Tasks is all there is: the fault is on it with its room. Tap it, "Start". At the reception, "Rooms", that room, the "Maintenance" tab: the fault, in progress, with his name. "The reception reports one the same way: 'Report a fault' in any room's drawer."

**R4. Whoever runs the hotel** (owner's window). "Maintenance" in the hotel's sidebar: every fault as a work order, who has it, what is overdue. Click the fault, then "Open room …" in its drawer: the room opens, and "Set out of order" starts with the fault as its reason. "Taking a room off sale is the reception's decision; a broken tap does not do it by itself." Close the form with "Cancel". Then "Tasks": every department's work in one list, the towels done, the fault in progress.

**R5. The end of the shift** (reception's window). "Tasks", the "Handover" tab, "Write a handover note": the shift that is ending, a sentence or two, "Save note". "The next shift finds it on its Front desk, where this one started." In the owner's window the same tab shows it under "Front office".

**What to ask while it is on the screen.** The answers decide what is built next:

- How was a handover confirmed at your hotel: one person signing for the shift, or everyone who came on?
- What do guests ask for most, and how fast is each expected? The kinds of request and their times here are placeholders.
- How fast must a fault be dealt with, by how urgent it is? Here: 4 hours, a day, 3 days, a week.
- How does the reception learn that a repair is done, and who decides that a room goes out of order?
- When is the minibar checked on the day a guest leaves, and what do you do when something is found after they have paid?
- How long do you keep what guests leave behind, who decides to throw something away, and are valuables logged apart?
- Which rooms are cleaned on a day when nobody leaves, and who decides?

### Who may do what (owner's window)

**25. Users and roles.** Administration > Users and roles: one person per role in the demo, each with a role at a place: the owner at the group, front office, housekeeping and maintenance at the hotel, the till device at the cafe. "Every screen and every request asks the role. The receptionist cannot see takings; housekeeping cannot see a guest; the tablet can only sell." A role can be handed out or taken back here, and works from the next request.

**26. The staff** (optional). At any venue, "Employees" in the sidebar: the people who tap their name at that venue's till, where each works, and what each may do there. The two switches in a person's drawer, "May cancel receipts" and "May take back cash movements", decide who can do what step 10 did. The owner adds people, sets a PIN and switches these; a manager reads them.

**27. The organisation.** Administration > Organization: the group, its company, its venues. Administration > Modules: what is switched on for which venue. "A hotel, a restaurant, a cafe: the same owner, the same screen. Adding a venue is switching modules on for it."

**28. Back to Portfolio.** The cards read as they did at the start: Portfolio counts completed days, so what was sold and paid today joins it tomorrow. Today's figures are on each venue's own Today, which is where steps 9 and 18 showed them move.

## If they ask

- **Is this the screen design we saw before?** Yes. The web app is the frontend that was built on sample data, moving onto the real system piece by piece. Only connected screens are shown.
- **Why only revenue on Portfolio?** Because revenue is what the system records today. Costs, targets and the result come when purchases and wages reach the ledger; the screens for them exist.
- **How is occupancy counted?** Room nights stayed out of room nights there were to sell. A room out of order still counts as available, because when it was out of order is not recorded yet.
- **Where do exceptions come from?** From the records, each time the list is read: receipts not delivered for fiscalization, guests not registered, a bill left open, a till shift left open from an earlier day, a drawer that did not count right, a guest who never arrived, a room out of order. Dealing with the record makes the exception go away.
- **Is it fiscalized? Does it report to eVisitor?** Both are simulated. Receipts carry the sentence the law requires on anything that is not fiscalized. The real connections are still to be built.
- **Are the tax rates and the tourist tax right?** They are placeholders. The real ones are for the accountant to confirm.
- **Where are the restaurant's reservations, seating and the kitchen?** Not connected yet. The restaurant shows what its till and its tables record: sales, services, and the floor with each table's open bill.
- **Can the tables be moved on the plan?** Their places are stored, and set when a venue is set up; a screen for dragging them into place is still to come.
- **Is there margin, or cost per dish?** Not yet: that needs recipes and purchase prices, which nothing records. Sales are shown without tax; no margin is estimated.
- **Where are stock, purchasing and staff rotas?** Not connected yet.
- **What about the night club?** Its venue exists and can be switched on like the others; its screens are not part of this version.
- **Can it print?** The reception can: "Print" in an invoice's dialog on the Guest bill and in the bill preview gives an A4 page through the browser's print dialog, in Croatian with English beside it, with the company, its OIB, the hotel's address, the lines, the tourist tax apart and the tax by rate. It says »OVO NIJE FISKALIZIRANI RAČUN« in a box, because fiscalization is simulated; for the same reason it carries no QR code yet. A cancelled invoice also prints the receipt that took it back. The till at a counter does not print yet: that needs a receipt printer chosen.
- **Can the invoice be made out to the guest's company?** Yes, when the company pays at the desk by card or cash: tick "Invoice to a company" on the payment and type its name, address and OIB; they are printed on the invoice ("Kupac / Buyer") and the OIB goes to the tax authority with it. A mistyped OIB is caught on the form. In cash a company may pay at most 700 EUR for one invoice, and the system refuses more; a split bill can put the room on the company's invoice and the rest on the guest's own. The company is typed each time: there is no list of companies yet. **A company that pays later by bank transfer is not invoiced here yet**: that is an e-invoice (eRačun), which is still to be built; such a guest leaves with "Check out without payment" and stays on the Unpaid tab.
- **Who puts the minibar on the bill?** The housekeeper, from her phone, before the guest reaches the desk: "Minibars to check" on My rooms lists the rooms leaving today, she taps what was used, and it is on the bill at once. Check-out says whether it was checked and by whom. If something is recorded while the guest is paying, the payment stops and shows the new total. Found after they have paid, it goes on the second bill and the stay is listed under Unpaid. She sees no guest and no price. The hotel keeps the list and the prices itself, on Rooms, "Minibar"; those on the screen are placeholders.
- **What about things guests leave behind?** The housekeeper presses "Found an item" on her phone, with the room filled in. The Front desk's "Lost and found" tab lists it with the last stay in that room, one click from the guest's phone number; and the stay's own drawer lists what was found after it, so when a guest calls, "Find a stay" has the answer. An item ends as returned, handed to the police or disposed of, with a note of who took it, and is then final. Housekeeping never sees whose stay it was.
- **Does it work offline? Is it hosted?** Not yet, to both.
- **What if nobody does it?** When a request's time passes and nobody has started it, the bell of the reception and of whoever runs the hotel says "Not started", with the room and when it was due, and keeps the line until someone starts it. It is not shown in the script because the shortest time a request type offers is ten minutes.
- **Does the phone ring when a request comes?** While the app is open on it, yes: the bell counts it, a sound plays, and an urgent task sounds again every twenty seconds until someone looks. Nothing reaches a locked phone or a closed app yet. Whether that becomes this app installed on the phone or a staff app of its own is the next decision.
- **Can a guest ask without the reception, from a code in the room?** Not yet. It would make the same request for the same room.
- **Room service?** Not yet: an order from a room to the restaurant, and its charge on the guest's bill, are not connected.
- **Can we change the list of requests ourselves?** Yes (step R2b): whoever runs the hotel adds a kind, changes its department, priority and time, and switches one off; the reception picks from the list. The order cannot be set yet (a new kind goes last), and a list is not copied from one hotel to another.
- **Can I find a guest who stayed last month, or who booked for the summer?** Yes: "Find a stay" at the top of Reservations takes part of the name (with or without č, ć, đ, š, ž), the reservation's number or the room, and looks through every stay whatever its date or status. Try a surname from the list; the seed's guests repeat, so one name finds several stays.
- **Can a stay be extended or moved to other dates?** Yes (step R2a): a guest in the house stays longer or leaves earlier, a reservation that has not arrived moves to other nights, and the guest's name, contact and number of people can be corrected. The price of a night stays the one the stay was made at.
- **Where are the rooms, the prices and the rate plans set up?** On Rooms, for whoever runs the hotel: tabs for the room types with their price a night and for the rate plans, "Add room" in the header, and a room's number, floor and "Take out of use" in its drawer. Nothing is deleted, only switched off. A new price is for bookings made from then on; reservations keep theirs. The owner also has Bill settings there: the tax class of a room night and of each department, the tourist tax for the two seasons, and the account it is owed to. Sign in as the owner to show it; the receptionist sees Rooms without the tabs. Say that tax classes themselves, and the reception's register, are still entered when a hotel is set up, not on a screen.
- **Can a guest be upgraded, or a booking changed to another room type?** Yes, until the guest has checked in: "Change room type" in the reservation's drawer takes another room type and rate plan, holds a room of the new type for every night, and either keeps the stay's price (an upgrade free of charge) or takes the price a new booking would get. No price is typed. Once the guest is in the house the room type and the price are fixed; a move to a better room from tonight on is not built yet.
- **Who keeps the list of requests a guest can make?** The hotel will; today the list is sample data, and the screen for it is still to come.
- **Can a fault carry a photo, a part that is awaited, the equipment it is on?** Not yet. A fault is what is wrong, where, how urgent, and who has it.
- **Is a handover note read by everyone on the next shift?** By one person, who is named. Whether each should confirm is one of the questions above.

## If something goes wrong

- **Sign-in is refused.** The password is the one in `.env` at the time of the last `pnpm db:seed:organization`. Run that command again and sign in.
- **The PIN is refused.** The same: the PIN is the one from `.env` when the staff were created. After a few wrong tries the till says when to try again.
- **The till says the register cannot sell, or lists no venue.** The seed did not finish; run `pnpm db:seed:organization` again and read its last lines.
- **The owner's screen does not move.** It reads every ten seconds while its window is visible; bring the window to the front.
- **The Front desk has nobody to check in** (step 18). The seed books its arrivals around the day it first ran; on a database seeded days earlier there may be none due today. Take a booking for today with "New reservation" first, or seed a database for the day.
- **The receptionist is asked for a name and PIN.** The sign-in is not linked to "Marta (demo)": link it in Users and roles ("Link to staff member"), or take the payment with name and PIN.
- **The payment says the reception's drawer is not counted in.** The seed leaves a shift open at the reception; if someone closed it, open one on the till app at the hotel's register.
- **My rooms has no room to clean.** The seed gives Jasna one on every run, and step 22 gives her the room a guest just left. If she has cleaned them all, run `pnpm db:seed:organization` again (seconds on a seeded database), or for step R3 report the fault at the reception instead: "Report a fault" in a room's drawer.
- **The Front desk has no handover line.** Every note of the front office was read. Run `pnpm db:seed:organization` again (seconds on a seeded database): it leaves the front office a new note whenever none of its own is waiting there. Or write one for "Front office" from the owner's window: Tasks, "Handover", "Write a handover note".
- **The technician is told he is not listed as staff, or housekeeping's Tasks says the same.** The seed ran without `BI_DEV_STAFF_PIN`, so the demo staff were not made. Set it and run the seed again.
- **A request does not show on the phone, or shows late.** The bell looks every ten seconds, but a browser slows a window that is hidden behind another: keep the phone's window visible. A request the same person added to their own department's list is on the bell without a notice.
- **The bell shows the request and makes no sound.** A browser plays nothing in a window nobody has touched since it opened: signing in counts, a window restored already signed in does not, so click once in it. Then check that "Sound" in the bell is on, and that the machine's own sound is.
- **The restaurant has no open tables.** They were paid, or the seed ran without the staff PIN. Serve a table at the cafe instead (step 11a).
- **Today already shows sales, or the hotel's numbers differ.** Someone used the system before the demo. It still works; the numbers in this script will differ.
- **The other waiters**: "Ivan (demo)" at the Lobby bar and "Luka (demo)" at Restoran Dunav, with the same PIN.

## Rehearsing it

`scripts/rehearse-walkthrough.mjs` goes through every numbered step above, R1 to R5 with R2a and R2b among them, in a headless browser, as five people at once, and says for each step whether it passed. It takes about four minutes.

**It does what the demo does**: it rings up sales, checks a guest in and another out, takes a payment, reads the last shift's handover note, adds a request, makes a stay a night longer, adds a request type (and switches it off again, which leaves it in the list under "Switched off"), reports a fault and writes a note. It opens each part's windows when the part begins and closes them when it ends, so that a small machine holds it. So run it on the freshly seeded database (a second run on the same database fails at step 21, which then finds the first run's charge), and **seed again before the meeting** (step 2 of "An hour before"), or the cafe's Today will not start at €0 and the numbers in this script will not match.

Playwright is not a dependency of the repository. Install it once, anywhere outside the repository, with its browser (about 130 MB):

```bash
npm install --prefix ~/.aidea-rehearsal playwright
~/.aidea-rehearsal/node_modules/.bin/playwright install chromium
```

Then, with `pnpm dev` running on the seeded database:

```bash
set -a; source .env; set +a
PLAYWRIGHT_MODULES=$HOME/.aidea-rehearsal/node_modules node scripts/rehearse-walkthrough.mjs
```

It reads the accounts and the staff PIN from the environment and prints none of them, nor a guest's name. `REHEARSAL_PARTS=group,cafe,restaurant,hotel,reception,roles` runs some parts only (`hotel,reception` is the hotel alone, and needs no till); `REHEARSAL_SHOTS=<folder>` keeps a screenshot of every step; `REHEARSAL_WEB_URL` and `REHEARSAL_TILL_URL` point it at other addresses than `localhost:5173` and `localhost:5174`. A part stops at its first failed step, because its later steps build on it. The script ends with "Every step passed." or the number that failed.
