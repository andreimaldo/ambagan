/* Ambagan. Mirrors the Excel workbook: Setup, Log, Matrix, Summary, Settlement.
   Data lives in `state`; calculations work in centavos; render* functions draw the page. */
'use strict';

const KEY = 'expense-splitter-v1';
const ALL = 'all';
const $ = id => document.getElementById(id);
const money = cents => (cents / 100).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/* ---------- State ---------- */
// people: [{id, name}]   expenses: [{description, by, for, amount}]  (by: a person id; for: list of ids, or ['all'])
// Every text box in Setup is a person; only boxes with a name count as members.
function newPerson() { return { id: 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), name: '' }; }
function members() { return state.people.filter(p => p.name); }
let state = load();
if (!state.people.length) state.people.push(newPerson());
function blankRow() { return { description: '', by: '', for: [], amount: '' }; }
function load() {
  try {
    const s = JSON.parse(localStorage.getItem(KEY));
    if (Array.isArray(s.people) && Array.isArray(s.expenses)) {
      // Older saved rows held a single name in "for".
      s.expenses.forEach(e => { if (!Array.isArray(e.for)) e.for = e.for ? [e.for] : []; });
      return s;
    }
  } catch (e) { /* storage empty or unavailable */ }
  return { people: [], expenses: [blankRow()] };
}
// Replace load() and save() to connect a real database.
function save() {
  try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) { /* page still works */ }
}

/* ---------- Calculations (no page access, safe to move to a server) ---------- */

// owes[i][j] = what person i owes person j after offsetting both directions.
// An expense is split equally among everyone in "Paid For"; "all" means everyone in Setup.
// A row that names a removed person is not counted until it is fixed.
function payMatrix(people, expenses) {
  const n = people.length;
  const index = new Map(people.map((p, i) => [p.id, i]));
  const direct = people.map(() => Array(n).fill(0)); // direct[payer][recipient]
  for (const e of expenses) {
    const payer = index.get(e.by);
    const cents = Math.round(Number(e.amount) * 100);
    if (payer === undefined || !(cents > 0)) continue;
    const to = e.for.includes(ALL) ? people.map((_, i) => i) : e.for.map(id => index.get(id));
    if (!to.length || to.includes(undefined)) continue;
    for (const i of to) direct[payer][i] += cents / to.length;
  }
  return people.map((_, i) => people.map((_, j) =>
    i === j ? 0 : Math.max(0, Math.round(direct[j][i] - direct[i][j]))));
}

// Positive net = To Receive, negative = To Pay, zero = Unaffected.
function netTotals(owes) {
  return owes.map((row, i) => {
    const receive = owes.reduce((sum, r) => sum + r[i], 0);
    const pay = row.reduce((sum, v) => sum + v, 0);
    return { receive, pay, net: receive - pay };
  });
}

// Optimal Transactions Algorithm ("Equal payments"). Fairness comes before a low payment count:
// every person who has to pay makes the same number of payments.
// 1. If each payer can settle with a single payment, do that.
// 2. Otherwise each payer pays every receiver, in proportion to what that receiver is due.
function optimalTransactions(nets) {
  const payers = [], receivers = [];
  nets.forEach((v, i) => {
    if (v < 0) payers.push({ i, due: -v });
    if (v > 0) receivers.push({ i, due: v });
  });
  return onePaymentEach(payers, receivers) || proportionalSplit(payers, receivers);
}

// Looks for a way to give each payer one receiver so every receiver is paid exactly.
// Returns null if there is none (or the search gets too long).
function onePaymentEach(payers, receivers) {
  if (payers.length < receivers.length) return null;
  const order = [...payers].sort((a, b) => b.due - a.due);
  const left = receivers.map(r => r.due);
  const chosen = [];
  let steps = 0;
  const place = n => {
    if (n === order.length) return left.every(v => v === 0);
    const tried = new Set(); // receivers with the same amount left are interchangeable
    for (let r = 0; r < left.length; r++) {
      if (left[r] < order[n].due || tried.has(left[r]) || ++steps > 200000) continue;
      tried.add(left[r]);
      left[r] -= order[n].due;
      chosen[n] = r;
      if (place(n + 1)) return true;
      left[r] += order[n].due;
    }
    return false;
  };
  if (!place(0)) return null;
  return order.map((p, n) => ({ from: p.i, to: receivers[chosen[n]].i, amount: p.due }))
    .sort((a, b) => a.from - b.from);
}

