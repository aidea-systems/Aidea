// Rehearses docs/runbooks/demo-walkthrough.md end to end in a headless browser:
// the owner, the till's tablet, the receptionist, the housekeeper and the
// technician, each in a browser of their own, every numbered step of the
// runbook (1 to 28, and R1 to R5 with R2a and R2b of the reception's shift).
//
// IT DOES WHAT THE DEMO DOES: it rings up sales, checks guests in and out,
// takes a payment, adds a guest's request, extends a stay, adds a request
// type (and switches it off again), reports a fault and writes a handover
// note. Run it on a database made for it, or seed again afterwards (the
// runbook's "An hour before"), or the demo's figures will not be those of
// the script.
//
// How to run it is in the runbook, under "Rehearsing it". In short: the stack
// is up (`pnpm dev`) on a freshly seeded database, the root `.env` is loaded,
// and Playwright can be found:
//
//   set -a; source .env; set +a
//   PLAYWRIGHT_MODULES=/path/to/node_modules node scripts/rehearse-walkthrough.mjs
//
// Settings, all from the environment:
//   BI_DEV_USER_EMAIL, BI_DEV_USER_PASSWORD, BI_DEV_STAFF_PIN   as the seed used them
//   REHEARSAL_WEB_URL    the web app, default http://localhost:5173
//   REHEARSAL_TILL_URL   the till app, default http://localhost:5174
//   REHEARSAL_PARTS      which parts to run, default all: group,cafe,restaurant,hotel,reception,roles
//   REHEARSAL_SHOTS      a folder for a screenshot per step (optional)
//   PLAYWRIGHT_MODULES   a node_modules folder that holds `playwright` (optional)
//
// It never prints a password, a PIN, a token or a guest's name. It exits with
// 1 when a step failed. A part stops at its first failed step, because its
// later steps build on it; the other parts still run.

import { createRequire } from 'node:module';

const require = createRequire(
  process.env.PLAYWRIGHT_MODULES ? `${process.env.PLAYWRIGHT_MODULES}/` : import.meta.url,
);
const { chromium } = require('playwright');

const WEB = process.env.REHEARSAL_WEB_URL ?? 'http://localhost:5173';
const TILL = process.env.REHEARSAL_TILL_URL ?? 'http://localhost:5174';
const SHOTS = process.env.REHEARSAL_SHOTS;
const PARTS = (process.env.REHEARSAL_PARTS ?? 'group,cafe,restaurant,hotel,reception,roles').split(
  ',',
);
const EMAIL = process.env.BI_DEV_USER_EMAIL;
const PASSWORD = process.env.BI_DEV_USER_PASSWORD;
const PIN = process.env.BI_DEV_STAFF_PIN;
if (!EMAIL || !PASSWORD || !PIN) {
  console.error('Set BI_DEV_USER_EMAIL, BI_DEV_USER_PASSWORD and BI_DEV_STAFF_PIN (source .env).');
  process.exit(2);
}
const account = (tag) => (tag ? EMAIL.replace('@', `+${tag}@`) : EMAIL);

const WAIT = 20_000;
/** The owner's screens read again every ten seconds; a change must show within this. */
const SOON = 15_000;

// ---------------------------------------------------------------------------
// Steps and their report.
// ---------------------------------------------------------------------------

const report = [];
let failed = 0;

class StepFailed extends Error {}

