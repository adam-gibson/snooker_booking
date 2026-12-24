'use strict';

const API = window.BOOKING_API_URL;
const DAY = 24 * 3600 * 1000;
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const store = {
  get(k, session) { try { return (session ? sessionStorage : localStorage).getItem(k) || ''; } catch { return ''; } },
  set(k, v, session) { try { (session ? sessionStorage : localStorage).setItem(k, v); } catch { /* ignore */ } }
};

let state = null;
let me = store.get('bookingMe');
let adminPin = store.get('bookingAdmin', true);
let adminCache = null;
let day = '';
let view = ['day', 'week', 'month'].includes(store.get('bookingView')) ? store.get('bookingView') : 'day';
let show = 'unpaid';          // which sessions the admin is looking at
let picked = new Set();       // sessions ticked by the admin

const dateOf = d => new Date(d + 'T12:00:00Z');
const plusDays = (d, n) => new Date(dateOf(d).getTime() + n * DAY).toISOString().slice(0, 10);
const fmtDay = d => dateOf(d).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
const fmtLong = d => dateOf(d).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
const fmtDate = d => dateOf(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const fmtTime = t => new Date(t).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' });
const mins = t => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
const hhmm = m => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
const money = n => '£' + (n % 1 ? n.toFixed(2) : n);
const keyOf = name => String(name || '').trim().replace(/\s+/g, ' ').toLowerCase();
const lengthText = m => (m < 60 ? `${m} minutes` : m === 60 ? '1 hour' : `${m / 60} hours`);
const range = (from, to, step) => Array.from({ length: Math.max(0, Math.ceil((to - from) / step)) }, (_, i) => from + i * step);
const options = (list, sel) => list.map(([v, t]) => `<option value="${esc(v)}" ${String(v) === String(sel) ? 'selected' : ''}>${esc(t)}</option>`).join('');

// The date and time at the club, whatever the phone's time zone.
function clubNow() {
  const s = new Date().toLocaleString('sv-SE', { timeZone: 'Europe/London' });
  return { day: s.slice(0, 10), mins: mins(s.slice(11, 16)) };
}

/* ---------- Server ---------- */

async function load(quiet) {
  if (!API) throw new Error('Table booking is not connected yet. Add the web app URL to config.js.');
  const get = async () => (await fetch(API)).json();
  const j = await (quiet ? get() : busy(state ? 'Updating…' : 'Loading…', get));
  if (!j.ok) throw new Error(j.error);
  setState(j.state);
}

async function post(body) {
  let j;
  try {
    const look = ['adminLogin', 'adminData', 'adminPayments', 'myPayments'].includes(body.action);
    j = await busy(look ? 'Loading…' : 'Saving…', async () => (await fetch(API, { method: 'POST', body: JSON.stringify(body) })).json(), r => !look && r.ok && 'Saved');
  } catch {
    throw new Error('Could not reach the booking system. Check your connection, then check whether your change was saved before trying again.');
  }
  if (!j.ok) {
    load(true).catch(() => {}); // show what has changed, for example a slot someone else has just taken
    throw new Error(j.error);
  }
  setState(j.state);
  return j;
}

const adminCall = body => post(Object.assign({ adminPin }, body));

// The last page seen is kept in the browser and shown straight away while the latest is fetched.
function showRemembered() {
  if (location.hash.startsWith('#admin')) return;
  try {
    const s = JSON.parse(store.get('bookingState'));
    if (s) setState(s, true);
  } catch { state = null; }
}

function setState(s, remembered) {
  state = s;
  if (!remembered) store.set('bookingState', JSON.stringify(s));
  // Leave the admin page alone while it is open, so half-typed forms are not lost.
  if (location.hash.startsWith('#admin')) { if (!$('#adminView').dataset.ready) renderAdmin(); } else render();
}

/* ---------- Modal ---------- */

function modal({ title, body, ok = 'OK', cancel = 'Cancel', onOk }) {
  const d = $('#modal');
  d.innerHTML = `<form novalidate><h3>${esc(title)}</h3><div>${body}</div><p class="err" role="alert"></p>
    <div class="actions">${cancel ? `<button type="button" class="secondary" data-close>${cancel}</button>` : ''}
    <button class="primary">${ok}</button></div></form>`;
  const form = d.querySelector('form'), err = d.querySelector('.err');
  d.querySelectorAll('[data-close]').forEach(b => { b.onclick = () => d.close(); });
  form.onsubmit = async e => {
    e.preventDefault();
    if (!form.reportValidity()) return;
    if (!onOk) return d.close();
    const btn = form.querySelector('.primary');
    btn.disabled = true;
    err.textContent = '';
    try {
      const next = await onOk(new FormData(form));
      d.close();
      if (typeof next === 'function') next();
    } catch (x) {
      err.textContent = x.message;
    } finally {
      btn.disabled = false;
    }
  };
  d.showModal();
  return form;
}

const notice = (title, body) => modal({ title, body, ok: 'Close', cancel: '' });
const pinField = '<label>Your 4-digit PIN<input name="pin" type="password" inputmode="numeric" pattern="\\d{4}" maxlength="4" required autocomplete="off"></label>';
const nameField = () => `<label>Your name<select name="who" required><option value="">Choose your name…</option>${options(state.people.map(p => [p.key, p.name]), me)}</select></label>`;

/* ---------- Bookings ---------- */

const on = (d, table) => state.bookings.filter(b => b.date === d && b.table === table).sort((a, b) => a.start.localeCompare(b.start));
const hasBegun = b => { const n = clubNow(); return b.date < n.day || (b.date === n.day && mins(b.start) <= n.mins); };
const isOver = b => { const n = clubNow(); return b.date < n.day || (b.date === n.day && mins(b.end) <= n.mins); };
const tables = () => range(1, state.settings.tables + 1, 1);
const players = b => b.label + (b.opponent ? ' v ' + b.opponent : '');
const describe = b => `Table ${b.table}, ${fmtDay(b.date)}, ${b.start}–${b.end}`;

// The first bookable minute of a day: opening time, or the half hour in progress today.
function firstSlot(d) {
  const s = state.settings, open = mins(s.open), n = clubNow();
  return d === n.day ? Math.max(open, n.mins - n.mins % s.slot) : open;
}

// skip is a booking to leave out: when changing a booking, its own time counts as free.
function freeSlots(d, table, skip) {
  const s = state.settings, taken = on(d, table).filter(b => b.id !== skip);
  return range(firstSlot(d), mins(s.close), s.slot).filter(m => !taken.some(b => mins(b.start) <= m && m < mins(b.end)));
}

// Finish times available from a start time: up to the next booking, closing time or the longest booking.
function finishes(d, table, start, skip, longest = state.settings.maxMinutes) {
  const s = state.settings, next = on(d, table).find(b => b.id !== skip && mins(b.start) >= start);
  const last = Math.min(mins(s.close), next ? mins(next.start) : 1440, start + longest);
  return range(start + s.slot, last + 1, s.slot);
}
const finishText = (start, m) => `${hhmm(m)} (${lengthText(m - start)}, ${money(feeFor(start, m))})`;

/* ---------- Player view ---------- */

function render() {
  $('#adminView').hidden = true;
  delete $('#adminView').dataset.ready;
  $('#playerView').hidden = false;
  const s = state.settings, today = clubNow().day;
  if (!day || day < today) {
    day = firstSlot(today) < mins(s.close) ? today : plusDays(today, 1);
  }

  $('#hours').textContent = `${s.tables} table${s.tables === 1 ? '' : 's'}, ${s.open} to ${s.close} every day. ${money(s.feePerSlot)} per half hour.`;
  if (me && !state.people.some(p => p.key === me)) me = '';
  $('#me').innerHTML = '<option value="">Choose your name…</option>' + options(state.people.map(p => [p.key, p.name]), me);
  $('#meHint').textContent = me ? 'Your bookings are shown in blue. You need your PIN to book or cancel.'
    : 'Choose your name to see your bookings. Use the same PIN as the ladder and league.';

  renderMine();
  renderView();
  $('#rulesList').innerHTML = [
    `Tap a free slot, choose when you will finish and enter your PIN. Bookings start on the hour or half hour.`,
    `Each booking can be up to ${lengthText(s.maxMinutes)} long. You can make as many bookings as you like, up to ${s.daysAhead} days ahead.`,
    `The fee is ${money(s.feePerSlot)} per half hour for the table. Choose cash or BACS when you book.`,
    `Give the forename and surname of both players, or choose <b>Just me</b> to practise alone. The second player does not need to confirm.`,
    `Put the booking reference (such as SN1001) on your bank payment or cash envelope.`,
    `Use <b>Edit</b> under My bookings to change the day, table, time, players, game or payment method before you start, as long as the table is free.`,
    `If you cannot make it, please cancel before your start time. After that the fee is due.`,
    `Ladder and league players use the PIN they already have. Anyone else can ask Adam for one.`
  ].map(x => `<li>${x}</li>`).join('');
}

function renderMine() {
  const mine = me ? state.bookings.filter(b => (b.who === me || keyOf(b.opponent) === me) && !isOver(b)).sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start)) : [];
  $('#mineSection').hidden = !me;
  $('#mine').innerHTML = mine.map(b => `<article class="card mine-booking"><div><b>${fmtLong(b.date)}</b><br>${b.start}–${b.end}, Table ${b.table}<br>
      <span class="muted">${esc(b.game)}${b.opponent ? `: ${esc(players(b))}` : ''}${b.who === me ? ` · ${money(b.fee)} · ${esc(b.ref)}` : ' · booked by ' + esc(b.label)}</span></div>
    ${b.who === me && !hasBegun(b) ? `<span class="actions"><button class="secondary sm" data-edit="${esc(b.id)}">Edit</button><button class="danger sm" data-cancel="${esc(b.id)}">Cancel</button></span>` : ''}</article>`).join('') || '<p class="muted">You have no bookings.</p>';
}