// Splits each payer's debt across all receivers. Shares are rounded down, then the
// leftover centavos are handed out so every payer's and receiver's total is exact.
function proportionalSplit(payers, receivers) {
  const total = receivers.reduce((sum, r) => sum + r.due, 0);
  const grid = payers.map(p => receivers.map(r => Math.floor(p.due * r.due / total)));
  const short = payers.map((p, i) => p.due - grid[i].reduce((a, b) => a + b, 0));
  const unpaid = receivers.map((r, j) => r.due - grid.reduce((a, row) => a + row[j], 0));
  const give = (i, j, amount) => { grid[i][j] += amount; short[i] -= amount; unpaid[j] -= amount; };
  // Empty shares are filled first so nobody ends up with fewer payments.
  grid.forEach((row, i) => row.forEach((v, j) => { if (!v && short[i] && unpaid[j]) give(i, j, 1); }));
  grid.forEach((row, i) => row.forEach((_, j) => give(i, j, Math.min(short[i], unpaid[j]))));

  return payers.flatMap((p, i) => receivers
    .map((r, j) => ({ from: p.i, to: r.i, amount: grid[i][j] }))
    .filter(x => x.amount > 0));
}

// The Minimum Transaction Algorithm ("Minimum transfers", same steps as the workbook):
// 1. pair a debtor and creditor with exactly equal amounts, if any;
// 2. otherwise the largest debtor pays the largest creditor;
// 3. repeat until all balances are zero.
// It keeps payments low but does not always reach the absolute minimum.
function minimumTransactions(nets) {
  const balance = nets.slice();
  const payments = [];
  while (balance.some(v => v < 0)) {
    let from = balance.findIndex(v => v < 0 && balance.includes(-v));
    let to;
    if (from >= 0) to = balance.indexOf(-balance[from]);
    else {
      from = balance.indexOf(Math.min(...balance));
      to = balance.indexOf(Math.max(...balance));
    }
    const amount = Math.min(-balance[from], balance[to]);
    if (!(amount > 0)) break;
    balance[from] += amount;
    balance[to] -= amount;
    payments.push({ from, to, amount });
  }
  return payments;
}

/* ---------- Rendering ---------- */
function el(tag, props, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

// A name is saved as it is typed. Invalid names are not saved.
function renderNames() {
  $('names').replaceChildren(...state.people.map(p => {
    const input = el('input', { value: p.name, maxLength: 40, ariaLabel: 'Name', placeholder: 'Name', autocomplete: 'off' });
    let before = p.name; // restored if the finished entry is not allowed
    input.onfocus = () => { before = p.name; };
    input.oninput = () => {
      const value = input.value.trim();
      const error = value ? checkName(value, p.id) : '';
      $('name-error').textContent = error;
      p.name = error ? before : value;
      renderLog();
      renderResults();
    };
    input.onchange = () => { input.value = p.name; };
    input.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); addPerson(); } };
    const remove = el('button', { type: 'button', textContent: '×', className: 'icon', ariaLabel: 'Remove name' });
    remove.onclick = () => {
      state.people = state.people.filter(x => x !== p);
      if (!state.people.length) state.people.push(newPerson());
      $('name-error').textContent = '';
      renderAll();
    };
    return el('li', {}, input, remove);
  }));
}

function addPerson() {
  state.people.push(newPerson());
  renderNames();
  $('names').lastElementChild.querySelector('input').focus();
  save();
}

function checkName(value, ownId) {
  const name = value.trim().toLowerCase();
  if (!name) return 'Enter a name.';
  if (name === ALL) return '"all" is reserved.';
  if (state.people.some(p => p.id !== ownId && p.name.toLowerCase() === name)) return 'That name is already listed.';
  return '';
}

function picker(row, field, label) {
  const select = el('select', { ariaLabel: label }, new Option('Select', ''));
  members().forEach(p => select.add(new Option(p.name, p.id)));
  const known = [...select.options].some(o => o.value === row[field]);
  if (!known) { select.add(new Option('(removed name)', row[field])); select.className = 'invalid'; }
  select.value = row[field];
  select.onchange = () => { row[field] = select.value; select.className = ''; renderResults(); };
  return select;
}

