/**
 * Patteson Social Club table booking – back end (Google Apps Script).
 *
 * Members book a table and say how they will pay; the treasurer checks payments off.
 * 1. Create a Google Sheet, open Extensions > Apps Script and paste this file in.
 * 2. Run setup() once (it creates the tabs, settings and monthly tidy-up).
 * 3. Deploy > New deployment > Web app (Execute as: Me, Who has access: Anyone).
 * See README.md for full instructions.
 */

// Optional: put a PIN here before running setup(). Leave blank for a random 6-digit PIN.
const ADMIN_PIN = '';

// The Google Sheet IDs (the long code in each address) of the ladder and the league.
// Everyone in those sheets can then book with the PIN they already have.
const LADDER_SHEET_ID = '';
const LEAGUE_SHEET_ID = '';

const DEFAULTS = {
  tables: '2',
  open: '08:00',
  close: '22:00',
  feePerSlot: '2',    // pounds per half hour, for the table (not per player)
  maxMinutes: '300',  // longest booking a member can make
  daysAhead: '14',    // how far ahead members can book (no limit on how many bookings)
  bankDetails: ''     // shown to members who choose BACS, after they book
};
const SLOT = 30;        // minutes: bookings start on the hour or half hour
const KEEP_DAYS = 730;  // paid and cancelled sessions are deleted after two years; unpaid ones never are
const GAMES = ['Friendly', 'Ladder', 'League'];
const PRACTICE = 'Practice', CLUB = 'Club use';
const METHODS = ['Cash', 'BACS'];

const SHEETS = {
  Bookings: ['id', 'ref', 'table', 'date', 'start', 'end', 'who', 'label', 'opponent', 'game', 'fee', 'method',
    'paid', 'paidAt', 'status', 'createdAt', 'cancelledBy', 'cancelledAt'],
  Members: ['id', 'name', 'active', 'pin', 'phone', 'ntfy'],
  Contacts: ['key', 'phone', 'email'],
  Settings: ['key', 'value'],
  Log: ['time', 'event']
};
const DAY = 24 * 3600 * 1000;
const TZ = 'Europe/London';

/* ---------- Setup and entry points ---------- */

function setup() {
  const ss = SpreadsheetApp.getActive();
  Object.keys(SHEETS).forEach(name => {
    const sh = ss.getSheetByName(name) || ss.insertSheet(name);
    sh.getRange('A:Z').setNumberFormat('@');
  });
  if (readTable('Settings').length) throw new Error('Table booking is already set up.');
  writeTable('Bookings', []);
  writeTable('Members', []);
  writeTable('Contacts', []);
  const settings = Object.assign({}, DEFAULTS, {
    siteUrl: '', ladderSheetId: LADDER_SHEET_ID, leagueSheetId: LEAGUE_SHEET_ID, adminPin: ADMIN_PIN || randomPin(6)
  });
  writeTable('Settings', Object.keys(settings).map(key => ({ key, value: settings[key] })));
  writeTable('Log', [{ time: iso(Date.now()), event: 'Table booking set up' }]);
  ScriptApp.getProjectTriggers().forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('tidy').timeBased().onMonthDay(1).atHour(4).create();
  const sh = ss.getSheetByName('Sheet1');
  if (sh && ss.getSheets().length > 1) ss.deleteSheet(sh);
  const found = people(load()).length;
  Logger.log(`Ready. Admin PIN: ${settings.adminPin}. Players found in the ladder and league sheets: ${found}.`);
}

function tidy() {
  withLock(() => {
    const cutoff = plusDays(londonDay(Date.now()), -KEEP_DAYS), all = readTable('Bookings');
    const keep = all.filter(b => b.date >= cutoff || payState(b, londonNow()) === 'unpaid');
    if (keep.length < all.length) writeTable('Bookings', keep);
  });
}

function doGet() {
  return respond(() => ({ state: publicState(load()) }));
}

function doPost(e) {
  return respond(() => {
    const req = JSON.parse(e.postData.contents);
    const action = Object.prototype.hasOwnProperty.call(ACTIONS, req.action) && ACTIONS[req.action];
    if (!action) fail('Unknown action.');
    const result = action(load(), req) || {};
    result.state = publicState(load());
    return result;
  });
}