/* ---------- Day, week and month views ---------- */

const canBook = d => d <= plusDays(clubNow().day, state.settings.daysAhead);
const monday = d => plusDays(d, -((dateOf(d).getUTCDay() + 6) % 7));
const monthStart = d => d.slice(0, 8) + '01';
const nextMonth = d => monthStart(plusDays(monthStart(d), 31));
const lastDay = () => plusDays(clubNow().day, 365);

function setView(v) {
  view = v;
  store.set('bookingView', v);
  renderView();
}

// The first day of the day, week or month that is n steps away.
function target(n) {
  if (view === 'day') return plusDays(day, n);
  if (view === 'week') return plusDays(monday(day), 7 * n);
  return n > 0 ? nextMonth(day) : monthStart(plusDays(monthStart(day), -1));
}

function canMove(n) {
  const today = clubNow().day;
  return n > 0 ? target(1) <= lastDay() : view === 'day' ? day > today : (view === 'week' ? monday(day) : monthStart(day)) > today;
}

function move(n) {
  const today = clubNow().day, d = target(n);
  day = d < today ? today : d;
  renderView();
}

function renderView() {
  const today = clubNow().day, mon = monday(day);
  document.querySelectorAll('[data-view]').forEach(b => {
    b.classList.toggle('primary', b.dataset.view === view);
    b.setAttribute('aria-pressed', b.dataset.view === view);
  });
  document.querySelectorAll('[data-move]').forEach(b => {
    b.disabled = !canMove(Number(b.dataset.move));
    b.setAttribute('aria-label', `${b.dataset.move > 0 ? 'Next' : 'Previous'} ${view}`);
  });
  $('#days').hidden = view !== 'day';
  $('#gridKey').hidden = view === 'month';
  $('#viewHint').textContent = view === 'day' ? '' : 'Choose a day to see it in full or book.';
  $('#dayTitle').textContent = view === 'day' ? fmtLong(day)
    : view === 'week' ? `${fmtDay(mon)} to ${fmtDay(plusDays(mon, 6))}`
      : dateOf(day).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  if (view === 'day') { renderDays(today); renderGrid(); }
  if (view === 'week') renderWeek(today);
  if (view === 'month') renderMonth(today);
}

const kindOf = b => (me && (b.who === me || keyOf(b.opponent) === me) ? 'mine' : b.who ? 'taken' : 'club');
const dayBookings = d => state.bookings.filter(b => b.date === d).sort((a, b) => (a.start + a.table).localeCompare(b.start + b.table));

// One table's day as a strip from opening to closing time, with its bookings in place.
function lane(d, t, text) {
  const open = mins(state.settings.open), total = mins(state.settings.close) - open;
  const pc = m => Math.max(0, Math.min(100, (m - open) / total * 100));
  return `<span class="lane">${on(d, t).map(b => `<i class="${kindOf(b)}" style="left:${pc(mins(b.start))}%;width:${pc(mins(b.end)) - pc(mins(b.start))}%" title="${esc(`${b.start}–${b.end} ${players(b)}`)}">${text ? esc(players(b)) : ''}</i>`).join('')}</span>`;
}

function summary(d) {
  const n = dayBookings(d).length, free = tables().some(t => freeSlots(d, t).length);
  return !n ? 'no bookings' : !free ? 'full' : `${n} booking${n === 1 ? '' : 's'}`;
}