// "Paid For" picker: tick one or more names, or "all".
function multiPicker(row) {
  const summary = el('summary', { ariaLabel: 'Paid For' });
  const list = el('div', {});
  const box = el('details', { className: 'multi' }, summary, list);
  const names = new Map([[ALL, 'All'], ...members().map(p => [p.id, p.name])]);
  const refresh = () => {
    summary.textContent = row.for.map(id => names.get(id) || '(removed name)').join(', ') || 'Select';
    summary.className = row.for.every(id => names.has(id)) ? '' : 'invalid';
  };
  const draw = () => {
    const ids = [...names.keys(), ...row.for.filter(id => !names.has(id))];
    list.replaceChildren(...ids.map(id => {
      const check = el('input', { type: 'checkbox', checked: row.for.includes(id) });
      check.onchange = () => {
        // "all" and individual names exclude each other.
        if (!check.checked) row.for = row.for.filter(x => x !== id);
        else row.for = id === ALL ? [ALL] : [...row.for.filter(x => x !== ALL), id];
        list.querySelectorAll('input').forEach((c, i) => { c.checked = row.for.includes(ids[i]); });
        refresh();
        renderResults();
      };
      return el('label', {}, check, names.get(id) || '(removed name)');
    }));
  };
  draw();
  refresh();
  return box;
}

function renderLog() {
  $('expenses').replaceChildren(...state.expenses.map((row, i) => {
    const text = el('input', { value: row.description, ariaLabel: 'Description', placeholder: 'Description' });
    text.oninput = () => { row.description = text.value; save(); };
    const amount = el('input', { inputMode: 'decimal', value: row.amount, ariaLabel: 'Amount', placeholder: 'Amount', className: 'num' });
    amount.oninput = () => {
      row.amount = amount.value.trim().replace(/,/g, '');
      amount.className = Number(row.amount) >= 0 ? 'num' : 'num invalid';
      renderResults();
    };
    const remove = el('button', { type: 'button', textContent: '×', ariaLabel: 'Remove row' });
    remove.onclick = () => { state.expenses.splice(i, 1); renderLog(); renderResults(); };
    return el('tr', {}, ...[text, el('div', { className: 'pick' }, picker(row, 'by', 'Paid By')), multiPicker(row), amount, remove]
      .map(control => el('td', {}, control)));
  }));
}

/* The matrix is drawn as an SVG image so it stays sharp at any zoom. */
let zoom = 1;
let imageSize = { width: 0, height: 0 };
function renderMatrix(owes) {
  const people = members();
  if (!people.length) {
    imageSize = { width: 0, height: 0 };
    $('viewport').replaceChildren(el('p', { textContent: 'Add names in Setup to see the matrix.' }));
    return;
  }
  const W = 110, H = 36;
  const svgNode = (tag, attrs) => {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    return node;
  };
  imageSize = { width: W * (people.length + 1) + 2, height: H * (people.length + 1) + 2 };
  const svg = svgNode('svg', { viewBox: `-1 -1 ${imageSize.width} ${imageSize.height}`, role: 'img', 'aria-label': 'Matrix' });
  const cell = (col, row, value, cls) => {
    const label = value.length > 13 ? value.slice(0, 12) + '…' : value;
    const text = svgNode('text', { x: col * W + W / 2, y: row * H + H / 2 + 5, 'text-anchor': 'middle' });
    text.textContent = label;
    const title = svgNode('title', {});
    title.textContent = value;
    text.append(title);
    svg.append(svgNode('rect', { x: col * W, y: row * H, width: W, height: H, class: cls }), text);
  };
  cell(0, 0, '→', 'head');
  people.forEach((p, i) => {
    cell(i + 1, 0, p.name, 'head');
    cell(0, i + 1, p.name, 'head');
    people.forEach((_, j) => cell(j + 1, i + 1, i === j ? '-' : money(owes[i][j]), owes[i][j] ? 'due' : ''));
  });
  $('viewport').replaceChildren(svg);
  applyZoom(zoom);
}

function applyZoom(value) {
  zoom = Math.min(4, Math.max(0.25, value));
  $('zoom-level').textContent = Math.round(zoom * 100) + '%';
  const svg = $('viewport').querySelector('svg');
  if (svg) {
    svg.setAttribute('width', imageSize.width * zoom);
    svg.setAttribute('height', imageSize.height * zoom);
  }
}