function respond(fn) {
  let out;
  try {
    out = withLock(fn);
    out.ok = true;
  } catch (err) {
    out = { ok: false, error: err.message || String(err) };
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

// Only one request runs at a time, so two people can never be given the same slot.
function withLock(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try { return fn(); } finally { lock.releaseLock(); }
}

/* ---------- Actions ---------- */

const ACTIONS = {
  book(db, r) {
    const me = auth(db, r.who, r.pin), s = db.settings, now = londonNow();
    const b = Object.assign(slot(db, r), session(db, r, me.name, me.games), { who: me.key, label: me.name });
    if (mins(b.end) - mins(b.start) > Number(s.maxMinutes)) fail(`Bookings can be up to ${lengthText(Number(s.maxMinutes))} long.`);
    if (b.date > plusDays(now.day, Number(s.daysAhead))) fail(`You can book up to ${s.daysAhead} days ahead.`);
    checkFree(db, [b]);
    addBookings(db, [b]);
    log(`${me.name} booked ${describe(b)} (${b.ref}, ${money(b.fee)} by ${b.method})`);
    return { booked: { ref: b.ref, fee: Number(b.fee), method: b.method, bankDetails: b.method === 'BACS' ? s.bankDetails : '' } };
  },

  // Any detail can be changed until the session starts. The reference stays the same.
  edit(db, r) {
    const me = auth(db, r.who, r.pin), b = findBooking(db, r.id), s = db.settings;
    if (b.who !== me.key) fail('Only the person who made this booking can change it.');
    const was = { date: b.date, length: mins(b.end) - mins(b.start) }, next = changed(db, b, r, me.games);
    // Longer or later bookings made by the admin can keep their length and date.
    if (mins(next.end) - mins(next.start) > Math.max(Number(s.maxMinutes), was.length)) fail(`Bookings can be up to ${lengthText(Number(s.maxMinutes))} long.`);
    if (next.date !== was.date && next.date > plusDays(londonNow().day, Number(s.daysAhead))) fail(`You can book up to ${s.daysAhead} days ahead.`);
    return applyChange(b, next, me.name);
  },

  // Once a session has started it can no longer be cancelled by the member, so the fee still stands.
  cancel(db, r) {
    const me = auth(db, r.who, r.pin), b = findBooking(db, r.id);
    if (b.who !== me.key) fail('Only the person who made this booking can cancel it.');
    if (hasStarted(b, londonNow())) fail('This session has already started. Please contact the club if you did not play.');
    cancelBooking(b, me.name);
  },

  // A member's own unpaid sessions. Needs a PIN because what people owe is private.
  myPayments(db, r) {
    const me = auth(db, r.who, r.pin);
    return { unpaid: unpaid(db).filter(b => b.who === me.key), bankDetails: db.settings.bankDetails };
  },

  adminLogin(db, r) { admin(db, r); },

  adminData(db, r) {
    admin(db, r);
    const s = Object.assign({}, db.settings);
    delete s.adminPin;
    return {
      settings: s,
      contacts: contacts(db),
      members: db.members.filter(m => m.active).sort(byName).map(m => ({ id: m.id, name: m.name, pin: m.pin, phone: m.phone, ntfy: m.ntfy })),
      sources: { ladder: readPlayers(s.ladderSheetId).length, league: readPlayers(s.leagueSheetId).length },
      log: readTable('Log').slice(-150).reverse(),
      payments: payments(db, r)
    };
  },

  adminPayments(db, r) {
    admin(db, r);
    return { payments: payments(db, r) };
  },

  adminSetPaid(db, r) {
    admin(db, r);
    const list = chosen(db, r.ids);
    if (list.some(b => !Number(b.fee))) fail('There is no charge for one of those sessions.');
    list.forEach(b => {
      if ((b.paid === 'TRUE') === !!r.paid) return;
      Object.assign(b, { paid: r.paid ? 'TRUE' : '', paidAt: r.paid ? iso(Date.now()) : '' });
      saveBooking(b);
      log(`Admin marked ${b.ref} (${b.label}, ${money(b.fee)}) as ${r.paid ? 'paid' : 'not paid'}`);
    });
    return { payments: payments(db, r) };
  },

  adminSetMethod(db, r) {
    admin(db, r);
    const b = chosen(db, [r.id])[0];
    b.method = oneOf(r.method, METHODS, 'Please choose Cash or BACS.');
    saveBooking(b);
    log(`Admin changed ${b.ref} (${b.label}) to ${b.method}`);
    return { payments: payments(db, r) };
  },

  adminContact(db, r) {
    admin(db, r);
    const key = keyOf(r.key), email = cleanEmail(r.email);
    const list = db.contacts.filter(c => c.key !== key);
    list.push({ key, phone: cleanPhone(r.phone), email });
    writeTable('Contacts', list);
    log(`Admin updated contact details for ${cleanName(r.key)}`);
  },

  // Club use (league night, maintenance, no fee) or a booking taken for a member. No limit on length or how far ahead.
  adminBook(db, r) {
    admin(db, r);
    const person = people(db).find(p => p.key === keyOf(r.label)), club = r.game === CLUB;
    if (!club && !person) fail('Please choose a member from the list, or add them under Members first.');
    const label = club ? cleanName(r.label) : person.name;
    const details = club ? { opponent: '', game: CLUB, method: '' } : session(db, r, label, GAMES);
    const times = whole(r.times || 1, 1, 60, 'Number of times'), step = r.repeat === 'daily' ? 1 : 7;
    const tables = (r.tables || []).map(Number);
    if (!tables.length) fail('Please choose at least one table.');
    const list = [];
    for (let n = 0; n < times; n++) {
      tables.forEach(table => {
        const b = Object.assign(slot(db, { table, date: plusDays(cleanDay(r.date), step * n), start: r.start, end: r.end }), details, { who: club ? '' : person.key, label });
        if (club) b.fee = '0';
        list.push(b);
      });
    }
    checkFree(db, list);
    addBookings(db, list);
    log(`Admin booked ${label}: ${describe(list[0])}${list.length > 1 ? ` (${list.length} bookings in total)` : ''}`);
  },

  adminEdit(db, r) {
    admin(db, r);
    const b = findBooking(db, r.id);
    if (!b.who) fail('To change club use, cancel it and reserve the tables again.');
    const out = applyChange(b, changed(db, b, r, GAMES), 'Admin');
    notify(db, people(db).find(p => p.key === b.who), 'Table booking changed', `The club has changed your booking ${b.ref}. It is now ${describe(b)}.`);
    return out;
  },

  // The admin can also cancel a past session, for example if the club was closed. Nothing is then owed for it.
  adminCancel(db, r) {
    admin(db, r);
    const b = findBooking(db, r.id), over = isOver(b, londonNow());
    cancelBooking(b, 'Admin');
    if (!over) notify(db, people(db).find(p => p.key === b.who), 'Table booking cancelled', `Your booking for ${describe(b)} has been cancelled by the club.`);
    return { payments: payments(db, r) };
  },

  // One person per line: name, then mobile and email in any order, separated by commas or tabs (as copied from a spreadsheet).
  // Lines with a problem are reported back; the rest are added.
  adminAddMembers(db, r) {
    admin(db, r);
    const added = [], problems = [], taken = {};
    people(db).forEach(p => { taken[p.key] = true; });
    String(r.text || '').split(/\r?\n/).filter(l => l.trim()).slice(0, 300).forEach(line => {
      try {
        const parts = line.split(/[,\t;]/).map(x => x.trim()), name = fullName(parts[0], 'the member'), rest = parts.slice(1).filter(Boolean);
        const email = cleanEmail(rest.find(x => x.includes('@'))), phone = cleanPhone(rest.find(x => !x.includes('@')));
        if (taken[keyOf(name)]) fail('can already book.');
        taken[keyOf(name)] = true;
        const m = { id: uid(), name, active: true, pin: randomPin(4), phone, ntfy: newTopic() };
        db.members.push(m);
        if (email) db.contacts = db.contacts.filter(c => c.key !== keyOf(name)).concat({ key: keyOf(name), phone, email });
        added.push({ name, pin: m.pin });
      } catch (e) { problems.push(`${line.trim()}: ${e.message}`); }
    });
    if (!added.length && !problems.length) fail('Please enter at least one name.');
    if (added.length) {
      saveMembers(db);
      writeTable('Contacts', db.contacts);
      log(`Admin added ${added.map(m => m.name).join(', ')}`);
    }
    return { added, problems };
  },

  adminResetPin(db, r) {
    admin(db, r);
    const m = findMember(db, r.id);
    m.pin = randomPin(4);
    saveMembers(db);
    log(`Admin issued a new PIN for ${m.name}`);
    return { pin: m.pin };
  },

  adminRemoveMember(db, r) {
    admin(db, r);
    const m = findMember(db, r.id);
    m.active = false;
    saveMembers(db);
    log(`Admin removed ${m.name}`);
  },

  adminSettings(db, r) {
    admin(db, r);
    const s = db.settings;
    s.tables = String(whole(r.tables, 1, 12, 'Number of tables'));
    s.open = cleanTime(r.open);
    s.close = cleanTime(r.close);
    if (s.open >= s.close) fail('Closing time must be after opening time.');
    s.maxMinutes = String(whole(r.maxMinutes, SLOT, 1440, 'Longest booking'));
    if (Number(s.maxMinutes) % SLOT) fail(`The longest booking must be a multiple of ${SLOT} minutes.`);
    s.daysAhead = String(whole(r.daysAhead, 1, 60, 'Days ahead'));
    const fee = Number(r.feePerSlot);
    if (!(fee >= 0 && fee <= 100)) fail('The fee must be between £0 and £100.');
    s.feePerSlot = String(fee);
    s.bankDetails = String(r.bankDetails || '').trim().slice(0, 300);
    s.siteUrl = String(r.siteUrl || '').trim();
    [['ladderSheetId', 'ladder'], ['leagueSheetId', 'league']].forEach(([k, what]) => {
      s[k] = String(r[k] || '').trim().replace(/^.*\/d\/([^/]+).*$/, '$1');
      if (s[k] && !readPlayers(s[k]).length) fail(`Could not read the ${what} sheet. Check the ID.`);
    });
    if (r.newAdminPin) {
      if (!/^\d{4,8}$/.test(String(r.newAdminPin))) fail('The admin PIN must be 4–8 digits.');
      s.adminPin = String(r.newAdminPin);
    }
    writeSettings(db);
    forgetNames();
    log('Admin updated settings');
  }
};

/* ---------- Booking rules ---------- */

// Checks a requested table, day and time against the opening hours and returns a booking.
function slot(db, r) {
  const s = db.settings, now = londonNow();
  const table = whole(r.table, 1, Number(s.tables), 'Table'), date = cleanDay(r.date);
  const start = cleanTime(r.start), end = cleanTime(r.end);
  if (start >= end) fail('The finish time must be after the start time.');
  if (start < s.open || end > s.close) fail(`Tables can be booked from ${s.open} to ${s.close}.`);
  // The half hour in progress can still be booked, for people already at the club.
  if (date < now.day || (date === now.day && mins(start) + SLOT <= mins(now.time))) fail('That time has already passed.');
  const fee = Math.ceil((mins(end) - mins(start)) / SLOT) * Number(s.feePerSlot);
  return { id: uid(), table: String(table), date, start, end, fee: String(fee), paid: '', status: 'booked', createdAt: iso(Date.now()) };
}

// Who is playing, what for, and how they will pay.
function session(db, r, booker, games) {
  const method = oneOf(r.method, METHODS, 'Please choose cash or BACS.');
  if (r.solo) return { opponent: '', game: PRACTICE, method };
  const typed = fullName(r.opponent, 'the second player');
  if (keyOf(typed) === keyOf(booker)) fail('The second player must be someone else. Choose "Just me" if you are practising alone.');
  const known = people(db).find(p => p.key === keyOf(typed));
  return { opponent: known ? known.name : typed, game: oneOf(r.game, games, `Please choose ${games.join(' or ')}.`), method };
}

// Checks the new details for an existing booking, without saving them.
function changed(db, b, r, games) {
  if (hasStarted(b, londonNow())) fail('This session has already started, so it cannot be changed.');
  const t = slot(db, r), next = Object.assign({ table: t.table, date: t.date, start: t.start, end: t.end, fee: t.fee },
    session(db, Object.assign({}, r, { method: r.method || b.method }), b.label, games));
  if (mins(next.end) - mins(next.start) === mins(b.end) - mins(b.start)) next.fee = b.fee;
  if (b.paid === 'TRUE' && Number(next.fee) !== Number(b.fee)) {
    fail(`This session has already been paid for (${money(b.fee)}), so its length cannot be changed. Please contact the club.`);
  }
  checkFree(db, [next], b.id);
  return next;
}

function applyChange(b, next, by) {
  const before = describe(b);
  Object.assign(b, next);
  saveBooking(b);
  log(`${by} changed ${b.ref} (${b.label}) from ${before} to ${describe(b)}, ${b.game}${b.opponent ? ' v ' + b.opponent : ''}, ${money(b.fee)} by ${b.method}`);
  return { edited: { ref: b.ref, fee: Number(b.fee), method: b.method } };
}

function checkFree(db, wanted, ignoreId) {
  wanted.forEach(b => {
    const clash = db.bookings.find(x => x.status === 'booked' && x.id !== ignoreId && x.table === b.table && overlaps(x, b));
    if (clash) fail(`Sorry, ${describe(clash)} is already booked (${clash.label}).`);
  });
}

function overlaps(a, b) { return a.date === b.date && a.start < b.end && b.start < a.end; }
function isOver(b, now) { return b.date < now.day || (b.date === now.day && b.end <= now.time); }
function hasStarted(b, now) { return b.date < now.day || (b.date === now.day && b.start <= now.time); }
function describe(b) { return `Table ${b.table}, ${fmtDay(b.date)}, ${b.start}–${b.end}`; }

function findBooking(db, id) {
  const b = db.bookings.find(x => x.id === id && x.status === 'booked');
  if (!b) fail('That booking has already been cancelled. Please refresh the page.');
  return b;
}

function cancelBooking(b, by) {
  Object.assign(b, { status: 'cancelled', cancelledBy: by, cancelledAt: iso(Date.now()) });
  saveBooking(b);
  log(`${by} cancelled ${describe(b)}${by === b.label ? '' : ` (${b.label})`}`);
}

function saveBooking(b) {
  sheet('Bookings').getRange(b.row, 1, 1, SHEETS.Bookings.length).setNumberFormat('@').setValues([toRow('Bookings', b)]);
}

// Each booking gets the next reference (SN1001, SN1002…) to quote on a bank payment or cash envelope.
function addBookings(db, list) {
  const sh = sheet('Bookings');
  let ref = Number(db.settings.lastRef || 1000);
  list.forEach(b => { b.ref = 'SN' + (++ref); });
  db.settings.lastRef = String(ref);
  writeSettings(db);
  sh.getRange(sh.getLastRow() + 1, 1, list.length, SHEETS.Bookings.length).setNumberFormat('@')
    .setValues(list.map(b => toRow('Bookings', b)));
}

/* ---------- Payments ---------- */

// free, paid, unpaid (started and not paid), due (not played yet), cancelled, or refund (cancelled after paying)
function payState(b, now) {
  if (b.status !== 'booked') return b.paid === 'TRUE' ? 'refund' : 'cancelled';
  if (!Number(b.fee)) return 'free';
  if (b.paid === 'TRUE') return 'paid';
  return hasStarted(b, now) ? 'unpaid' : 'due';
}

function paymentRow(b, now) {
  return {
    id: b.id, ref: b.ref, date: b.date, start: b.start, end: b.end, table: Number(b.table), who: b.who, label: b.label, opponent: b.opponent,
    game: b.game, fee: Number(b.fee), method: b.method, state: payState(b, now), paidAt: b.paidAt
  };
}

function byWhen(a, b) { return (a.date + a.start + a.table).localeCompare(b.date + b.start + b.table); }

function unpaid(db) {
  const now = londonNow();
  return db.bookings.map(b => paymentRow(b, now)).filter(b => b.state === 'unpaid').sort(byWhen);
}

// Sessions between two dates, plus everything unpaid whatever its date.
function payments(db, r) {
  const now = londonNow(), from = cleanDay(r.from), to = cleanDay(r.to);
  if (from > to) fail('The first date must be before the second.');
  return { from, to, sessions: db.bookings.filter(b => b.date >= from && b.date <= to).map(b => paymentRow(b, now)).sort(byWhen), unpaid: unpaid(db) };
}

function chosen(db, ids) {
  return (ids || []).map(id => db.bookings.find(b => b.id === id) || fail('That session could not be found. Please refresh the page.'));
}

// Contact details typed in here come first, then those in the ladder, league and member lists.
function contacts(db) {
  const out = {};
  people(db).forEach(p => { out[p.key] = { phone: p.phone, email: '' }; });
  db.contacts.forEach(c => { out[c.key] = { phone: c.phone || (out[c.key] || {}).phone || '', email: c.email }; });
  return out;
}

/* ---------- People ---------- */

// Everyone who can book: ladder players, then league players, then members added here.
// People are matched by name, as on the league site, and use the first PIN found.
function people(db) {
  if (db.people) return db.people;
  const ladder = readPlayers(db.settings.ladderSheetId), league = readPlayers(db.settings.leagueSheetId), seen = {};
  const isIn = (list, key) => list.some(p => keyOf(p.name) === key);
  db.people = [].concat(ladder, league, db.members.filter(m => m.active))
    .map(p => ({ key: keyOf(p.name), name: p.name, pin: String(p.pin), ntfy: p.ntfy, phone: cleanPhone(p.phone) }))
    .filter(p => !seen[p.key] && (seen[p.key] = true))
    // Ladder and League games can only be chosen by people who are in them.
    .map(p => Object.assign(p, { games: GAMES.filter(g => g === 'Friendly' || isIn(g === 'Ladder' ? ladder : league, p.key)) }))
    .sort(byName);
  return db.people;
}

function readPlayers(sheetId) {
  if (!sheetId) return [];
  try {
    const v = SpreadsheetApp.openById(sheetId).getSheetByName('Players').getDataRange().getValues();
    const head = v[0].map(String), c = k => head.indexOf(k);
    return v.slice(1).filter(r => String(r[c('active')]).toUpperCase() === 'TRUE' && String(r[c('name')]).trim())
      .map(r => ({ name: String(r[c('name')]).trim(), pin: String(r[c('pin')]), ntfy: String(r[c('ntfy')] || ''), phone: String(r[c('phone')] || '') }));
  } catch (e) { return []; }
}

// Names and games only, kept for 10 minutes so the page opens quickly. PINs are always read fresh.
function names(db) {
  const cache = CacheService.getScriptCache(), hit = cache.get('people');
  if (hit) return JSON.parse(hit);
  const list = people(db).map(p => ({ key: p.key, name: p.name, games: p.games }));
  cache.put('people', JSON.stringify(list), 600);
  return list;
}
function forgetNames() { CacheService.getScriptCache().remove('people'); }

function findMember(db, id) {
  const m = db.members.find(x => x.id === id && x.active);
  if (!m) fail('Member not found.');
  return m;
}

// Five wrong PINs locks that person (or the admin) out for 15 minutes.
function checkPin(key, correct) {
  const cache = CacheService.getScriptCache(), k = 'fail_' + key, n = Number(cache.get(k) || 0);
  if (n >= 5) fail('Too many wrong PINs. Please try again in 15 minutes.');
  if (!correct) {
    cache.put(k, String(n + 1), 900);
    fail('Incorrect PIN.');
  }
}

function auth(db, key, pin) {
  const p = people(db).find(x => x.key === key);
  if (!p) fail('Please choose your name.');
  checkPin('p_' + key, p.pin !== '' && String(pin) === p.pin);
  return p;
}

function admin(db, r) { checkPin('admin', String(r.adminPin) === String(db.settings.adminPin)); }

function notify(db, p, title, message) {
  if (!p || !p.ntfy) return;
  try {
    const headers = { Title: title, Tags: '8ball' };
    if (db.settings.siteUrl) headers.Click = db.settings.siteUrl;
    UrlFetchApp.fetch('https://ntfy.sh/' + encodeURIComponent(p.ntfy), { method: 'post', payload: message, headers, muteHttpExceptions: true });
  } catch (e) { /* alerts are best effort */ }
}

function publicState(db) {
  const s = db.settings, today = londonDay(Date.now());
  return {
    settings: {
      tables: Number(s.tables), open: s.open, close: s.close, slot: SLOT, maxMinutes: Number(s.maxMinutes),
      daysAhead: Number(s.daysAhead), feePerSlot: Number(s.feePerSlot), games: GAMES, methods: METHODS
    },
    people: names(db),
    bookings: db.bookings.filter(b => b.status === 'booked' && b.date >= today)
      .map(b => ({ id: b.id, table: Number(b.table), date: b.date, start: b.start, end: b.end, who: b.who, label: b.label, opponent: b.opponent, game: b.game, fee: Number(b.fee), ref: b.ref }))
  };
}

/* ---------- Helpers ---------- */

function keyOf(name) { return String(name).trim().replace(/\s+/g, ' ').toLowerCase(); }
function byName(a, b) { return a.name.localeCompare(b.name); }
function mins(t) { return Number(t.slice(0, 2)) * 60 + Number(t.slice(3)); }
function money(n) { return '£' + (Number(n) % 1 ? Number(n).toFixed(2) : Number(n)); }
function oneOf(v, list, msg) { return list.includes(v) ? v : fail(msg); }
function lengthText(m) { return m < 60 ? `${m} minutes` : m === 60 ? '1 hour' : `${m / 60} hours`; }
function londonDay(t) { return Utilities.formatDate(new Date(t), TZ, 'yyyy-MM-dd'); }
function londonNow() { const d = new Date(); return { day: londonDay(d), time: Utilities.formatDate(d, TZ, 'HH:mm') }; }
function plusDays(d, n) { return new Date(Date.parse(d + 'T12:00:00Z') + n * DAY).toISOString().slice(0, 10); }
function fmtDay(d) { return Utilities.formatDate(new Date(d + 'T12:00:00Z'), 'UTC', 'EEE d MMM'); }

function cleanDay(d) {
  const t = Date.parse(d + 'T12:00:00Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(d)) || isNaN(t) || iso(t).slice(0, 10) !== d) fail('Please choose a date.');
  return d;
}

function cleanTime(t) {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(t)) || mins(t) % SLOT) fail('Times must be on the hour or half hour.');
  return t;
}

function whole(v, lo, hi, what) {
  const n = Number(v);
  if (!Number.isInteger(n) || n < lo || n > hi) fail(`${what} must be between ${lo} and ${hi}.`);
  return n;
}

function cleanName(name) {
  const n = String(name || '').trim().replace(/\s+/g, ' ');
  if (!n) fail('Please enter a name.');
  if (n.length > 60) fail('Please use 60 characters or fewer.');
  return n;
}

// Forename and surname, each at least two letters.
function fullName(name, whose) {
  const n = cleanName(name), words = n.split(' '), real = w => (w.match(/\p{L}/gu) || []).length > 1;
  if (words.length < 2 || !real(words[0]) || !real(words[words.length - 1])) fail(`Please enter ${whose}'s forename and surname.`);
  return n;
}

function cleanEmail(email) {
  const e = String(email || '').trim();
  if (e && !/^[^\s@?&]+@[^\s@?&]+\.[^\s@?&]+$/.test(e)) fail('Please check the email address.');
  return e;
}

function cleanPhone(phone) {
  const d = String(phone || '').replace(/\D/g, '');
  return d.startsWith('0') ? '44' + d.slice(1) : d;
}

function fail(msg) { throw new Error(msg); }
function uid() { return Utilities.getUuid().replace(/-/g, '').slice(0, 10); }
function iso(t) { return new Date(t).toISOString(); }
function randomPin(len) { let s = ''; while (s.length < len) s += Math.floor(Math.random() * 10); return s; }
function newTopic() { return 'psc-booking-' + Utilities.getUuid().replace(/-/g, '').slice(0, 12); }

/* ---------- Sheet storage ---------- */

function load() {
  const settings = {};
  readTable('Settings').forEach(r => { settings[r.key] = r.value; });
  return {
    settings,
    bookings: readTable('Bookings'),
    contacts: readTable('Contacts'),
    members: readTable('Members').map(m => Object.assign(m, { active: m.active.toUpperCase() === 'TRUE' }))
  };
}

function writeSettings(db) { writeTable('Settings', Object.keys(db.settings).map(key => ({ key, value: db.settings[key] }))); }

function saveMembers(db) {
  writeTable('Members', db.members.map(m => Object.assign({}, m, { active: m.active ? 'TRUE' : 'FALSE' })));
  forgetNames();
}

function log(event) {
  const sh = sheet('Log');
  sh.getRange(sh.getLastRow() + 1, 1, 1, 2).setNumberFormat('@').setValues([[iso(Date.now()), event]]);
}

function sheet(name) { return SpreadsheetApp.getActive().getSheetByName(name); }

function toRow(name, o) { return SHEETS[name].map(h => (o[h] === undefined || o[h] === null ? '' : String(o[h]))); }

function readTable(name) {
  const values = sheet(name).getDataRange().getValues(), head = values.shift() || [];
  return values.map((r, i) => {
    const o = { row: i + 2 };
    head.forEach((h, c) => { o[h] = String(r[c]); });
    return o;
  }).filter(o => o[head[0]]);
}

function writeTable(name, rows) {
  const sh = sheet(name), head = SHEETS[name], data = [head].concat(rows.map(r => toRow(name, r)));
  sh.clearContents();
  sh.getRange(1, 1, data.length, head.length).setNumberFormat('@').setValues(data);
  sh.setFrozenRows(1);
}