function renderWeek(today) {
  const s = state.settings, open = mins(s.open), close = mins(s.close), marks = range(open, close, 120);
  const at = m => `left:${(m - open) / (close - open) * 100}%`;
  const rows = range(0, 7, 1).map(n => plusDays(monday(day), n)).map(d => {
    const past = d < today;
    return `<button class="week-day ${d === today ? 'today' : ''}" data-day="${d}" ${past ? 'disabled' : ''} aria-label="${fmtLong(d)}, ${past ? 'past' : summary(d)}">
      <span class="wd"><b>${fmtDay(d).split(' ')[0].replace(',', '')}</b> ${Number(d.slice(8))}</span>
      <span class="lanes">${past ? '' : tables().map(t => `<small>${t}</small>${lane(d, t, true)}`).join('')}</span></button>`;
  }).join('');
  $('#grid').innerHTML = `<div class="week"><div class="week-head"><span></span><span class="hours">${marks.map(m => `<small style="${at(m)}">${hhmm(m).slice(0, 2)}</small>`).join('')}</span></div>${rows}</div>`;
}

function renderMonth(today) {
  const first = monthStart(day), from = monday(first), weeks = Math.ceil((dateOf(nextMonth(day)) - dateOf(from)) / (7 * DAY));
  const cells = range(0, weeks * 7, 1).map(n => plusDays(from, n)).map(d => {
    if (d.slice(0, 7) !== first.slice(0, 7)) return '<span></span>';
    const past = d < today, list = dayBookings(d);
    return `<button class="month-day ${d === today ? 'today' : ''}" data-day="${d}" ${past ? 'disabled' : ''} aria-label="${fmtLong(d)}, ${past ? 'past' : summary(d)}">
      <b>${Number(d.slice(8))}</b>${past ? '' : tables().map(t => lane(d, t)).join('')}
      <span class="entries">${list.slice(0, 3).map(b => `<small class="${kindOf(b)}">${b.start} ${esc(b.label)}</small>`).join('')}${list.length > 3 ? `<small>+${list.length - 3} more</small>` : ''}</span></button>`;
  });
  $('#grid').innerHTML = `<div class="month">${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(x => `<span class="mh">${x}</span>`).join('')}${cells.join('')}</div>
    <p class="muted">Each strip is one table from ${state.settings.open} to ${state.settings.close}. Shaded parts are booked.</p>`;
}

function renderDays(today) {
  const list = range(0, state.settings.daysAhead + 1, 1).map(n => plusDays(today, n));
  $('#days').innerHTML = list.map(d => {
    const free = tables().some(t => freeSlots(d, t).length);
    const [wd, dd, mm] = fmtDay(d).replace(',', '').split(' ');
    return `<button class="${d === day ? 'on' : ''}" data-day="${d}" aria-pressed="${d === day}"><small>${d === today ? 'Today' : wd}</small><b>${dd}</b><small>${free ? mm : 'Full'}</small></button>`;
  }).join('');
}

function renderGrid() {
  const s = state.settings, from = firstSlot(day), close = mins(s.close), ts = tables();
  if (from >= close) { $('#grid').innerHTML = '<p class="muted">The club has closed for today. Please choose another day.</p>'; return; }
  const open = canBook(day), line = m => 2 + (m - from) / s.slot;
  const cells = [`<span class="corner"></span>`, ...ts.map(t => `<b class="th" style="grid-column:${t + 1}">Table ${t}</b>`)];
  range(from, close, s.slot).forEach(m => cells.push(`<span class="time ${m % 60 ? 'half' : ''}" style="grid-row:${line(m)}">${hhmm(m)}</span>`));
  ts.forEach(t => {
    freeSlots(day, t).forEach(m => cells.push(`<button class="slot free" style="grid-column:${t + 1};grid-row:${line(m)}" data-table="${t}" data-start="${m}" aria-label="Book table ${t} at ${hhmm(m)}" ${open ? '' : 'disabled'}>${open ? 'Free' : ''}</button>`));
    on(day, t).filter(b => mins(b.end) > from && mins(b.start) < close).forEach(b => {
      const a = Math.max(from, mins(b.start)), z = Math.min(close, mins(b.end));
      const mine = me && (b.who === me || keyOf(b.opponent) === me);
      cells.push(`<div class="slot ${mine ? 'mine' : b.who ? 'taken' : 'club'}" style="grid-column:${t + 1};grid-row:${line(a)}/${line(z)}"><b>${esc(b.label)}</b>${b.opponent ? `<b>v ${esc(b.opponent)}</b>` : ''}${mins(b.end) - mins(b.start) > s.slot || !b.opponent ? `<small>${b.start}–${b.end}${b.who ? ' · ' + esc(b.game) : ''}</small>` : ''}</div>`);
    });
  });
  $('#grid').innerHTML = `${open ? '' : `<p class="muted">Booking for this day opens on ${fmtLong(plusDays(day, -s.daysAhead))}.</p>`}<div class="day-grid" style="grid-template-columns:54px repeat(${ts.length}, minmax(0, 1fr))">${cells.join('')}</div>`;
}

// Second player, game and payment: the same questions for members and the admin.
const sessionFields = keep => `<fieldset><legend>Who is playing?</legend>
    <label><input type="radio" name="solo" value="" checked> Two players</label>
    <label><input type="radio" name="solo" value="1"> Just me (practice)</label></fieldset>
  <div data-two><label>Second player's forename and surname<input name="opponent" list="allNames" maxlength="60" autocomplete="off" required></label>
    <datalist id="allNames">${options(state.people.map(p => [p.name, '']))}</datalist>
    <label>Game<select name="game" required></select></label></div>
  <fieldset><legend>How will you pay?</legend>${keep ? '<label><input type="radio" name="method" value="" checked> No change</label>' : ''}${state.settings.methods.map(m => `<label><input type="radio" name="method" value="${m}" required> ${m}</label>`).join('')}</fieldset>`;

const feeFor = (start, end) => Math.ceil((end - start) / state.settings.slot) * state.settings.feePerSlot;

// Ladder and League are only offered to players who are in them.
function fillGames(form, was = form.elements.game.value, all) {
  const p = state.people.find(x => x.key === form.elements.who.value), games = (!all && p && p.games) || state.settings.games;
  form.elements.game.innerHTML = (games.length > 1 ? '<option value="">Choose…</option>' : '') + options(games.map(g => [g, g]), was);
}

function wireSolo(form) {
  form.querySelectorAll('[name=solo]').forEach(x => {
    x.onchange = () => {
      const solo = form.elements.solo.value === '1', two = form.querySelector('[data-two]');
      two.hidden = solo;
      two.querySelectorAll('input, select').forEach(i => { i.disabled = solo; });
    };
  });
}