function renderSummary(totals) {
  $('totals').replaceChildren(...totals.map((t, i) => {
    const cls = t.net > 0 ? 'receive' : t.net < 0 ? 'pay' : 'none'; // row color shows the status
    return el('tr', { className: cls },
      el('td', { textContent: members()[i].name }),
      ...[t.receive, t.pay, t.net].map(v => el('td', { className: 'num', textContent: money(v) })));
  }));
}

function renderSettlement(payments) {
  const name = i => members()[i].name;
  $('payments').replaceChildren(...payments.map(p => el('li', {},
    el('span', { textContent: `${name(p.from)} → ${name(p.to)}` }),
    el('strong', { textContent: money(p.amount) }))));
  $('payment-count').textContent = payments.length ? `Total payments: ${payments.length}` : 'No payments needed.';
}

function renderResults() {
  const owes = payMatrix(members(), state.expenses);
  const totals = netTotals(owes);
  renderMatrix(owes);
  renderSummary(totals);
  const settle = state.algorithm === 'minimum' ? minimumTransactions : optimalTransactions;
  renderSettlement(settle(totals.map(t => t.net)));
  save();
}
function renderAll() {
  document.querySelector(`[name="algorithm"][value="${state.algorithm === 'minimum' ? 'minimum' : 'equal'}"]`).checked = true;
  renderNames();
  renderLog();
  renderResults();
}

/* ---------- Controls ---------- */
$('algorithm').onchange = event => { state.algorithm = event.target.value; renderResults(); };
$('add-person').onclick = addPerson;
$('add-row').onclick = () => { state.expenses.push(blankRow()); renderLog(); save(); };

// Two presses to reset, to avoid accidents.
let armed;
function disarm() {
  clearTimeout(armed);
  armed = null;
  $('clear-label').textContent = 'reset';
}
$('clear').onclick = () => {
  if (!armed) {
    $('clear-label').textContent = 'press again to reset';
    armed = setTimeout(disarm, 3000);
    return;
  }
  disarm();
  state = { people: [newPerson()], expenses: [blankRow()] };
  $('name-error').textContent = '';
  renderAll();
};

// Zoom: buttons, Ctrl + mouse wheel, or two-finger pinch. Scroll or drag to move around.
$('zoom-in').onclick = () => applyZoom(zoom * 1.25);
$('zoom-out').onclick = () => applyZoom(zoom / 1.25);
$('zoom-fit').onclick = () => applyZoom(1);
const viewport = $('viewport');
viewport.addEventListener('wheel', e => {
  if (!e.ctrlKey) return;
  e.preventDefault();
  applyZoom(zoom * (e.deltaY < 0 ? 1.1 : 1 / 1.1));
}, { passive: false });

const pointers = new Map();
const spread = () => { const [a, b] = [...pointers.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };
viewport.addEventListener('pointerdown', e => pointers.set(e.pointerId, { x: e.clientX, y: e.clientY }));
window.addEventListener('pointermove', e => {
  const last = pointers.get(e.pointerId);
  if (!last) return;
  const before = pointers.size === 2 ? spread() : 0;
  if (pointers.size === 1 && e.pointerType === 'mouse') {
    viewport.scrollLeft -= e.clientX - last.x;
    viewport.scrollTop -= e.clientY - last.y;
  }
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (before) applyZoom(zoom * spread() / before);
});
for (const type of ['pointerup', 'pointercancel']) window.addEventListener(type, e => pointers.delete(e.pointerId));

// Pressing a section title collapses or expands the section.
document.querySelectorAll('.section-title').forEach(button => {
  button.onclick = () => {
    const collapsed = button.closest('section').classList.toggle('collapsed');
    button.setAttribute('aria-expanded', String(!collapsed));
  };
});

// About, guide and support pop-ups. Close with ×, Esc or a click outside.
document.querySelectorAll('[data-dialog]').forEach(button => {
  button.onclick = () => $(button.dataset.dialog).showModal();
});
document.querySelectorAll('dialog').forEach(dialog => {
  dialog.querySelector('.close').onclick = () => dialog.close();
  dialog.onclick = event => { if (event.target === dialog) dialog.close(); };
});

// Close an open "Paid For" list when clicking elsewhere or pressing Esc.
document.addEventListener('click', event => {
  document.querySelectorAll('.multi[open]').forEach(box => { if (!box.contains(event.target)) box.open = false; });
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') document.querySelectorAll('.multi[open]').forEach(box => { box.open = false; });
});

renderAll();