/** One numbered step of the runbook. Returns what the step wants to remember. */
async function step(number, title, page, run) {
  try {
    const note = await run();
    report.push(`PASS ${number}  ${title}${typeof note === 'string' ? ` — ${note}` : ''}`);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/step-${number}.png`, fullPage: true });
    return note;
  } catch (error) {
    failed += 1;
    report.push(`FAIL ${number}  ${title}: ${String(error.message).split('\n')[0]}`);
    if (SHOTS) {
      await page
        .screenshot({ path: `${SHOTS}/step-${number}-failed.png`, fullPage: true })
        .catch(() => {});
    }
    throw new StepFailed(number);
  }
}

/** A part of the walkthrough. Its first failed step ends it; the next part still runs. */
async function part(name, run) {
  if (!PARTS.includes(name)) return;
  try {
    await run();
  } catch (error) {
    if (!(error instanceof StepFailed)) throw error;
    report.push(`     the rest of "${name}" was not run`);
  } finally {
    // The windows a part opened are closed with it: six browsers at once
    // are more than a small machine holds, and a part's people are its own.
    for (const opened of windows.splice(0)) await opened.close().catch(() => {});
  }
}

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

// ---------------------------------------------------------------------------
// The web app.
// ---------------------------------------------------------------------------

async function signIn(page, tag, landing) {
  await page.goto(`${WEB}/login`);
  await page.getByLabel('Email').fill(account(tag));
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.waitForURL(landing, { timeout: 30_000 });
}

const kpi = (page, label) =>
  page.locator(`[data-slot="kpi-card"][aria-label="${label}"] [data-slot="kpi-value"]`);

/** Waits until a figure card reads what it should. */
async function kpiReads(page, label, wanted, timeout = WAIT) {
  await page.waitForFunction(
    ([label, wanted]) =>
      document.querySelector(
        `[data-slot="kpi-card"][aria-label="${label}"] [data-slot="kpi-value"]`,
      )?.textContent === wanted,
    [label, wanted],
    { timeout },
  );
}

const menu = (page, name) =>
  page.getByRole('navigation').getByRole('link', { name, exact: true }).first();

/** The venue switcher at the top left. */
async function switchTo(page, venue) {
  await page.getByRole('button', { name: /Change context/ }).click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: new RegExp(venue) })
    .first()
    .click();
  await page
    .getByRole('button', { name: new RegExp(`Context: ${venue}`) })
    .waitFor({ timeout: WAIT });
}

/** A venue's card on Portfolio, as its text. */
async function portfolioCard(page, venue) {
  const card = page
    .getByText(venue, { exact: true })
    .locator(
      'xpath=ancestor::*[contains(., "28 days before") or contains(., "No sales recorded")][1]',
    );
  await card.waitFor({ timeout: WAIT });
  return (await card.textContent()).replace(/\s+/g, ' ');
}

const rowsOf = async (table) =>
  (await table.getByRole('row').allTextContents())
    .slice(1)
    .map((row) => row.replace(/\s+/g, ' ').trim());

// ---------------------------------------------------------------------------
// The till's tablet. Its words are Croatian, as on screen.
// ---------------------------------------------------------------------------

const button = (page, name) => page.getByRole('button', { name, exact: true });
const slot = (page, name) => page.locator(`[data-slot="${name}"]`);
const key = (page, digit) => slot(page, 'keypad').getByRole('button', { name: digit, exact: true });
const article = (page, name) => slot(page, 'article').filter({ hasText: name }).first();

/** Types whole euros on a cash keypad: the digits, then "00". */
async function keyEuros(page, euros) {
  for (const digit of String(euros)) await key(page, digit).click();
  await key(page, '00').click();
}

async function receiptShown(page, total) {
  await slot(page, 'receipt-number').waitFor({ timeout: WAIT });
  const shown = (await slot(page, 'receipt-total').textContent()).trim();
  expect(shown.includes(total), `the receipt is for ${shown}, not ${total}`);
  const notice = await slot(page, 'fiscal-notice').textContent();
  expect(
    notice.includes('OVO NIJE FISKALIZIRANI RAČUN'),
    'the receipt lacks the notice of a simulated fiscalization',
  );
  return (await slot(page, 'receipt-number').textContent()).trim();
}

// ---------------------------------------------------------------------------
// The rehearsal.
// ---------------------------------------------------------------------------

const browser = await chromium.launch();
/** The windows the running part has opened; `part` closes them when it ends. */
const windows = [];
const context = async (viewport) => {
  const opened = await browser.newContext({ viewport });
  windows.push(opened);
  return opened;
};

try {
  // The owner's window stays open through every part.
  const owner = await (
    await browser.newContext({ viewport: { width: 1366, height: 1100 } })
  ).newPage();
  let cafeBefore = '';
  let hotelBefore = '';

  await step('0', 'the owner signs in and lands on Portfolio', owner, async () => {
    await signIn(owner, null, /\/group$/);
    cafeBefore = await portfolioCard(owner, 'Caffe bar Centar');
    hotelBefore = await portfolioCard(owner, 'Hotel Dunav');
  }).catch(() => {
    report.push('     nothing else can run without the owner signed in');
    throw new Error('sign-in failed');
  });

  await part('group', async () => {
    await step(
      '1',
      'Portfolio: four venues with figures, the hotel with occupancy',
      owner,
      async () => {
        const seen = [];
        for (const venue of ['Caffe bar Centar', 'Lobby bar', 'Restoran Dunav', 'Hotel Dunav']) {
          const card = await portfolioCard(owner, venue);
          expect(
            /€[\d,]+/.test(card) && !card.includes('No sales recorded'),
            `${venue} has no figure`,
          );
          seen.push(`${venue} ${card.match(/€[\d,]+/)[0]}`);
        }
        expect(hotelBefore.includes('Occupancy'), 'the hotel card has no occupancy');
        expect(
          (await portfolioCard(owner, 'Klub Aurora')).includes('No sales recorded'),
          'the night club has figures',
        );
        return `${seen.join(', ')}; ${(await kpi(owner, 'Open exceptions').textContent()).trim()} open exceptions`;
      },
    );

    await step('2', 'the company page: its venues and who has access', owner, async () => {
      await owner.getByRole('main').locator('a[href*="/group/companies/"]').first().click();
      await owner.waitForURL(/companies/);
      await owner.getByText('People with access').first().waitFor({ timeout: WAIT });
      await owner.getByRole('main').getByText('Restoran Dunav', { exact: true }).first().waitFor();
    });

    await step('3', 'Compare: utilization for the hotel only, and the drawer', owner, async () => {
      await menu(owner, 'Compare').click();
      await owner.getByRole('tab', { name: 'Operations' }).click();
      const hotel = owner.getByRole('row').filter({ hasText: 'Hotel Dunav' }).first();
      await hotel.waitFor({ timeout: WAIT });
      const cafe = await owner
        .getByRole('row')
        .filter({ hasText: 'Caffe bar Centar' })
        .first()
        .textContent();
      expect(cafe.includes('—'), 'the cafe shows a utilization');
      expect(/\d+%/.test(await hotel.textContent()), 'the hotel shows no occupancy');
      await hotel.click();
      await owner.getByRole('dialog').waitFor({ timeout: WAIT });
      await owner.keyboard.press('Escape');
    });

    await step(
      '4',
      'Exceptions: the stays left unpaid, which open the Front desk on Unpaid',
      owner,
      async () => {
        await menu(owner, 'Exceptions').click();
        await owner.waitForURL(/exceptions/);
        const item = owner
          .getByRole('main')
          .getByRole('link')
          .filter({ hasText: /bill still open/ })
          .first();
        await item.waitFor({ timeout: WAIT });
        const sentence = (await item.textContent()).replace(/\s+/g, ' ').replace(/^Warning: /, '');
        await item.click();
        await owner.waitForURL(/front-desk/, { timeout: SOON });
        const tab = (await owner.getByRole('tab', { selected: true }).textContent()).trim();
        expect(tab.startsWith('Unpaid'), `it opened the tab "${tab}"`);
        return sentence.split('Hotel Dunav')[0].trim();
      },
    );
  });

  await part('cafe', async () => {
    await step('5', "the cafe's Today: nothing sold yet, from the till", owner, async () => {
      await owner.goto(`${WEB}/group`);
      await owner
        .getByRole('link', { name: /Caffe bar Centar/ })
        .first()
        .click();
      await owner.waitForURL(/\/unit\/[^/]+$/);
      await owner
        .getByText(/AIDEA Till/)
        .first()
        .waitFor({ timeout: WAIT });
      await kpiReads(owner, 'Sales so far', '€0');
      await kpiReads(owner, 'Transactions', '0');
    });

    const till = await (await context({ width: 1180, height: 820 })).newPage();

    await step('6', 'the tablet: signed in, Ana logs in with her PIN', till, async () => {
      await till.goto(TILL);
      await till.getByLabel('E-pošta').fill(account('till'));
      await till.getByLabel('Lozinka').fill(PASSWORD);
      await button(till, 'Prijavi tablet').click();
      // A tablet that is new to the venue is asked where it stands: the venue, then the register.
      const names = till.getByText('Tko je na blagajni?');
      const venue = till.getByRole('button', { name: /Caffe bar Centar/ });
      const register = till.getByRole('button', { name: /Šank/ });
      for (let asked = 0; asked < 3; asked += 1) {
        await names.or(venue).or(register).first().waitFor({ timeout: 30_000 });
        if (await names.isVisible()) break;
        if (await venue.isVisible()) await venue.click();
        else await register.click();
        await till.waitForTimeout(500);
      }
      await names.waitFor({ timeout: WAIT });
      await till.getByRole('button', { name: /Ana \(demo\)/ }).click();
      for (const digit of PIN) await key(till, digit).click();
      await button(till, 'Prijava').click();
      await till.getByText('Otvaranje smjene').waitFor({ timeout: WAIT });
    });

    await step('7', 'the drawer is counted in with 50,00', till, async () => {
      await keyEuros(till, 50);
      expect(
        (await slot(till, 'cash-amount').textContent()).includes('50,00'),
        'the float does not read 50,00',
      );
      await button(till, 'Otvori smjenu').click();
      await slot(till, 'article').first().waitFor({ timeout: WAIT });
    });

    await step('8', 'a sale: two espressos and a sandwich, 8,10 in cash', till, async () => {
      await article(till, 'Espresso').click();
      await article(till, 'Espresso').click();
      await article(till, 'Sendvič').click();
      expect(
        (await slot(till, 'ticket-total').textContent()).includes('8,10'),
        'the ticket is not 8,10',
      );
      await button(till, 'Gotovina').click();
      const number = await receiptShown(till, '8,10');
      expect(/^\d+\/POSL1\/1$/.test(number), `the number reads ${number}`);
      return `receipt ${number}`;
    });

    await step('9', "the owner's open screen shows the sale without a reload", owner, async () => {
      await kpiReads(owner, 'Sales so far', '€7', SOON);
      await kpiReads(owner, 'Transactions', '1', SOON);
      await kpiReads(owner, 'Items sold', '3', SOON);
    });

    await step(
      '10',
      'the receipt is cancelled for the wrong payment method and rung up again by card',
      till,
      async () => {
        await button(till, 'Nova prodaja').click();
        await button(till, 'Računi').click();
        await slot(till, 'receipt-row').first().click();
        await button(till, 'Storniraj račun').click();
        await slot(till, 'quick-reason').filter({ hasText: 'Pogrešan način plaćanja' }).click();
        await button(till, 'Storniraj ovaj račun').click();
        await till.getByText('Račun je storniran').waitFor({ timeout: WAIT });
        await button(till, 'Naplati ponovno').click();
        await slot(till, 'ticket-total').waitFor({ timeout: WAIT });
        expect(
          (await slot(till, 'ticket-total').textContent()).includes('8,10'),
          'the ticket was not filled again',
        );
        await button(till, 'Kartica').click();
        await receiptShown(till, '8,10');
        // One sale stands: the cancellation took one off, the new sale put it back.
        await owner.waitForTimeout(11_000);
        await kpiReads(owner, 'Sales so far', '€7', SOON);
        await kpiReads(owner, 'Transactions', '1', SOON);
      },
    );

    await step('11', '20,00 goes from the drawer to the safe', till, async () => {
      await button(till, 'Nova prodaja').click();
      await button(till, 'Ulaz / izlaz gotovine').click();
      await till.getByRole('radio', { name: /Odnesi gotovinu u sef/ }).click();
      await keyEuros(till, 20);
      await button(till, 'Zabilježi').click();
      await slot(till, 'movement').first().waitFor({ timeout: WAIT });
      expect(
        (await slot(till, 'movement-amount').first().textContent()).includes('20,00'),
        'the movement is not 20,00',
      );
      await button(till, 'Natrag na prodaju').click();
    });

    await step(
      '11a',
      'a table: a round, one thing taken off with a reason, paid by card',
      till,
      async () => {
        await slot(till, 'tables-button').click();
        await slot(till, 'table').first().waitFor({ timeout: WAIT });
        const tables = await slot(till, 'table').count();
        expect(tables === 10, `the cafe shows ${tables} tables`);
        await slot(till, 'table').filter({ hasText: 'Stol 5' }).click();
        await slot(till, 'article').first().waitFor({ timeout: WAIT });
        await article(till, 'Točeno pivo').click();
        await article(till, 'Točeno pivo').click();
        await article(till, 'Espresso').click();
        await button(till, 'Dodaj na stol').click();
        await till.waitForFunction(
          () => document.querySelector('[data-slot="tab-total"]')?.textContent?.includes('9,40'),
          null,
          { timeout: WAIT },
        );
        await button(till, 'Stolovi').click();
        const five = slot(till, 'table').filter({ hasText: 'Stol 5' });
        await five.locator('[data-slot="table-total"]').waitFor({ timeout: WAIT });
        await button(till, 'Natrag na prodaju').click();
        expect(
          (await slot(till, 'open-tables').textContent()).trim() === '1',
          'the button does not count one open table',
        );
        await slot(till, 'tables-button').click();
        await slot(till, 'table').filter({ hasText: 'Stol 5' }).click();
        await button(till, 'Skini sa stola: Espresso').click();
        await slot(till, 'quick-reason').filter({ hasText: 'Pogrešan artikl' }).click();
        await button(till, 'Skini sa stola').click();
        await till.waitForFunction(
          () => document.querySelector('[data-slot="tab-total"]')?.textContent?.includes('7,60'),
          null,
          { timeout: WAIT },
        );
        await button(till, 'Kartica').click();
        await receiptShown(till, '7,60');
        await button(till, 'Natrag na stolove').click();
        await slot(till, 'table').first().waitFor({ timeout: WAIT });
        await button(till, 'Natrag na prodaju').click();
        // Two beers at 7,60 are 5,94 without tax: 6,80 becomes 12,74.
        await kpiReads(owner, 'Sales so far', '€13', SOON);
        await kpiReads(owner, 'Transactions', '2', SOON);
      },
    );

    await step(
      '12',
      'the shift is closed: 28,00 asks for a note, 30,00 matches',
      till,
      async () => {
        await button(till, 'Zatvori smjenu').click();
        await slot(till, 'shift-figures').waitFor({ timeout: WAIT });
        const figures = (await slot(till, 'shift-figures').textContent()).replace(/\s+/g, ' ');
        expect(
          /Računi\s*3/.test(figures) && /Storna\s*1/.test(figures),
          `the shift shows: ${figures.slice(0, 120)}`,
        );
        expect(
          (await slot(till, 'shift-movements').textContent()).includes('20,00'),
          'the 20,00 to the safe is not shown',
        );
        await keyEuros(till, 28);
        await button(till, 'Zatvori smjenu').last().click();
        await till.getByText(/U ladici bi trebalo biti 30,00/).waitFor({ timeout: WAIT });
        await button(till, 'Prebroji ponovno').click();
        await keyEuros(till, 30);
        await button(till, 'Zatvori smjenu').last().click();
        await till.getByText('Izbrojeno odgovara očekivanom.').waitFor({ timeout: WAIT });
      },
    );

    await step('13', "the cafe's Analytics and Menu", owner, async () => {
      await menu(owner, 'Analytics').click();
      await owner.waitForURL(/analytics$/);
      await kpi(owner, 'Sales').waitFor({ timeout: WAIT });
      const sales = (await kpi(owner, 'Sales').textContent()).trim();
      await owner
        .getByRole('list', { name: /Sales by category/ })
        .getByRole('listitem')
        .first()
        .waitFor({ timeout: WAIT });
      await owner.getByRole('combobox', { name: 'Break down by' }).click();
      await owner.getByRole('option', { name: 'By time of day' }).click();
      await owner
        .getByRole('list', { name: /by time of day/ })
        .getByText('Morning', { exact: true })
        .waitFor({ timeout: WAIT });
      const busiest = (
        await owner
          .getByText(/busiest:/)
          .first()
          .textContent()
      ).replace(/.*busiest: /, '');
      await owner.getByRole('tab', { name: 'Products' }).click();
      await owner.getByRole('columnheader', { name: /Share of sales/ }).waitFor();
      await menu(owner, 'Menu').click();
      await owner.getByRole('columnheader', { name: /Sold, 28 days/ }).waitFor({ timeout: WAIT });
      return `${sales} in four weeks; busiest ${busiest}`;
    });
  });

  await part('restaurant', async () => {
    await step(
      '14',
      "the restaurant: Today's service, the floor, and a table's bill",
      owner,
      async () => {
        await switchTo(owner, 'Restoran Dunav');
        await owner.getByRole('heading', { name: "Today's service" }).waitFor({ timeout: WAIT });
        const services = owner.getByRole('table', { name: 'Sales by service period' });
        await services.getByText('Dinner', { exact: true }).waitFor({ timeout: WAIT });
        const running = (await rowsOf(services)).filter((row) => row.includes('In service')).length;
        expect(running <= 1, 'more than one service is running');
        await owner
          .getByText('3 tables with a bill open · 9 tables free')
          .waitFor({ timeout: WAIT });
        await owner.getByRole('link', { name: 'Open the floor plan' }).click();
        await owner.waitForURL(/\/floor$/);
        await kpiReads(owner, 'Tables free', '9 of 12');
        await kpiReads(owner, 'On open bills', '€149.00');
        await owner.getByRole('button', { name: /^Table 7, 6 seats, Occupied, €90\.00/ }).click();
        const bill = owner.getByRole('list', { name: 'What is on table 7' });
        await bill.waitFor({ timeout: WAIT });
        expect(
          (await bill.getByRole('listitem').count()) === 4,
          'table 7 does not list four articles',
        );
        await owner.getByRole('tab', { name: 'Terasa' }).click();
        await owner
          .getByRole('button', { name: /^Table T2, 4 seats, Occupied, €15\.00/ })
          .waitFor();
      },
    );

    await step(
      '15',
      "the restaurant's Menu by section and Analytics by service period",
      owner,
      async () => {
        await menu(owner, 'Menu').click();
        await owner.getByRole('columnheader', { name: /Section/ }).waitFor({ timeout: WAIT });
        await menu(owner, 'Analytics').click();
        await owner.waitForURL(/analytics$/);
        await owner.getByRole('combobox', { name: 'Break down by' }).click();
        await owner.getByRole('option', { name: 'By service period' }).click();
        await owner
          .getByRole('list', { name: /by service period/ })
          .getByText('Dinner', { exact: true })
          .waitFor({ timeout: WAIT });
      },
    );
  });

  await part('hotel', async () => {
    let arrivalsBefore = '';
    await step('16', "the hotel's Today for the owner, with both outlets", owner, async () => {
      await switchTo(owner, 'Hotel Dunav');
      await kpi(owner, 'Arrivals').waitFor({ timeout: WAIT });
      for (const label of ['Occupancy', 'ADR', 'RevPAR', 'Departures', 'In-house guests']) {
        await kpi(owner, label).waitFor({ timeout: WAIT });
      }
      for (const outlet of ['Lobby bar', 'Restoran Dunav']) {
        await owner.getByRole('main').getByText(outlet, { exact: true }).first().waitFor();
      }
      arrivalsBefore = await owner
        .locator('[data-slot="kpi-card"][aria-label="Arrivals"]')
        .textContent();
      return `occupancy tonight ${(await kpi(owner, 'Occupancy').textContent()).trim()}`;
    });

    const desk = await (await context({ width: 1366, height: 1000 })).newPage();
    await step(
      '17',
      'the receptionist lands on the Front desk and sees no takings',
      desk,
      async () => {
        await signIn(desk, 'reception', /front-desk/);
        for (const tab of ['Arrivals', 'In house', 'Departures', 'To register', 'Unpaid']) {
          await desk.getByRole('tab', { name: new RegExp(`^${tab}`) }).waitFor({ timeout: WAIT });
        }
        const links = await desk.getByRole('navigation').getByRole('link').allTextContents();
        expect(
          !links.some((link) => /Today|Revenue/.test(link)),
          `her menu has ${links.join(', ')}`,
        );
        return `menu: ${links.join(', ')}`;
      },
    );

    await step('18', 'a guest due in is checked in, and the owner sees it', desk, async () => {
      const row = desk
        .getByRole('row')
        .filter({ has: desk.getByRole('button', { name: 'Check in' }) })
        .first();
      await row.waitFor({ timeout: WAIT });
      await row.getByRole('button', { name: 'Check in' }).click();
      const dialog = desk.getByRole('dialog');
      await dialog.getByRole('button', { name: 'Check in' }).click();
      await dialog.waitFor({ state: 'hidden', timeout: WAIT });
      await owner.waitForFunction(
        (before) =>
          document.querySelector('[data-slot="kpi-card"][aria-label="Arrivals"]')?.textContent !==
          before,
        arrivalsBefore,
        { timeout: SOON },
      );
    });

    await step(
      '19',
      'the stay is on To register; a guest is entered and reported at once',
      desk,
      async () => {
        await desk.getByRole('tab', { name: /^To register/ }).click();
        await desk.getByRole('link', { name: 'Enter guests' }).first().click();
        await desk.waitForURL(/reservations\?record=/);
        const drawer = desk.getByRole('dialog');
        await drawer.getByRole('button', { name: /Add guest/ }).click();
        const form = desk.getByRole('dialog').last();
        await form.getByLabel('Given name').fill('Proba');
        await form.getByLabel('Surname').fill('Generalna');
        await form.getByRole('combobox', { name: 'Sex' }).click();
        await desk.getByRole('option').first().click();
        await form.getByLabel('Date of birth').fill('1985-06-15');
        await form.getByRole('combobox', { name: 'Citizenship' }).click();
        await desk.getByRole('option', { name: 'Croatia' }).first().click();
        await form.getByLabel('Town of birth').fill('Osijek');
        await form.getByLabel('Town they live in').fill('Osijek');
        await form.getByRole('combobox', { name: 'Document', exact: true }).click();
        await desk.getByRole('option').first().click();
        await form.getByLabel('Document number').fill(`GP${Date.now() % 100000000}`);
        await form.getByRole('button', { name: 'Add guest' }).click();
        await form.getByLabel('Given name').waitFor({ state: 'hidden', timeout: WAIT });
        const guests = desk.getByRole('dialog');
        await guests
          .getByText(/reported/i)
          .first()
          .waitFor({ timeout: WAIT });
        await guests
          .getByText(/simulated/i)
          .first()
          .waitFor();
        await desk.keyboard.press('Escape');
      },
    );

    let leftRoom = '';
    await step(
      '20',
      'a guest due out is checked out and pays, as Marta with no PIN',
      desk,
      async () => {
        await menu(desk, 'Front desk').click();
        await desk.getByRole('tab', { name: /^Departures/ }).click();
        const row = desk
          .getByRole('row')
          .filter({ has: desk.getByRole('button', { name: 'Check out' }) })
          .first();
        await row.waitFor({ timeout: WAIT });
        leftRoom = ((await row.textContent()) ?? '').match(/Room\s*(\d+)/)?.[1] ?? '';
        expect(leftRoom !== '', 'the departure names no room');
        await row.getByRole('button', { name: 'Check out' }).click();
        const dialog = desk.getByRole('dialog');
        await dialog.getByText(/Marta \(demo\) \(you\)/).waitFor({ timeout: WAIT });
        const take = dialog.getByRole('button', { name: /^Take .* and check out$/ });
        await take.waitFor({ timeout: WAIT });
        const amount = ((await take.textContent()) ?? '')
          .replace(/^Take /, '')
          .replace(/ and check out$/, '');
        await take.click();
        await dialog.waitFor({ state: 'hidden', timeout: 30_000 });
        return `room ${leftRoom}, ${amount}`;
      },
    );

    await step(
      '21',
      'the bill of a guest in the house: a charge added and taken off',
      desk,
      async () => {
        await desk.getByRole('tab', { name: /^In house/ }).click();
        await desk.getByRole('link', { name: 'Guest bill' }).first().click();
        await desk.waitForURL(/\/bill$/);
        await desk.getByRole('button', { name: 'Add charge' }).click();
        const form = desk.getByRole('dialog');
        await form.getByLabel('Description').fill('Rehearsal');
        await form.getByLabel('Amount, EUR').fill('5');
        await form.getByRole('button', { name: 'Add charge' }).click();
        await form.waitFor({ state: 'hidden', timeout: WAIT });
        const charge = desk.getByRole('row').filter({ hasText: 'Rehearsal' }).first();
        await charge.waitFor({ timeout: WAIT });
        await charge.click();
        const off = desk.getByRole('dialog');
        await off.getByLabel('Reason').fill('Entered for the rehearsal');
        await off.getByRole('button', { name: 'Take off the bill' }).click();
        await off.waitFor({ state: 'hidden', timeout: WAIT });
      },
    );

    await step(
      '22',
      'housekeeping: the room just left is to clean, and is given to Jasna',
      owner,
      async () => {
        await menu(owner, 'Housekeeping').click();
        await owner.waitForURL(/housekeeping/);
        const task = owner.locator(`[data-slot="board-card"][aria-label^="Room ${leftRoom},"]`);
        await task.waitFor({ timeout: WAIT });
        await task.click();
        const drawer = owner.getByRole('dialog');
        await drawer.getByText('Not assigned').first().waitFor({ timeout: WAIT });
        await drawer.getByRole('combobox', { name: 'Assign to' }).click();
        await owner.getByRole('option', { name: /Jasna \(demo\)/ }).click();
        await drawer.getByText('Jasna (demo)').first().waitFor({ timeout: WAIT });
        await owner.keyboard.press('Escape');
      },
    );

    const phone = await (await context({ width: 400, height: 850 })).newPage();
    await step(
      '23',
      'My rooms: Jasna starts and completes the room, and the board has it to inspect',
      phone,
      async () => {
        await signIn(phone, 'housekeeping', /housekeeping/);
        await phone.getByRole('heading', { name: 'My rooms' }).waitFor({ timeout: WAIT });
        const room = phone.locator(`[data-slot="my-room"][aria-label^="Room ${leftRoom},"]`);
        await room.waitFor({ timeout: WAIT });
        await room.click();
        await phone.getByRole('button', { name: 'Start cleaning' }).click();
        await phone.getByRole('button', { name: 'Complete room' }).click();
        await phone
          .getByRole('button', { name: 'Complete room' })
          .waitFor({ state: 'hidden', timeout: WAIT });
        // The supervisor's board is read again here, as the presenter's would be on the next look.
        await owner.reload();
        const task = owner.locator(`[data-slot="board-card"][aria-label^="Room ${leftRoom},"]`);
        await task.waitFor({ timeout: WAIT });
        await task.click();
        await owner
          .getByRole('dialog')
          .getByText('Jasna (demo)')
          .first()
          .waitFor({ timeout: WAIT });
        await owner
          .getByRole('dialog')
          .getByRole('button', { name: /inspect/i })
          .waitFor({ timeout: WAIT });
        await owner.keyboard.press('Escape');
      },
    );

    await step('24', "the hotel's Revenue: three figures and four tabs", owner, async () => {
      await menu(owner, 'Revenue').click();
      await owner.waitForURL(/revenue$/);
      await kpi(owner, 'ADR').waitFor({ timeout: WAIT });
      await owner.getByRole('tab', { name: 'Pickup and pace' }).click();
      const pace = owner.getByRole('table', { name: 'Pickup and booking pace by week' });
      await pace.getByRole('row').nth(8).waitFor({ timeout: WAIT });
      await owner.getByRole('tab', { name: /Channels/ }).click();
      await owner.getByRole('table', { name: 'Channel performance' }).waitFor();
      await owner.getByRole('tab', { name: /Rate plans/ }).click();
      await owner.getByRole('table', { name: 'Rate plans' }).waitFor();
      return `occupancy ${(await kpi(owner, 'Occupancy').textContent()).trim()}, ADR ${(await kpi(owner, 'ADR').textContent()).trim()}`;
    });
  });

  // The reception's shift (R1 to R5): the handover it starts with, a guest's
  // request said once, a fault from the room to the technician, and the note
  // it leaves. It signs its own people in, so it can be run alone.
  await part('reception', async () => {
    // What this run types, so that a second run on the same database finds its own.
    const stamp = Date.now() % 100000;
    const towels = `2, rehearsal ${stamp}`;
    const fault = `Tap drips, rehearsal ${stamp}`;
    const kind = `Hair dryer, rehearsal ${stamp}`;
    const note = `Rehearsal ${stamp}: the late arrival for room 104 called, they come after 23:00.`;

    const desk = await (await context({ width: 1366, height: 1000 })).newPage();
    // The two phones are opened when their turn comes and closed after it:
    // with the owner and the reception, three windows at most.
    const phoneWindow = () => browser.newContext({ viewport: { width: 400, height: 850 } });
    const drawer = (page) => page.locator('[data-slot="record-drawer"]');
    const taskRow = (page, text) =>
      page.locator('[data-slot="data-table"]').getByRole('row').filter({ hasText: text });
    const notes = (page) => page.locator('[data-slot="handover-note"]');
    const unreadNotes = (page) =>
      notes(page).filter({ has: page.getByRole('button', { name: 'Mark as read' }) });
    const handoverLine = (page) => page.locator('[data-slot="handover-line"]');
    // The bell in the top bar: its count, its lines, and the small notice an arrival shows.
    const bell = (page) => page.locator('[data-slot="notifications-trigger"]');
    const bellPanel = (page) =>
      page.locator('[data-slot="popover-content"]').filter({ hasText: 'Notifications' });
    const bellLines = (page) => bellPanel(page).locator('[data-slot="exception-list"] li');
    const notices = (page) => page.locator('[data-sonner-toast]');
    const bellCount = async (page) =>
      Number(((await bell(page).getAttribute('aria-label')) ?? '').match(/(\d+) open/)?.[1] ?? 0);
    /** Opens the bell and waits until it has read its lines. */
    const openBell = async (page) => {
      await bell(page).click();
      await bellPanel(page)
        .locator('[data-slot="exception-list"], [data-slot="empty-state"]')
        .first()
        .waitFor({ timeout: WAIT });
    };
    const closeBell = async (page) => {
      await page.keyboard.press('Escape');
      await bellPanel(page).waitFor({ state: 'hidden', timeout: WAIT });
    };
    /** A screen of the hotel on a phone, by its address: the bar at the bottom has the same links. */
    const openOnPhone = async (page, path) => {
      await page.goto(page.url().replace(/\/unit\/([^/]+)\/.*$/, `/unit/$1/${path}`));
    };
    const choose = async (page, scope, label, option) => {
      await scope.getByRole('combobox', { name: label }).click();
      await page.getByRole('option', { name: option }).first().click();
    };
    let occupied = '';
    let faulty = '';

    await step(
      'R1',
      'the Front desk says a note of the last shift is unread; the receptionist reads it',
      desk,
      async () => {
        await signIn(desk, 'reception', /front-desk/);
        await handoverLine(desk).waitFor({ timeout: WAIT });
        const said = ((await handoverLine(desk).textContent()) ?? '').replace(/\s+/g, ' ').trim();
        expect(/handover notes? from the last shift not read yet/.test(said), `it reads "${said}"`);
        await handoverLine(desk).click();
        await desk.waitForURL(/\/tasks\?tab=handover/);
        await unreadNotes(desk).first().waitFor({ timeout: WAIT });
        // Housekeeping's note is not the reception's to read.
        expect(
          (await notes(desk).filter({ hasText: 'linen delivery' }).count()) === 0,
          "housekeeping's note is on the reception's list",
        );
        while ((await unreadNotes(desk).count()) > 0) {
          const left = await unreadNotes(desk).count();
          await unreadNotes(desk).first().getByRole('button', { name: 'Mark as read' }).click();
          await desk.waitForFunction(
            (before) =>
              [...document.querySelectorAll('[data-slot="handover-note"]')].filter((entry) =>
                entry.textContent?.includes('Mark as read'),
              ).length < before,
            left,
            { timeout: WAIT },
          );
        }
        await notes(desk).filter({ hasText: 'Read by Marta (demo)' }).first().waitFor();
        await menu(desk, 'Front desk').click();
        await desk.locator('[data-slot="front-desk"]').waitFor({ timeout: WAIT });
        await handoverLine(desk).waitFor({ state: 'hidden', timeout: SOON });
        return said.replace(/Read$/, '').trim();
      },
    );

    const housekeeping = await phoneWindow();
    windows.push(housekeeping);
    const phone = await housekeeping.newPage();
    await step(
      'R2',
      "a guest asks for towels: said once at the desk, the housekeeper's phone rings, and the desk is told when it is done",
      desk,
      async () => {
        // Her phone is signed in and on another screen: what waits on the bell now was not announced.
        await signIn(phone, 'housekeeping', /housekeeping/);
        await openBell(phone);
        const waiting = await bellCount(phone);
        await closeBell(phone);
        expect((await notices(phone).count()) === 0, 'the phone showed a notice at sign-in');

        await menu(desk, 'Rooms').click();
        const tile = desk.locator('[data-slot="room-tile"][aria-label$=", Occupied"]').first();
        await tile.waitFor({ timeout: WAIT });
        occupied = ((await tile.getAttribute('aria-label')) ?? '').match(/Room (\d+)/)?.[1] ?? '';
        expect(occupied !== '', 'the occupied room names no number');
        await tile.click();
        const requests = drawer(desk).locator('[data-slot="requests"]');
        await requests.getByRole('button', { name: 'Add request' }).click();
        const form = desk
          .getByRole('dialog')
          .filter({ hasText: `Add a request for room ${occupied}` });
        await choose(desk, form, 'What is asked?', /^Extra towels/);
        await form.getByLabel('Anything more').fill(towels);
        await form.getByRole('button', { name: 'Add request' }).click();
        await form.waitFor({ state: 'hidden', timeout: WAIT });
        await requests.getByText(`Extra towels: ${towels}`).waitFor({ timeout: WAIT });

        // The phone is told within seconds: a notice with the room, one more on the bell and in the tab's title.
        await notices(phone)
          .filter({ hasText: `New: Extra towels · Room ${occupied}` })
          .waitFor({ timeout: SOON });
        expect(
          (await bellCount(phone)) === waiting + 1,
          `the phone's bell says ${await bellCount(phone)}, expected ${waiting + 1}`,
        );
        expect(
          (await phone.title()).startsWith(`(${waiting + 1}) `),
          `the phone's title is "${await phone.title()}"`,
        );

        // The bell's line opens the task, with the room and nothing that leads to the guest.
        await openBell(phone);
        await bellLines(phone)
          .filter({ hasText: 'Extra towels' })
          .filter({ hasText: `Room ${occupied} ·` })
          .first()
          .getByRole('link')
          .click();
        await phone.waitForURL(/\/tasks\?record=/, { timeout: WAIT });
        await drawer(phone).getByText(towels).first().waitFor({ timeout: WAIT });
        expect(
          (await drawer(phone)
            .getByRole('link', { name: /reservation/i })
            .count()) === 0,
          'the housekeeper is linked to the stay',
        );
        await drawer(phone).getByRole('button', { name: 'Start', exact: true }).click();
        await drawer(phone).getByText('In progress').first().waitFor({ timeout: WAIT });
        await drawer(phone).getByRole('button', { name: 'Mark as done' }).click();
        await drawer(phone).getByText('Done').first().waitFor({ timeout: WAIT });
        await phone.keyboard.press('Escape');
        const row = ((await taskRow(phone, towels).textContent()) ?? '').replace(/\s+/g, ' ');
        expect(new RegExp(`Room ${occupied}`).test(row), `her row reads "${row}"`);
        expect(
          (await bellCount(phone)) === waiting,
          `the phone's bell still says ${await bellCount(phone)} after the task was started`,
        );

        // And back at the desk, without a reload: who did it, in the room's drawer and on the bell.
        const mine = requests.locator('li').filter({ hasText: towels });
        await mine.filter({ hasText: /Jasna \(demo\).*done at/ }).waitFor({ timeout: SOON });
        await desk.keyboard.press('Escape');
        await openBell(desk);
        const done = bellLines(desk).filter({ hasText: 'Done: Extra towels' }).first();
        await done.waitFor({ timeout: SOON });
        const said = ((await done.textContent()) ?? '').replace(/\s+/g, ' ');
        expect(said.includes(`Room ${occupied} · Jasna (demo)`), `the desk's bell reads "${said}"`);
        await closeBell(desk);
        return `room ${occupied}`;
      },
    );

    await step(
      'R2a',
      'a guest in the house stays a night longer, or the reception is told who holds the room',
      desk,
      async () => {
        // The presenter clicks the guest on the booking chart; here the stay is found by its bill's link.
        await menu(desk, 'Front desk').click();
        await desk.getByRole('tab', { name: /^In house/ }).click();
        const bill = desk.getByRole('link', { name: 'Guest bill' }).first();
        await bill.waitFor({ timeout: WAIT });
        const stayId = ((await bill.getAttribute('href')) ?? '').match(
          /reservations\/([^/]+)\/bill/,
        )?.[1];
        expect(stayId !== undefined, 'the guest in the house has no bill link');
        await desk.goto(
          desk.url().replace(/\/unit\/([^/]+)\/.*$/, `/unit/$1/reservations?record=${stayId}`),
        );
        const nightsNow = Number(
          await drawer(desk)
            .locator('dt')
            .filter({ hasText: /^Nights$/ })
            .locator('xpath=following-sibling::dd')
            .first()
            .textContent(),
        );
        expect(Number.isInteger(nightsNow) && nightsNow > 0, 'the stay shows no nights');
        await drawer(desk).getByRole('button', { name: 'Extend or shorten stay' }).click();
        const form = desk.getByRole('dialog').filter({ hasText: 'Extend or shorten the stay' });
        await form.getByRole('combobox', { name: 'Nights' }).click();
        const longer = desk.getByRole('option', { name: `${nightsNow + 1} nights`, exact: true });
        // A guest past their departure date is offered only stays that reach today.
        if ((await longer.count()) > 0) await longer.click();
        else await desk.getByRole('option').first().click();
        await form.getByText(/nights? at .+ = .+ with VAT/).waitFor({ timeout: WAIT });
        await form.getByRole('button', { name: 'Change the departure' }).click();
        // Either the stay is longer, or the room is held and the refusal says by whom.
        const refusal = form.getByRole('alert');
        await Promise.race([
          form.waitFor({ state: 'hidden', timeout: WAIT }),
          refusal.waitFor({ timeout: WAIT }),
        ]);
        if ((await refusal.count()) > 0) {
          const said = ((await refusal.textContent()) ?? '').replace(/\s+/g, ' ');
          expect(/is held for one of those nights by reservations? R-\d{5}/.test(said), said);
          await form.getByRole('button', { name: 'Cancel' }).click();
          await form.waitFor({ state: 'hidden', timeout: WAIT });
          await desk.keyboard.press('Escape');
          return 'refused: the room is held, and the refusal names the reservation';
        }
        await drawer(desk).locator('[data-slot="stay-changes"]').waitFor({ timeout: WAIT });
        await desk.keyboard.press('Escape');
        return 'a night longer';
      },
    );

    await step(
      'R2b',
      'the hotel adds its own kind of request, and the reception is offered it at once',
      owner,
      async () => {
        if ((await owner.getByRole('button', { name: /Context: Hotel Dunav/ }).count()) === 0) {
          await switchTo(owner, 'Hotel Dunav');
        }
        await menu(owner, 'Tasks').click();
        await owner.getByRole('tab', { name: /^Request types/ }).click();
        const offered = owner.locator('[data-slot="request-type"][data-active="true"]');
        await offered.first().waitFor({ timeout: WAIT });
        const before = await offered.count();
        await owner.getByRole('button', { name: 'Add request type' }).click();
        const form = owner.getByRole('dialog').filter({ hasText: 'Add request type' });
        await form.getByLabel('What do guests ask for?').fill(kind);
        await choose(owner, form, 'Department', 'Housekeeping');
        await choose(owner, form, 'Due within', '20 min');
        await form.getByRole('button', { name: 'Add request type' }).click();
        await form.waitFor({ state: 'hidden', timeout: WAIT });
        const added = owner.locator('[data-slot="request-type"]').filter({ hasText: kind });
        await added.waitFor({ timeout: WAIT });
        expect((await offered.count()) === before + 1, 'the list did not grow by one');
        const last = ((await offered.last().textContent()) ?? '').replace(/\s+/g, ' ');
        expect(
          last.includes(kind) && last.includes('Housekeeping · Normal · due within 20 min'),
          `the last request type reads "${last}"`,
        );

        // At the reception, a room's form offers it at once, at the end of its list.
        await menu(desk, 'Rooms').click();
        const tile = desk.locator('[data-slot="room-tile"][aria-label$=", Occupied"]').first();
        await tile.waitFor({ timeout: WAIT });
        await tile.click();
        const requests = drawer(desk).locator('[data-slot="requests"]');
        await requests.getByRole('button', { name: 'Add request' }).click();
        const request = desk.getByRole('dialog').filter({ hasText: 'Add a request for room' });
        await request.getByRole('combobox', { name: 'What is asked?' }).click();
        await desk
          .getByRole('option', { name: `${kind} · Housekeeping` })
          .waitFor({ timeout: WAIT });
        const options = await desk.getByRole('option').allTextContents();
        expect(
          (options.at(-1) ?? '').includes(kind),
          `the last request on offer is "${options.at(-1)}"`,
        );
        await desk.keyboard.press('Escape');
        await request.getByRole('button', { name: 'Cancel' }).click();
        await request.waitFor({ state: 'hidden', timeout: WAIT });
        await desk.keyboard.press('Escape');

        // Nothing is deleted, so the rehearsal's kind is switched off again: the list offers what it did.
        await added.getByRole('button', { name: 'Switch off' }).click();
        await owner
          .locator('[data-slot="request-type"][data-active="false"]')
          .filter({ hasText: kind })
          .waitFor({ timeout: WAIT });
        expect((await offered.count()) === before, 'the list is not back to what it offered');
        return `${before} kinds on offer, one added and switched off again`;
      },
    );

    await step(
      'R3',
      "something is broken: from the housekeeper's room to the technician, and the reception sees it",
      desk,
      async () => {
        await openOnPhone(phone, 'housekeeping');
        await phone.locator('[data-slot="my-rooms"]').first().waitFor({ timeout: WAIT });
        // A room she still has to clean: "Report an issue" is on the room she is in.
        const toClean = phone.locator(
          '[data-slot="my-room"]:is([data-status="pending"], [data-status="in-progress"])',
        );
        await toClean
          .first()
          .waitFor({ timeout: 5_000 })
          .catch(() => {});
        let where = 'from the room she is cleaning';
        if ((await toClean.count()) > 0) {
          const room = toClean.first();
          faulty = ((await room.getAttribute('aria-label')) ?? '').match(/Room (\d+)/)?.[1] ?? '';
          expect(faulty !== '', 'the room being cleaned names no number');
          await room.click();
          await phone.getByRole('button', { name: 'Report an issue' }).click();
          const form = phone.getByRole('dialog');
          await form.getByText(`Report an issue in room ${faulty}`).waitFor({ timeout: WAIT });
          await form.getByLabel('What is wrong').fill(fault);
          await choose(phone, form, 'How urgent', 'High');
          await form.getByRole('button', { name: 'Report issue' }).click();
          await form.waitFor({ state: 'hidden', timeout: WAIT });
        } else {
          // Her list is empty: the reception reports it from the room, as the runbook says.
          where = 'at the reception, the housekeeper having no room to clean';
          await menu(desk, 'Rooms').click();
          const tile = desk.locator('[data-slot="room-tile"][aria-label$=", Clean"]').first();
          await tile.waitFor({ timeout: WAIT });
          faulty = ((await tile.getAttribute('aria-label')) ?? '').match(/Room (\d+)/)?.[1] ?? '';
          await tile.click();
          await drawer(desk).getByRole('button', { name: 'Report a fault' }).click();
          const form = desk
            .getByRole('dialog')
            .filter({ hasText: `Report an issue in room ${faulty}` });
          await form.getByLabel('What is wrong').fill(fault);
          await choose(desk, form, 'How urgent', 'High');
          await form.getByRole('button', { name: 'Report issue' }).click();
          await form.waitFor({ state: 'hidden', timeout: WAIT });
          await desk.keyboard.press('Escape');
        }
        await housekeeping.close();

        // The technician opens Tasks and nothing else, and has it with its room.
        const maintenance = await phoneWindow();
        windows.push(maintenance);
        const toolbox = await maintenance.newPage();
        await signIn(toolbox, 'maintenance', /\/tasks/);
        await taskRow(toolbox, fault).waitFor({ timeout: SOON });
        const row = ((await taskRow(toolbox, fault).textContent()) ?? '').replace(/\s+/g, ' ');
        expect(new RegExp(`Room ${faulty}`).test(row), `his row reads "${row}"`);
        await taskRow(toolbox, fault).click();
        await drawer(toolbox).getByRole('button', { name: 'Start', exact: true }).click();
        await drawer(toolbox).getByText('In progress').first().waitFor({ timeout: WAIT });
        await maintenance.close();

        // The reception finds it on the room.
        await menu(desk, 'Rooms').click();
        await desk.locator(`[data-slot="room-tile"][aria-label^="Room ${faulty},"]`).click();
        await drawer(desk).getByRole('tab', { name: 'Maintenance' }).click();
        const onRoom = drawer(desk)
          .locator('[data-slot="room-faults"] li')
          .filter({ hasText: fault });
        await onRoom
          .filter({ hasText: /Stjepan \(demo\)/ })
          .filter({ hasText: 'In progress' })
          .waitFor({ timeout: SOON });
        await desk.keyboard.press('Escape');
        return `room ${faulty}, high, reported ${where}`;
      },
    );

    await step(
      'R4',
      "whoever runs the hotel: Maintenance, the fault's room with the reason filled in, and every department's tasks",
      owner,
      async () => {
        if ((await owner.getByRole('button', { name: /Context: Hotel Dunav/ }).count()) === 0) {
          await switchTo(owner, 'Hotel Dunav');
        }
        await menu(owner, 'Maintenance').click();
        await owner.waitForURL(/\/maintenance/);
        await taskRow(owner, fault).waitFor({ timeout: WAIT });
        const order = ((await taskRow(owner, fault).textContent()) ?? '').replace(/\s+/g, ' ');
        expect(
          /High/.test(order) && /Stjepan \(demo\)/.test(order) && /In progress/.test(order),
          `the work order reads "${order}"`,
        );
        await taskRow(owner, fault).click();
        await drawer(owner)
          .getByRole('link', { name: `Open room ${faulty}` })
          .click();
        await owner.waitForURL(/\/rooms\?/);
        await drawer(owner).getByRole('button', { name: 'Set out of order' }).click();
        const form = owner
          .getByRole('dialog')
          .filter({ hasText: `Set room ${faulty} out of order` });
        const reason = form.getByLabel('Reason');
        await reason.waitFor({ timeout: WAIT });
        expect((await reason.inputValue()) === fault, 'the reason is not the fault');
        // The room stays in service: the demo shows the form and closes it.
        await form.getByRole('button', { name: 'Cancel' }).click();
        await form.waitFor({ state: 'hidden', timeout: WAIT });
        await owner.keyboard.press('Escape');
        await drawer(owner).waitFor({ state: 'hidden', timeout: WAIT });

        await menu(owner, 'Tasks').click();
        await owner.waitForURL(/\/tasks/);
        await taskRow(owner, towels).filter({ hasText: 'Done' }).waitFor({ timeout: WAIT });
        await taskRow(owner, fault).filter({ hasText: 'In progress' }).waitFor({ timeout: WAIT });
        return `${(await kpi(owner, 'Open tasks').textContent()).trim()} open tasks`;
      },
    );

    await step(
      'R5',
      'the end of the shift: a handover note, which the next shift finds on its Front desk',
      desk,
      async () => {
        await menu(desk, 'Tasks').click();
        await desk.getByRole('tab', { name: /^Handover/ }).click();
        await desk.getByRole('button', { name: 'Write a handover note' }).click();
        const form = desk.getByRole('dialog').filter({ hasText: 'Write a handover note' });
        // A receptionist writes for the front office: nobody is asked which department.
        expect(
          (await form.getByRole('combobox', { name: 'Department' }).count()) === 0,
          'the receptionist is asked for a department',
        );
        await choose(desk, form, 'Shift that is ending', 'Morning');
        await form.getByLabel('What does the next shift need to know?').fill(note);
        await form.getByRole('button', { name: 'Save note' }).click();
        await form.waitFor({ state: 'hidden', timeout: WAIT });
        const written = notes(desk).filter({ hasText: note });
        await written
          .filter({ hasText: /Morning shift.*Marta \(demo\)/ })
          .waitFor({ timeout: WAIT });

        // Whoever runs the hotel reads every department's, each named.
        await owner.getByRole('tab', { name: /^Handover/ }).click();
        await notes(owner)
          .filter({ hasText: note })
          .filter({ hasText: /Front office ·/ })
          .waitFor({ timeout: SOON });
        // And the next shift starts where this one did.
        await menu(desk, 'Front desk').click();
        await handoverLine(desk).waitFor({ timeout: WAIT });
      },
    );
  });

  await part('roles', async () => {
    await step('25', 'Users and roles: one person per role, each at a place', owner, async () => {
      await menu(owner, 'Users and roles').click();
      await owner.waitForURL(/users/);
      for (const role of [
        /Front office at Hotel Dunav/,
        /Housekeeping at Hotel Dunav/,
        /Maintenance at Hotel Dunav/,
        /Till device at Caffe bar Centar/,
      ]) {
        await owner.getByRole('row').filter({ hasText: role }).first().waitFor({ timeout: WAIT });
      }
    });

    await step(
      '26',
      'Employees at the cafe, with the two switches of a person',
      owner,
      async () => {
        await switchTo(owner, 'Caffe bar Centar');
        await menu(owner, 'Employees').click();
        const row = owner.getByRole('row').filter({ hasText: 'Ana (demo)' }).first();
        await row.waitFor({ timeout: WAIT });
        expect(
          (await owner.getByRole('button', { name: /Add employee/ }).count()) > 0,
          '"Add employee" is not offered',
        );
        await row.click();
        const drawer = owner.getByRole('dialog');
        await drawer.getByText('May cancel receipts').waitFor({ timeout: WAIT });
        await drawer.getByText('May take back cash movements').waitFor();
        await owner.keyboard.press('Escape');
      },
    );

    await step('27', 'Organization and Modules', owner, async () => {
      await menu(owner, 'Organization').click();
      for (const venue of ['Caffe bar Centar', 'Hotel Dunav', 'Lobby bar', 'Restoran Dunav']) {
        await owner
          .getByRole('main')
          .getByText(venue, { exact: true })
          .first()
          .waitFor({ timeout: WAIT });
      }
      await menu(owner, 'Modules').click();
      await owner.getByRole('main').getByRole('switch').first().waitFor({ timeout: WAIT });
    });

    await step(
      '28',
      'back to Portfolio: it counts completed days, so today is not on it yet',
      owner,
      async () => {
        await owner.goto(`${WEB}/group`);
        const figure = (card) => card.match(/€[\d,]+/)?.[0];
        const cafe = figure(await portfolioCard(owner, 'Caffe bar Centar'));
        const hotel = figure(await portfolioCard(owner, 'Hotel Dunav'));
        // What was sold and paid today is on each venue's Today. Portfolio ends with yesterday.
        expect(cafe === figure(cafeBefore), `the cafe's card moved to ${cafe}`);
        expect(hotel === figure(hotelBefore), `the hotel's card moved to ${hotel}`);
      },
    );
  });
} finally {
  await browser.close();
  console.info(report.join('\n'));
  console.info(failed === 0 ? '\nEvery step passed.' : `\n${failed} step(s) failed.`);
}
process.exit(failed === 0 ? 0 : 1);