function bookForm(table, start) {
  const d = day, ends = finishes(d, table, start);
  if (!ends.length) return;
  const form = modal({
    title: `Book Table ${table}`,
    body: `<p><b>${fmtLong(d)}</b>, starting at <b>${hhmm(start)}</b></p>
      <label>Finish<select name="end">${options(ends.map(m => [hhmm(m), finishText(start, m)]), hhmm(ends[Math.min(1, ends.length - 1)]))}</select></label>
      ${nameField()}${sessionFields()}<p class="fee" aria-live="polite"></p>${pinField}`,
    ok: 'Book',
    onOk: async fd => {
      const who = fd.get('who'), end = fd.get('end');
      const j = await post({
        action: 'book', table, date: d, start: hhmm(start), end, who, pin: fd.get('pin'),
        solo: !!fd.get('solo'), opponent: fd.get('opponent'), game: fd.get('game'), method: fd.get('method')
      });
      setMe(who);
      const b = j.booked;
      return () => notice('Table booked', `<p><b>Table ${table}</b>, ${fmtLong(d)}<br>${hhmm(start)} to ${end}</p>
        <p>To pay: <b>${money(b.fee)}</b> by ${esc(b.method)}<br>Your reference: <span class="ref">${esc(b.ref)}</span></p>
        <p>${b.method === 'BACS' ? 'Please use this as the payment reference.' : 'Please write this and your name on the envelope.'}</p>
        ${b.bankDetails ? `<p class="bank">${esc(b.bankDetails)}</p>` : ''}`);
    }
  });
  wireSolo(form);
  form.elements.who.onchange = () => fillGames(form);
  fillGames(form);
  const fee = () => { form.querySelector('.fee').textContent = `Fee: ${money(feeFor(start, mins(form.elements.end.value)))}`; };
  form.elements.end.onchange = fee;
  fee();
}

const owedLine = b => `${fmtDay(b.date)}, ${b.start}–${b.end}, ${money(b.fee)} (${b.method}, ref ${b.ref})`;
const sum = list => list.reduce((t, b) => t + b.fee, 0);

function paymentsForm() {
  modal({
    title: 'Check what I owe', body: pinField, ok: 'Show',
    onOk: async fd => {
      const j = await post({ action: 'myPayments', who: me, pin: fd.get('pin') });
      return () => notice('What I owe', j.unpaid.length ? `<p>Not yet marked as paid: <b>${money(sum(j.unpaid))}</b></p><ul>${j.unpaid.map(b => `<li>${esc(owedLine(b))}</li>`).join('')}</ul>
        ${j.bankDetails ? `<p class="bank">${esc(j.bankDetails)}</p>` : ''}<p class="muted">A recent payment may not have been checked off yet.</p>` : '<p>Nothing. You are all paid up.</p>');
    }
  });
}

// Change a booking. The admin has no limit on length or how far ahead, and does not need the member's PIN.
function editForm(b, byAdmin) {
  if (!b) return;
  const s = state.settings, today = clubNow().day, length = mins(b.end) - mins(b.start);
  const days = range(0, s.daysAhead + 1, 1).map(n => plusDays(today, n));
  if (!days.includes(b.date)) days.push(b.date);
  const form = modal({
    title: `Change booking ${b.ref}`,
    body: `<input type="hidden" name="who" value="${esc(b.who)}">${byAdmin ? `<p>${esc(b.label)}</p>` : ''}
      <label>Day${byAdmin ? `<input name="date" type="date" min="${today}" required value="${b.date}">` : `<select name="date">${options(days.map(d => [d, fmtLong(d)]), b.date)}</select>`}</label>
      <label>Table<select name="table">${options(tables().map(t => [t, 'Table ' + t]), b.table)}</select></label>
      <div class="pair"><label>Start<select name="start" required></select></label><label>Finish<select name="end" required></select></label></div>
      ${sessionFields(true)}<p class="fee" aria-live="polite"></p>${byAdmin ? '' : pinField}`,
    ok: 'Save changes', cancel: 'Back',
    onOk: async fd => {
      const f = Object.fromEntries(fd), body = { id: b.id, table: f.table, date: f.date, start: f.start, end: f.end, solo: !!f.solo, opponent: f.opponent, game: f.game, method: f.method };
      const j = byAdmin ? await adminCall(Object.assign({ action: 'adminEdit' }, body)) : await post(Object.assign({ action: 'edit', who: b.who, pin: f.pin }, body));
      if (byAdmin) await refreshAdmin();
      return () => notice('Booking changed', `<p><b>Table ${f.table}</b>, ${fmtLong(f.date)}<br>${f.start} to ${f.end}</p>
        <p>To pay: <b>${money(j.edited.fee)}</b> by ${esc(j.edited.method)}<br>Your reference is still <b>${esc(j.edited.ref)}</b></p>`);
    }
  });
  const e = form.elements;
  // Offer only times that are free on the chosen day and table, keeping the current choice and length where possible.
  const fillEnds = want => {
    const start = e.start.value ? mins(e.start.value) : null;
    const ends = start === null ? [] : finishes(e.date.value, Number(e.table.value), start, b.id, byAdmin ? 1440 : Math.max(s.maxMinutes, length));
    e.end.innerHTML = options(ends.map(m => [hhmm(m), finishText(start, m)]), hhmm(ends.includes(want) ? want : ends[ends.length - 1] || 0));
    fee();
  };
  const fillStarts = () => {
    const was = e.start.value || b.start, len = e.end.value ? mins(e.end.value) - mins(was) : length;
    const free = e.date.value ? freeSlots(e.date.value, Number(e.table.value), b.id) : [];
    e.start.innerHTML = free.length ? options(free.map(m => [hhmm(m), hhmm(m)]), was) : '<option value="">No free times</option>';
    fillEnds(e.start.value ? mins(e.start.value) + len : 0);
  };
  const fee = () => {
    const len = e.end.value ? mins(e.end.value) - mins(e.start.value) : 0;
    form.querySelector('.fee').textContent = len ? `Fee: ${money(len === length ? b.fee : feeFor(0, len))}` : 'Please choose another day or table.';
  };
  let startWas = mins(b.start);
  e.date.onchange = e.table.onchange = () => { fillStarts(); startWas = e.start.value ? mins(e.start.value) : startWas; };
  e.start.onchange = () => { const len = mins(e.end.value) - startWas; startWas = mins(e.start.value); fillEnds(startWas + len); };
  e.end.onchange = fee;
  fillStarts();
  wireSolo(form);
  fillGames(form, b.game, byAdmin);
  if (b.opponent) e.opponent.value = b.opponent;
  else { e.solo.value = '1'; form.querySelector('[name=solo][value="1"]').onchange(); }
}

function cancelForm(id) {
  const b = state.bookings.find(x => x.id === id);
  if (!b) return;
  modal({
    title: 'Cancel booking',
    body: `<p>${describe(b)}</p>${pinField}`,
    ok: 'Cancel booking', cancel: 'Keep it',
    onOk: fd => post({ action: 'cancel', id, who: me, pin: fd.get('pin') }).then(() => null)
  });
}

function setMe(key) { me = key; store.set('bookingMe', me); render(); }

