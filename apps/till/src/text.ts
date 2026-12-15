/**
 * Every word the till shows, in one place, so that a second language is one
 * more file like this and not a search through the screens.
 *
 * Croatian, because the people at the till are the staff of Croatian venues
 * (decided with the user on 2026-12-09). The owner's app stays English
 * (ADR 0021). The product's name is a name and is not translated.
 *
 * Three habits keep the sentences right whatever is put into them:
 * - a person's or an article's name never stands inside a sentence where it
 *   would need a case ending; it stands after a colon or a dash;
 * - nothing says "otvorio" or "otvorila" about a person whose name is all we
 *   know;
 * - pieces are "kom", which has one form for every number.
 *
 * Buttons speak to the till ("Otvori smjenu"); sentences speak to the person,
 * politely ("Prebrojite gotovinu").
 *
 * The sentence the law prescribes for a receipt no tax authority has seen
 * comes from the server and is shown as it comes.
 */
export const text = {
  product: 'AIDEA Till',
  loading: 'Trenutak…',
  retry: 'Pokušaj ponovno',
  back: 'Natrag',
  cancel: 'Odustani',

  signIn: {
    title: 'Prijava tableta',
    hint: 'Upišite e-poštu i lozinku računa pod kojim ovaj tablet radi. Djelatnici se nakon toga prijavljuju svojim PIN-om.',
    email: 'E-pošta',
    password: 'Lozinka',
    submit: 'Prijavi tablet',
    missingEmail: 'Upišite e-poštu.',
    missingPassword: 'Upišite lozinku.',
    notConfigured: 'Ovaj tablet je pokrenut bez postavki za prijavu. Obratite se osobi koja ga je postavila.',
    failed: 'Prijava nije dovršena. Pokušajte ponovno.',
    // Why the shared sign-in refused, by the reason it gives.
    refused: 'E-pošta ili lozinka nisu ispravne.',
    unreachable: 'Služba za prijavu nije dostupna. Provjerite vezu i pokušajte ponovno.',
  },

  setup: {
    venueTitle: 'U kojem je objektu ovaj tablet?',
    venueHint: 'Prikazani su samo objekti s uključenom blagajnom.',
    noVenues: 'Nijedan objekt ove organizacije nema uključenu blagajnu.',
    registerTitle: 'Na kojoj je blagajni ovaj tablet?',
    registerHint: 'Blagajna određuje brojeve računa. Odaberite onu na kojoj ovaj tablet stoji.',
    noRegisters: 'Ovaj objekt još nema blagajnu. Dodaje se u postavkama blagajne.',
    cannotSell: 'Prodaja još nije moguća',
    cannotSellHint: 'Ova blagajna nije spremna: možda je isključena ili nema konto za gotovinu.',
    otherVenue: 'Drugi objekt',
    signOut: 'Odjavi tablet',
  },

  staffLogin: {
    title: 'Tko je na blagajni?',
    hint: 'Dodirnite svoje ime pa upišite PIN.',
    noStaff: 'Još nitko nije postavljen za rad u ovom objektu.',
    pinFor: (name: string) => `${name} – upišite PIN`,
    pinHint: '4 do 8 znamenki',
    // For a screen reader: how much of the PIN is in, never the PIN.
    pinEntered: (count: number) => `Upisano znamenki: ${count}`,
    submit: 'Prijava',
    // "pokušaja" is the form for two, three, four and for five or more alike.
    wrongPin: (attemptsLeft: number) => (attemptsLeft === 1 ? 'PIN nije ispravan. Još jedan pokušaj.' : `PIN nije ispravan. Još ${attemptsLeft} pokušaja.`),
    locked: (time: string) => `Previše pogrešnih PIN-ova. Pokušajte ponovno nakon ${time}.`,
    notHere: 'Ova osoba se ne može prijaviti u ovom objektu.',
    changeRegister: 'Promijeni objekt ili blagajnu',
  },

  keypad: {
    backspace: 'Obriši zadnju znamenku',
  },

  shift: {
    openTitle: 'Otvaranje smjene',
    openHint: 'Prebrojite gotovinu u ladici i upišite iznos. Smjena počinje s tim iznosom.',
    open: 'Otvori smjenu',
    float: 'Gotovina u ladici',
    closeTitle: 'Zatvaranje smjene',
    closeHint: 'Prebrojite gotovinu u ladici i upišite koliko ste izbrojili.',
    counted: 'Izbrojena gotovina',
    close: 'Zatvori smjenu',
    noteLabel: 'Što objašnjava razliku?',
    noteNeeded: (expected: string, counted: string) =>
      `U ladici bi trebalo biti ${expected}, a izbrojili ste ${counted}. Napišite što objašnjava razliku ili prebrojite ponovno.`,
    recount: 'Prebroji ponovno',
    closedTitle: 'Smjena je zatvorena',
    expected: 'Trebalo bi biti u ladici',
    difference: 'Razlika',
    noDifference: 'Izbrojeno odgovara očekivanom.',
    openedBy: (name: string, time: string) => `Smjena otvorena u ${time} – ${name}`,
    sales: 'Računi',
    cancellations: 'Storna',
    total: 'Ukupno',
    cash: 'Gotovina',
    card: 'Kartica',
    perPerson: 'Po djelatniku',
    startNext: 'Otvori sljedeću smjenu',
    // A tab is no cash: tables stay open across a change of shift.
    openTables: (count: number) => `Otvoreni stolovi: ${count}. Ostaju otvoreni i za sljedeću smjenu.`,
    // Cash that moved without a sale, as it changed what the drawer holds.
    movements: { to_safe: 'Odneseno u sef', from_safe: 'Doneseno iz sefa', paid_out: 'Isplaćeno' },
  },

  sale: {
    articles: 'Artikli',
    ticket: 'Narudžba',
    emptyTicket: 'Dodirnite artikl za početak prodaje.',
    leftOut: (names: string) => `Više nije u prodaji i izostavljeno: ${names}.`,
    noArticles: 'Ovaj objekt još nema ništa na cjeniku.',
    noArticlesInGroup: 'U ovoj grupi nema artikala.',
    allGroups: 'Sve',
    total: 'Ukupno',
    pieces: (count: number) => `${count} kom`,
    payCash: 'Gotovina',
    payCard: 'Kartica',
    clear: 'Isprazni',
    sending: 'Izdavanje računa…',
    fewer: (name: string) => `Jedan manje: ${name}`,
    more: (name: string) => `Jedan više: ${name}`,
    remove: (name: string) => `Ukloni: ${name}`,
  },

  receipt: {
    title: 'Račun',
    number: 'Broj',
    issued: 'Izdan',
    operator: 'Operater',
    paidBy: { cash: 'Plaćeno gotovinom', card: 'Plaćeno karticom' },
    net: 'Osnovica',
    vat: (rate: string) => `PDV ${rate}`,
    consumptionTax: (rate: string) => `Porez na potrošnju ${rate}`,
    total: 'Ukupno',
    zki: 'ZKI',
    jir: 'JIR',
    pending: 'Još nije dostavljeno na fiskalizaciju. Račun vrijedi; slanje će se ponoviti.',
    next: 'Nova prodaja',
    backToTables: 'Natrag na stolove',
    cancellation: 'Storno',
    cancels: (number: string) => `Stornira račun ${number}`,
    reason: 'Razlog',
    cancelledBy: (number: string, time: string) => `Storniran računom ${number}, ${time}`,
  },

  receipts: {
    title: 'Računi ove blagajne',
    hint: 'Najnoviji su prvi. Dodirnite račun da biste ga pogledali ili stornirali.',
    none: 'Ova blagajna još nije izdala nijedan račun.',
    earlier: 'Prikaži ranije',
    beforeThisShift: 'Prije ove smjene',
    cancelled: 'Storniran',
    cancellation: 'Storno',
    paidBy: { cash: 'Gotovina', card: 'Kartica' },
    backToTill: 'Natrag na prodaju',
    backToList: 'Natrag na račune',
  },

  cancelReceipt: {
    action: 'Storniraj račun',
    title: (number: string) => `Stornirati račun ${number}?`,
    hint: 'Sam račun ostaje kakav jest. Izdaje se drugi račun koji ga stornira, s vašim imenom i razlogom.',
    reasonLabel: 'Zašto se stornira?',
    // What a tap writes into the reason. It can be changed or added to before confirming.
    quickReasons: ['Pogrešan artikl', 'Pogrešna količina', 'Pogrešan način plaćanja', 'Gost se predomislio'],
    confirm: 'Storniraj ovaj račun',
    keep: 'Zadrži račun',
    sending: 'Storniranje…',
    doneTitle: 'Račun je storniran',
    ringUpAgain: 'Naplati ponovno',
    ringUpAgainHint: 'Stavlja iste artikle na novu narudžbu, po današnjim cijenama, da se naplate kako treba.',
    replacesTicket: (pieces: string) => `Ovo zamjenjuje narudžbu koju imate otvorenu (${pieces}).`,
    nothingToRingUp: 'Nijedan od ovih artikala više nije u prodaji, pa nema što naplatiti.',
  },

  cash: {
    title: 'Ulaz i izlaz gotovine',
    hint: 'Za gotovinu koja ulazi u ladicu ili izlazi iz nje bez prodaje. Svaki unos bilježi se s vašim imenom.',
    kinds: {
      to_safe: {
        label: 'Odnesi gotovinu u sef',
        hint: 'Gotovina koja iz ladice ide u sef ili u banku. I kad gotovinu uzme vlasnik.',
      },
      from_safe: {
        label: 'Donesi gotovinu iz sefa',
        hint: 'Gotovina donesena u ladicu, na primjer sitniš.',
      },
      paid_out: {
        label: 'Plati nešto',
        hint: 'Gotovina plaćena iz ladice za potrebe objekta: dostava, popravak, cvijeće. Računa se kao trošak objekta.',
      },
    },
    notSetUp: 'Nije postavljeno za ovaj objekt',
    amount: 'Iznos',
    whatFor: 'Što je plaćeno?',
    note: 'Napomena (nije obavezno)',
    record: 'Zabilježi',
    sending: 'Bilježenje…',
    listTitle: 'Ova smjena',
    none: 'U ovoj smjeni nije bilo ulaza ni izlaza gotovine.',
    by: (name: string, time: string) => `${name}, ${time}`,
    takeBack: 'Poništi',
    takeBackTitle: 'Zašto se poništava?',
    // As for a cancelled receipt: a tap writes the reason, which can be changed.
    takeBackReasons: ['Pogrešan iznos', 'Pogrešna vrsta', 'Uneseno dvaput'],
    confirmTakeBack: 'Poništi unos',
    keep: 'Ostavi',
    takenBack: (reason: string) => `Poništeno: ${reason}`,
    backToTill: 'Natrag na prodaju',
  },

  tables: {
    title: 'Stolovi',
    hint: 'Dodirnite stol da biste dodali narudžbu ili naplatili.',
    none: 'Ovaj objekt još nema stolova.',
    table: (label: string) => `Stol ${label}`,
    seats: (count: number) => `Mjesta: ${count}`,
    free: 'Slobodan',
    since: (time: string) => `od ${time}`,
    backToTill: 'Natrag na prodaju',
  },

  tab: {
    title: (label: string, area: string) => `Stol ${label} · ${area}`,
    onTable: 'Na stolu',
    freeTable: 'Stol je slobodan. Dodirnite artikl za prvu rundu.',
    openedBy: (name: string, time: string) => `Otvoren u ${time} – ${name}`,
    offSale: 'Više nije u prodaji. Naplaćuje se.',
    round: 'Nova runda',
    addRound: 'Dodaj na stol',
    clearRound: 'Isprazni rundu',
    sending: 'Dodavanje na stol…',
    // Why the table cannot be left or charged just now.
    roundNotSent: 'Runda još nije na stolu. Dodajte je ili ispraznite.',
    pay: 'Naplati stol',
    paying: 'Izdavanje računa…',
    backToTables: 'Natrag na stolove',
    takeOff: (name: string) => `Skini sa stola: ${name}`,
    takeOffTitle: (name: string) => `Skinuti sa stola: ${name}`,
    takeOffHint: 'Ništa se ne briše. Bilježi se što je skinuto, tko je to učinio i zašto.',
    takeOffQuantity: 'Koliko komada?',
    takeOffReasonLabel: 'Zašto se skida?',
    // As for a cancelled receipt: a tap writes the reason, which can be changed.
    takeOffReasons: ['Pogrešan artikl', 'Pogrešna količina', 'Gost se predomislio', 'Pogrešan stol'],
    confirmTakeOff: 'Skini sa stola',
    keep: 'Ostavi na stolu',
    removing: 'Skidanje sa stola…',
  },

  menu: {
    tables: 'Stolovi',
    receipts: 'Računi',
    // Not "Gotovina": that is what the pay button on the same screen is called.
    cash: 'Ulaz / izlaz gotovine',
    closeShift: 'Zatvori smjenu',
    logOut: 'Odjava',
  },

  problems: {
    title: 'To nije uspjelo',
    offline: 'Poslužitelj nije dostupan. Provjerite vezu i pokušajte ponovno. Ništa nije naplaćeno dvaput.',
    sessionEnded: 'Vaša prijava je završila. Prijavite se ponovno.',
    tabletSignedOut: 'Ovaj tablet je odjavljen. Prijavite ga ponovno.',
    noOpenShift: 'Smjena na ovoj blagajni je zatvorena. Otvorite smjenu da biste mogli prodavati.',
    notPermitted: 'Račun kojim je tablet prijavljen nema ovlasti za to. Obratite se vlasniku.',
    // The person logged in lacks a staff permission (ADR 0026, decision 16), not the tablet's account.
    mayNotCancel: 'Nemate ovlast stornirati račune. Zamolite kolegu koji je ima ili vlasnika.',
    mayNotTakeBackCash: 'Nemate ovlast poništavati unose gotovine. Zamolite kolegu koji je ima ili vlasnika.',
    tillOff: 'Blagajna je isključena za ovaj objekt.',
    tablesOff: 'Stolovi su isključeni za ovaj objekt.',
    tabChanged: 'Na stol je u međuvremenu nešto dodano ili je nešto skinuto. Pogledajte stol ponovno pa naplatite.',
    tabNotOpen: 'Ovaj stol je već naplaćen ili je s njega sve skinuto.',
    noOpenTab: 'Na ovom stolu nema ničega.',
    notOnTab: 'Toliko komada tog artikla nema na stolu.',
    tableNotUsable: 'Ovaj stol nije u upotrebi.',
    tillNotSetUp: 'Blagajna ovog objekta još nije postavljena: nema konta.',
    registerNotUsable: 'S ove blagajne trenutačno se ne može prodavati. Možda je isključena ili nema konto za gotovinu.',
    staffHasNoOib: 'Vaš OIB nije upisan, a račun ga mora imati. Zamolite vlasnika da ga upiše.',
    articleUnavailable: 'Jedan artikl na ovoj narudžbi više nije u prodaji. Uklonite ga i pokušajte ponovno.',
    zeroTotal: 'Račun se ne može izdati na iznos nula.',
    shiftAlreadyOpen: 'Ova blagajna već ima otvorenu smjenu.',
    shiftAlreadyClosed: 'Ova smjena je već zatvorena.',
    periodClosed: 'Obračunsko razdoblje za današnji dan je zatvoreno, pa se ovo ne može proknjižiti. Javite vlasniku.',
    ledgerRefused: 'Ovo se nije moglo proknjižiti. Treba provjeriti konta blagajne; javite vlasniku.',
    receiptNotFound: 'Ovaj račun nije pronađen.',
    receiptAlreadyCancelled: 'Ovaj račun je već storniran.',
    cannotCancelCancellation: 'Ovo je storno. Storno se ne može stornirati; umjesto toga ponovno naplatite prodaju.',
    receiptOfAnotherPart: 'Ovaj račun nije izdan na blagajni, nego na recepciji. Na blagajni se ne može stornirati.',
    movementAccountNotSet: 'Ova vrsta ulaza ili izlaza gotovine nije postavljena za ovaj objekt. Obratite se vlasniku.',
    movementDescriptionRequired: 'Napišite što je plaćeno.',
    movementNotFound: 'Ovaj unos gotovine nije pronađen.',
    movementAlreadyTakenBack: 'Ovo je već poništeno.',
    movementShiftClosed: 'Smjena u kojoj je ovo uneseno je zatvorena, pa se više ne može poništiti.',
    unknown: 'Nešto je pošlo po zlu. Pokušajte ponovno.',
  },
} as const