$('#myPayments').onclick = paymentsForm;
$('#me').onchange = e => setMe(e.target.value);
$('#playerView').addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.view) setView(b.dataset.view);
  if (b.dataset.move) move(Number(b.dataset.move));
  if (b.dataset.day) { day = b.dataset.day; setView('day'); }
  if (b.dataset.start) bookForm(Number(b.dataset.table), Number(b.dataset.start));
  if (b.dataset.edit) editForm(state.bookings.find(x => x.id === b.dataset.edit));
  if (b.dataset.cancel) cancelForm(b.dataset.cancel);
});

/* ---------- Admin ---------- */

const STATES = { unpaid: 'Unpaid', due: 'Not played yet', paid: 'Paid', refund: 'Cancelled, refund due', cancelled: 'Cancelled', free: 'No charge' };
const FILTERS = [['unpaid', 'Unpaid'], ['paid', 'Paid'], ['due', 'Not played yet'], ['refund', 'Refund due'], ['all', 'All sessions']];
let dates = null; // the date range the admin has chosen
const ALL_GAMES = ['Friendly', 'Ladder', 'League', 'Practice'];
let income = { games: ALL_GAMES, sessions: null }; // the income report on screen

async function renderAdmin(reload) {
  $('#playerView').hidden = true;
  const v = $('#adminView');
  v.hidden = false;
  v.dataset.ready = '1';
  if (!adminPin) {
    v.innerHTML = `<div class="panel"><h2>Admin</h2><form id="adminLogin"><label>Admin PIN
      <input name="pin" type="password" inputmode="numeric" required autocomplete="off"></label>
      <p class="err" role="alert"></p><button class="primary">Log in</button> <a href="#">Back to booking</a></form></div>`;
    $('#adminLogin').onsubmit = async e => {
      e.preventDefault();
      const err = e.target.querySelector('.err');
      try {
        adminPin = new FormData(e.target).get('pin');
        await adminCall({ action: 'adminLogin' });
        store.set('bookingAdmin', adminPin, true);
        refreshAdmin();
      } catch (x) {
        adminPin = '';
        err.textContent = x.message;
      }
    };
    return;
  }
  const today = clubNow().day;
  if (!dates) dates = { from: plusDays(today, -30), to: plusDays(today, 14) };
  if (reload || !adminCache) {
    try { adminCache = await adminCall(Object.assign({ action: 'adminData' }, dates)); }
    catch (x) {
      adminPin = '';
      store.set('bookingAdmin', '', true);
      await renderAdmin();
      v.querySelector('.err').textContent = x.message;
      return;
    }
  }
  const a = adminCache, s = a.settings;
  const times = range(mins(s.open), mins(s.close) + 1, state.settings.slot).map(m => [hhmm(m), hhmm(m)]);
  const field = (label, name, attrs = '') => `<label>${label}<input name="${name}" value="${esc(s[name])}" ${attrs}></label>`;
  v.innerHTML = `
    <div class="top-bar"><h2>Booking admin</h2><span><a href="#">Back to booking</a> · <button class="secondary sm" id="logout">Log out</button></span></div>

    <div class="panel"><h3>Sessions and payments</h3>
      <form id="dates" class="form-grid">
        <label>From<input name="from" type="date" required value="${dates.from}"></label>
        <label>To<input name="to" type="date" required value="${dates.to}"></label>
        <button class="secondary">Show these dates</button>
        <button type="button" class="secondary" id="csv">Download for Excel</button></form>
      <p class="err" id="payErr" role="alert"></p>
      <div id="payments"></div></div>

    <div class="panel"><h3>Who owes what</h3><div id="owed"></div></div>

    <div class="panel"><h3>Income</h3>
      <form id="income"><div class="form-grid">
        <label>Period<select name="period">${options([['this', 'This month'], ['last', 'Last month'], ['year', 'This year'], ['own', 'Choose dates']], income.period)}</select></label>
        <label>From<input name="from" type="date" required></label>
        <label>To<input name="to" type="date" required></label>
        <button class="primary">Show income</button></div>
        <fieldset class="games"><legend>Include</legend>${ALL_GAMES.map(g => `<label><input type="checkbox" name="game" value="${g}" ${income.games.includes(g) ? 'checked' : ''}> ${g}</label>`).join('')}</fieldset></form>
      <p class="err" id="incomeErr" role="alert"></p><div id="incomeTable"></div></div>

    <div class="panel"><h3>Book or reserve tables</h3>
      <p class="muted">Choose <b>Club use</b> for league nights or maintenance (no fee). Choose a game to book for a member. There is no limit on length or how far ahead.</p>
      <form id="reserve"><div class="form-grid">
        <label>Type<select name="game">${options([['Club use', 'Club use (no fee)'], ...state.settings.games.concat('Practice').map(g => [g, g])], '')}</select></label>
        <label><span id="labelText">Reason</span><input name="label" required maxlength="60" list="names" autocomplete="off"><datalist id="names">${options(state.people.map(p => [p.name, '']))}</datalist></label>
        <label data-game="two" hidden>Second player<input name="opponent" maxlength="60" list="names" required disabled autocomplete="off"></label>
        <label data-game="pay" hidden>Paying by<select name="method" disabled>${options(state.settings.methods.map(m => [m, m]))}</select></label>
        <label>Date<input name="date" type="date" required min="${today}" value="${today}"></label>
        <label>From<select name="start">${options(times.slice(0, -1), '')}</select></label>
        <label>To<select name="end">${options(times.slice(1), s.close)}</select></label>
        <label>Tables<select name="tables"><option value="all">All tables</option>${options(tables().map(t => [t, 'Table ' + t]))}</select></label>
        <label>Repeat<select name="repeat"><option value="weekly">Weekly</option><option value="daily">Daily</option></select></label>
        <label>Number of times<input name="times" type="number" min="1" max="60" value="1" required></label>
        <button class="primary">Book</button></div></form><p class="err" id="reserveErr" role="alert"></p></div>

    <div class="panel"><h3>Members</h3>
      <p class="muted">Ladder players (${a.sources.ladder} found) and league players (${a.sources.league} found) can already book with their own PIN. Add everyone else here. They can book Friendly and Practice sessions; Ladder and League are only offered to players in them.</p>
      <div class="table-wrap scroll"><table><tr><th>Name</th><th>PIN</th><th>Mobile</th><th>Email</th><th></th></tr>
      ${state.people.map(p => {
        const m = a.members.find(x => keyOf(x.name) === p.key), c = a.contacts[p.key] || {};
        return `<tr><td>${esc(p.name)}</td><td>${m ? `<code>${esc(m.pin)}</code>` : '<span class="muted">own PIN</span>'}</td><td>${esc(c.phone)}</td><td>${esc(c.email)}</td>
          <td><div class="actions"><button class="sm secondary" data-a="contact" data-key="${esc(p.key)}">Contact details</button>${m ? `
          ${c.phone ? `<a class="btn whatsapp sm" target="_blank" rel="noopener" href="https://wa.me/${esc(c.phone)}?text=${encodeURIComponent(welcome(m))}">Send PIN</a>` : ''}
          <button class="sm secondary" data-a="pin" data-id="${m.id}">New PIN</button>
          <button class="sm danger" data-a="remove" data-id="${m.id}">Remove</button>` : ''}</div></td></tr>`;
      }).join('')}
      </table></div>
      <p><button class="secondary" id="addMember">Add members</button></p></div>

    <div class="panel"><h3>Settings</h3><form id="settings"><div class="form-grid">
      ${field('Number of tables', 'tables', 'type="number" min="1" max="12" required')}
      ${field('Opening time', 'open', 'type="time" step="1800" required')}
      ${field('Closing time', 'close', 'type="time" step="1800" required')}
      ${field('Fee per half hour (£)', 'feePerSlot', 'type="number" min="0" max="100" step="0.01" required')}
      ${field('Longest booking (minutes)', 'maxMinutes', 'type="number" min="30" max="1440" step="30" required')}
      ${field('Days ahead members can book', 'daysAhead', 'type="number" min="1" max="60" required')}
      ${field('Ladder Google Sheet ID', 'ladderSheetId')}
      ${field('League Google Sheet ID', 'leagueSheetId')}
      ${field('Booking site address', 'siteUrl')}
      <label>New admin PIN (optional)<input name="newAdminPin" type="password" inputmode="numeric" autocomplete="off"></label></div>
      <p><label>Bank details for BACS (shown to members after they book, and in reminders)<textarea name="bankDetails" rows="3" maxlength="300">${esc(s.bankDetails)}</textarea></label></p>
      <button class="primary">Save settings</button></form><p class="err" id="setErr" role="alert"></p></div>

    <div class="panel"><h3>Activity log</h3><div class="log">${a.log.map(l => `<div><b>${fmtTime(l.time)}</b> ${esc(l.event)}</div>`).join('')}</div></div>`;

  renderPayments();
  wireIncome(today);
  $('#logout').onclick = () => { adminPin = ''; adminCache = null; picked.clear(); store.set('bookingAdmin', '', true); location.hash = ''; };
  $('#csv').onclick = downloadCsv;
  $('#dates').onsubmit = e => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    payAction({ action: 'adminPayments' }, f);
  };
  const reserve = $('#reserve');
  reserve.elements.game.onchange = e => {
    const club = e.target.value === 'Club use', on = { two: !club && e.target.value !== 'Practice', pay: !club };
    $('#labelText').textContent = club ? 'Reason' : 'Member';
    reserve.querySelectorAll('[data-game]').forEach(l => { l.hidden = !on[l.dataset.game]; l.querySelector('input, select').disabled = l.hidden; });
    if (!club) reserve.elements.tables.value = '1';
  };
  $('#addMember').onclick = () => modal({
    title: 'Add members',
    body: `<p>One person per line: forename and surname, then their mobile and email if you have them. You can paste rows from a spreadsheet.</p>
      <label>Members<textarea name="text" rows="8" required placeholder="Pat Smith, 07700 900123\nLee Jones, 07700 900456, lee@example.com"></textarea></label>`,
    ok: 'Add',
    onOk: async fd => {
      const j = await adminCall({ action: 'adminAddMembers', text: fd.get('text') });
      await refreshAdmin();
      return () => notice(`${j.added.length} added`, `${j.added.length ? `<table><tr><th>Name</th><th>PIN</th></tr>${j.added.map(m => `<tr><td>${esc(m.name)}</td><td><code>${esc(m.pin)}</code></td></tr>`).join('')}</table>
        <p class="muted">PINs stay in the Members list, where you can send each person theirs.</p>` : ''}
        ${j.problems.length ? `<p class="err">Not added:</p><ul>${j.problems.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}`);
    }
  });
  submitTo('#reserve', '#reserveErr', f => adminCall({
    action: 'adminBook', label: f.label, date: f.date, start: f.start, end: f.end, repeat: f.repeat, times: f.times,
    game: f.game, solo: f.game === 'Practice', opponent: f.opponent, method: f.method, tables: f.tables === 'all' ? tables() : [f.tables]
  }));
  submitTo('#settings', '#setErr', f => adminCall(Object.assign({ action: 'adminSettings' }, f)).then(() => {
    if (f.newAdminPin) { adminPin = f.newAdminPin; store.set('bookingAdmin', adminPin, true); }
  }));
}

const shown = () => adminCache.payments.sessions.filter(b => show === 'all' || b.state === show);

function renderPayments() {
  const p = adminCache.payments, list = shown(), all = p.sessions;
  const total = (...states) => money(sum(all.filter(b => states.includes(b.state))));
  const paidBy = m => money(sum(all.filter(b => b.state === 'paid' && b.method === m)));
  picked = new Set(list.filter(b => picked.has(b.id)).map(b => b.id));
  const canPick = b => ['unpaid', 'due', 'paid', 'refund'].includes(b.state);
  $('#payments').innerHTML = `
    <div class="totals"><div class="owed">Unpaid<b>${total('unpaid')}</b></div><div>Paid by BACS<b>${paidBy('BACS')}</b></div>
      <div>Paid in cash<b>${paidBy('Cash')}</b></div><div>Not played yet<b>${total('due')}</b></div></div>
    <div class="tabs">${FILTERS.map(([k, t]) => `<button class="sm ${k === show ? 'primary' : 'secondary'}" data-show="${k}" aria-pressed="${k === show}">${t} (${k === 'all' ? all.length : all.filter(b => b.state === k).length})</button>`).join('')}</div>
    <div class="table-wrap scroll"><table><tr><th><input type="checkbox" id="pickAll" aria-label="Select all"></th><th>Ref</th><th>Date</th><th>Time</th><th>Players</th><th>Game</th><th class="num">Fee</th><th>Method</th><th>Status</th><th></th></tr>
    ${list.map(b => `<tr><td>${canPick(b) ? `<input type="checkbox" data-pick="${esc(b.id)}" ${picked.has(b.id) ? 'checked' : ''} aria-label="Select ${esc(b.ref)}">` : ''}</td>
      <td><b>${esc(b.ref)}</b></td><td class="nowrap">${fmtDay(b.date)}</td><td class="nowrap">${b.start}–${b.end}<br><span class="muted">Table ${b.table}</span></td><td>${esc(players(b))}</td><td>${esc(b.game)}</td>
      <td class="num">${money(b.fee)}</td><td>${b.fee ? `<select data-method="${esc(b.id)}" aria-label="Payment method for ${esc(b.ref)}">${options(state.settings.methods.map(m => [m, m]), b.method)}</select>` : ''}</td>
      <td><span class="state ${b.state}">${STATES[b.state]}</span></td>
      <td>${b.state === 'cancelled' || b.state === 'refund' ? '' : `<div class="actions">${b.who && ['due', 'paid'].includes(b.state) && !hasBegun(b) ? `<button class="sm secondary" data-a="edit" data-id="${esc(b.id)}">Edit</button>` : ''}
        <button class="sm danger" data-a="cancel" data-id="${esc(b.id)}">Cancel</button></div>`}</td></tr>`).join('') || `<tr><td colspan="10" class="muted">No sessions to show for these dates.</td></tr>`}
    </table></div>
    <div class="actions">${show === 'refund' ? '' : '<button class="primary" data-paid="1">Mark ticked as paid</button>'}<button class="secondary" data-paid="">Mark ticked as ${show === 'refund' ? 'refunded' : 'not paid'}</button><span id="pickTotal" class="muted" aria-live="polite"></span></div>`;
  pickTotal();

  const who = {};
  p.unpaid.forEach(b => { (who[b.who] = who[b.who] || []).push(b); });
  const debtors = Object.entries(who).sort((x, y) => sum(y[1]) - sum(x[1]));
  $('#owed').innerHTML = debtors.length ? `<p>${money(sum(p.unpaid))} owed by ${debtors.length} member${debtors.length === 1 ? '' : 's'}, for all dates. <span class="muted">Reminders open in WhatsApp or your email, ready for you to check and send.</span></p>` +
    debtors.map(([key, list]) => {
      const c = adminCache.contacts[key] || {}, text = reminder(list);
      return `<div class="debtor"><div class="debtor-head"><b>${esc(list[0].label)}</b><b>${money(sum(list))}</b></div>
        <ul>${list.map(b => `<li>${esc(owedLine(b))}</li>`).join('')}</ul>
        <div class="actions">${c.phone ? `<a class="btn whatsapp sm" target="_blank" rel="noopener" href="https://wa.me/${esc(c.phone)}?text=${encodeURIComponent(text)}">WhatsApp</a>` : ''}
        ${c.email ? `<a class="btn sm" href="mailto:${encodeURIComponent(c.email).replace('%40', '@')}?subject=${encodeURIComponent('Unpaid snooker sessions')}&body=${encodeURIComponent(text.replace(/\n/g, '\r\n'))}">Email</a>` : ''}
        <button class="sm secondary" data-a="contact" data-key="${esc(key)}">${c.phone && c.email ? 'Contact details' : `Add ${c.phone ? 'email' : c.email ? 'mobile' : 'mobile or email'}`}</button>
        <button class="sm secondary" data-a="allPaid" data-key="${esc(key)}">Mark all as paid</button></div></div>`;
    }).join('') : '<p class="muted">Nobody owes anything.</p>';
}

const welcome = m => `Hi ${m.name.split(' ')[0]}, you can now book the snooker tables online at ${location.href.split('#')[0]}\n\nChoose your name and use your PIN: ${m.pin}\n\nPlease keep your PIN private. Patteson Social Club Snooker`;

function reminder(list) {
  const bank = adminCache.settings.bankDetails;
  return `Hi ${list[0].label.split(' ')[0]}, our records show ${list.length === 1 ? 'an unpaid snooker session' : `${list.length} unpaid snooker sessions`} (total ${money(sum(list))}):\n\n${list.map(b => '- ' + owedLine(b)).join('\n')}\n\n` +
    `Please pay by BACS using the reference shown, or by cash in an envelope with the reference on it.${bank ? '\n\n' + bank : ''}\n\nIf you have already paid, please tell me when and how. Thank you, Patteson Social Club Snooker`;
}

function pickTotal() {
  const list = shown().filter(b => picked.has(b.id));
  $('#pickTotal').textContent = list.length ? `${list.length} ticked, ${money(sum(list))}` : '';
  document.querySelectorAll('[data-paid]').forEach(b => { b.disabled = !list.length; });
}

// Any change to payments: send it, then redraw only the payment panels.
async function payAction(body, range) {
  const err = $('#payErr');
  err.textContent = '';
  try {
    const j = await adminCall(Object.assign({}, range || dates, body));
    if (range) dates = range;
    adminCache.payments = j.payments;
    picked.clear();
    income.sessions = null;
  } catch (x) { err.textContent = x.message; }
  renderPayments();
}

/* Income: sessions are counted on the day they are played, using the same data as the payments list. */

function periodDates(period, today) {
  const first = today.slice(0, 8) + '01', end = d => plusDays(nextMonth(d), -1), last = monthStart(plusDays(first, -1));
  if (period === 'last') return { from: last, to: end(last) };
  if (period === 'year') return { from: today.slice(0, 4) + '-01-01', to: today.slice(0, 4) + '-12-31' };
  return { from: first, to: end(first) };
}

function wireIncome(today) {
  const f = $('#income'), e = f.elements;
  const setDates = d => { e.from.value = d.from; e.to.value = d.to; };
  setDates(income.from ? income : periodDates('this', today));
  e.period.onchange = () => { if (e.period.value !== 'own') setDates(periodDates(e.period.value, today)); };
  e.from.oninput = e.to.oninput = () => { e.period.value = 'own'; };
  f.querySelectorAll('[name=game]').forEach(c => {
    c.onchange = () => { income.games = [...f.querySelectorAll('[name=game]:checked')].map(x => x.value); renderIncome(); };
  });
  f.onsubmit = async ev => {
    ev.preventDefault();
    $('#incomeErr').textContent = '';
    Object.assign(income, { period: e.period.value, from: e.from.value, to: e.to.value });
    try { income.sessions = (await adminCall({ action: 'adminPayments', from: income.from, to: income.to })).payments.sessions; }
    catch (x) { income.sessions = null; $('#incomeErr').textContent = x.message; }
    renderIncome();
  };
  renderIncome();
}

function incomeRows() {
  const row = (name, list) => {
    const part = (state, method) => sum(list.filter(b => state.includes(b.state) && (!method || b.method === method)));
    return {
      name, sessions: list.length, hours: list.reduce((t, b) => t + mins(b.end) - mins(b.start), 0) / 60,
      cash: part(['paid'], 'Cash'), bacs: part(['paid'], 'BACS'), received: part(['paid']), unpaid: part(['unpaid']), due: part(['due'])
    };
  };
  const list = income.sessions.filter(b => ['paid', 'unpaid', 'due'].includes(b.state) && income.games.includes(b.game));
  const rows = ALL_GAMES.filter(g => income.games.includes(g)).map(g => row(g, list.filter(b => b.game === g)));
  return rows.length > 1 ? rows.concat(row('Total', list)) : rows;
}

function renderIncome() {
  const box = $('#incomeTable');
  if (!income.sessions) { box.innerHTML = '<p class="muted">Choose a period, then <b>Show income</b>.</p>'; return; }
  if (!income.games.length) { box.innerHTML = '<p class="muted">Tick at least one type of game.</p>'; return; }
  const refunds = sum(income.sessions.filter(b => b.state === 'refund' && income.games.includes(b.game)));
  box.innerHTML = `<p><b>${fmtDate(income.from)} to ${fmtDate(income.to)}</b></p>
    <div class="table-wrap"><table class="income"><tr><th>Game</th><th class="num">Sessions</th><th class="num">Hours</th><th class="num">Cash</th><th class="num">BACS</th><th class="num">Received</th><th class="num">Unpaid</th><th class="num">Not played yet</th></tr>
    ${incomeRows().map(r => `<tr class="${r.name === 'Total' ? 'total' : ''}"><td>${r.name}</td><td class="num">${r.sessions}</td><td class="num">${r.hours}</td>
      ${['cash', 'bacs', 'received', 'unpaid', 'due'].map(k => `<td class="num ${k}">${money(r[k])}</td>`).join('')}</tr>`).join('')}</table></div>
    <p class="muted">Counted by the day of the session. Cancelled sessions and club use are left out.${refunds ? ` ${money(refunds)} is still to be refunded and is not included.` : ''}</p>
    <button class="secondary" id="incomeCsv">Download for Excel</button>`;
  $('#incomeCsv').onclick = () => saveFile(`snooker-income-${income.from}-to-${income.to}.csv`, toCsv([
    ['Game', 'Sessions', 'Hours', 'Cash', 'BACS', 'Received', 'Unpaid', 'Not played yet'],
    ...incomeRows().map(r => [r.name, r.sessions, r.hours, ...['cash', 'bacs', 'received', 'unpaid', 'due'].map(k => r[k].toFixed(2))])
  ]));
}

function toCsv(rows) {
  // A leading ' stops Excel treating a typed name as a formula.
  const cell = v => `"${String(v ?? '').replace(/^[=+\-@\t\r]/, "'$&").replace(/"/g, '""')}"`;
  return '\ufeff' + rows.map(r => r.map(cell).join(',')).join('\r\n');
}

function downloadCsv() {
  const head = ['Reference', 'Date', 'Start', 'Finish', 'Table', 'Booked by', 'Second player', 'Game', 'Fee', 'Method', 'Status', 'Marked paid on'];
  const uk = d => d.split('-').reverse().join('/');
  const rows = shown().map(b => [b.ref, uk(b.date), b.start, b.end, b.table, b.label, b.opponent, b.game, b.fee.toFixed(2), b.method, STATES[b.state], b.paidAt ? uk(b.paidAt.slice(0, 10)) : '']);
  const p = adminCache.payments;
  saveFile(`snooker-sessions-${show}-${p.from}-to-${p.to}.csv`, toCsv([head, ...rows]));
}

function saveFile(name, text) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// The old data stays on screen, and usable, until the new data arrives.
function refreshAdmin() { income.sessions = null; return renderAdmin(true); }

function submitTo(form, err, send) {
  $(form).onsubmit = async e => {
    e.preventDefault();
    const btn = e.target.querySelector('.primary');
    btn.disabled = true;
    $(err).textContent = '';
    try {
      await send(Object.fromEntries(new FormData(e.target)));
      await refreshAdmin();
    } catch (x) {
      $(err).textContent = x.message;
      btn.disabled = false;
    }
  };
}

$('#adminView').addEventListener('change', e => {
  const t = e.target;
  if (t.id === 'pickAll') {
    document.querySelectorAll('[data-pick]').forEach(c => { c.checked = t.checked; picked[t.checked ? 'add' : 'delete'](c.dataset.pick); });
    pickTotal();
  }
  if (t.dataset.pick) { picked[t.checked ? 'add' : 'delete'](t.dataset.pick); pickTotal(); }
  if (t.dataset.method) payAction({ action: 'adminSetMethod', id: t.dataset.method, method: t.value });
});

$('#adminView').addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.show) { show = b.dataset.show; picked.clear(); return renderPayments(); }
  if (b.dataset.paid !== undefined) { b.disabled = true; return payAction({ action: 'adminSetPaid', ids: [...picked], paid: !!b.dataset.paid }); }
  const { a, id, key } = b.dataset;
  if (!a) return;
  const member = adminCache.members.find(m => m.id === id);
  const ask = (title, text, body, after) => modal({
    title, body: `<p>${text}</p>`, ok: title, cancel: 'Back',
    onOk: async () => { const j = await adminCall(Object.assign({ id }, body)); await refreshAdmin(); return () => { if (after) after(j); }; }
  });
  if (a === 'edit') editForm(adminCache.payments.sessions.find(k => k.id === id), true);
  if (a === 'cancel') {
    const x = adminCache.payments.sessions.find(k => k.id === id);
    ask('Cancel booking', `${describe(x)}: ${esc(players(x))}. Nothing will be owed for it.${x.state === 'paid' ? ' It has been paid, so it will be listed as a refund due.' : ''}`, Object.assign({ action: 'adminCancel' }, dates));
  }
  if (a === 'allPaid') {
    const list = adminCache.payments.unpaid.filter(x => x.who === key);
    modal({
      title: 'Mark all as paid', body: `<p>${esc(list[0].label)}: ${list.length} session${list.length === 1 ? '' : 's'}, ${money(sum(list))}.</p>`, ok: 'Mark as paid',
      onOk: async () => { await payAction({ action: 'adminSetPaid', ids: list.map(x => x.id), paid: true }); }
    });
  }
  if (a === 'contact') {
    const c = adminCache.contacts[key] || {}, name = (state.people.find(p => p.key === key) || { name: adminCache.payments.unpaid.find(x => x.who === key).label }).name;
    modal({
      title: name,
      body: `<label>Mobile<input name="phone" type="tel" value="${esc(c.phone)}"></label><label>Email<input name="email" type="email" value="${esc(c.email)}"></label>`,
      ok: 'Save',
      onOk: async fd => { await adminCall({ action: 'adminContact', key, phone: fd.get('phone'), email: fd.get('email') }); await refreshAdmin(); }
    });
  }
  if (a === 'pin') {
    ask('Issue new PIN', `${esc(member.name)}'s current PIN will stop working.`, { action: 'adminResetPin' },
      j => notice('New PIN', `<p>${esc(member.name)}'s new PIN is:</p><p class="big-pin">${esc(j.pin)}</p>`));
  }
  if (a === 'remove') ask('Remove member', `${esc(member.name)} will no longer be able to book. Their existing bookings, and anything they owe, stay on record.`, { action: 'adminRemoveMember' });
});

/* ---------- Start ---------- */

window.addEventListener('hashchange', () => { if (state) setState(state); });
showRemembered();
load().catch(x => { $('#grid').innerHTML = `<p class="err">${esc(x.message)}</p>`; });
// Keep the page up to date, but not while someone is filling in a form.
setInterval(() => { if (!document.hidden && !$('#modal').open && !location.hash.startsWith('#admin')) load(true).catch(() => {}); }, 60 * 1000);
