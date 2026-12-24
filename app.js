/* Ambagan. Mirrors the Excel workbook: Setup, Log, Matrix, Summary, Settlement.
   Data lives in `state`; calculations work in centavos; render* functions draw the page. */
'use strict';

const KEY = 'expense-splitter-v1';
const ALL = 'all';
const $ = id => document.getElementById(id);
const money = cents => (cents / 100).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/* ---------- State ---------- */
// people: [{id, name}]   expenses: [{description, by, for, amount}]  (by/for hold a person id)
let state = load();
function blankRow() { return { description: '', by: '', for: '', amount: '' }; }
function load() {
  try {
    const s = JSON.parse(localStorage.getItem(KEY));
    if (Array.isArray(s.people) && Array.isArray(s.expenses)) return s;
  } catch (e) { /* storage empty or unavailable */ }
  return { people: [], expenses: [blankRow()] };
}
// Replace load() and save() to connect a real database.
function save() {
  try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) { /* page still works */ }
}

/* ---------- Calculations (no page access, safe to move to a server) ---------- */

// owes[i][j] = what person i owes person j after offsetting both directions.
// "all" is split equally among the people currently in Setup, as in the workbook.
function payMatrix(people, expenses) {
  const n = people.length;
  const index = new Map(people.map((p, i) => [p.id, i]));
  const direct = people.map(() => Array(n).fill(0)); // direct[payer][recipient]
  const group = Array(n).fill(0);                    // group[payer], paid for "all"
  for (const e of expenses) {
    const payer = index.get(e.by);
    const cents = Math.round(Number(e.amount) * 100);
    if (payer === undefined || !(cents > 0)) continue;
    if (e.for === ALL) group[payer] += cents;
    else if (index.has(e.for)) direct[payer][index.get(e.for)] += cents;
  }
  const gross = (i, j) => direct[j][i] + group[j] / n;
  return people.map((_, i) => people.map((_, j) =>
    i === j ? 0 : Math.max(0, Math.round(gross(i, j) - gross(j, i)))));
}

// Positive net = To Receive, negative = To Pay, zero = Unaffected.
function netTotals(owes) {
  return owes.map((row, i) => {
    const receive = owes.reduce((sum, r) => sum + r[i], 0);
    const pay = row.reduce((sum, v) => sum + v, 0);
    return { receive, pay, net: receive - pay };
  });
}

// The Minimum Transaction Algorithm (same steps as the workbook):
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

function renderNames() {
  $('names').replaceChildren(...state.people.map(p => {
    const input = el('input', { value: p.name, maxLength: 40, ariaLabel: 'Name' });
    input.onchange = () => {
      const error = checkName(input.value, p.id);
      $('name-error').textContent = error;
      if (error) input.value = p.name;
      else { p.name = input.value.trim(); renderAll(); }
    };
    const remove = el('button', { type: 'button', textContent: '×', className: 'icon', ariaLabel: 'Remove name' });
    remove.onclick = () => { state.people = state.people.filter(x => x !== p); renderAll(); };
    return el('li', {}, input, remove);
  }));
}

function checkName(value, ownId) {
  const name = value.trim().toLowerCase();
  if (!name) return 'Enter a name.';
  if (name === ALL) return '"all" is reserved.';
  if (state.people.some(p => p.id !== ownId && p.name.toLowerCase() === name)) return 'That name is already listed.';
  return '';
}

function picker(row, field, withAll, label) {
  const select = el('select', { ariaLabel: label }, new Option('Select', ''));
  if (withAll) select.add(new Option(ALL, ALL));
  state.people.forEach(p => select.add(new Option(p.name, p.id)));
  const known = [...select.options].some(o => o.value === row[field]);
  if (!known) { select.add(new Option('(removed name)', row[field])); select.className = 'invalid'; }
  select.value = row[field];
  select.onchange = () => { row[field] = select.value; select.className = ''; renderResults(); };
  return select;
}

function renderLog() {
  $('expenses').replaceChildren(...state.expenses.map((row, i) => {
    const text = el('input', { value: row.description, ariaLabel: 'Description', placeholder: 'Description' });
    text.oninput = () => { row.description = text.value; save(); };
    const amount = el('input', { type: 'number', min: '0', step: '0.01', inputMode: 'decimal', value: row.amount, ariaLabel: 'Amount' });
    amount.oninput = () => { row.amount = amount.value; amount.className = Number(amount.value) < 0 ? 'invalid' : ''; renderResults(); };
    const remove = el('button', { type: 'button', textContent: '×', ariaLabel: 'Remove row' });
    remove.onclick = () => { state.expenses.splice(i, 1); renderLog(); renderResults(); };
    return el('tr', {}, ...[text, picker(row, 'by', false, 'Paid By'), picker(row, 'for', true, 'Paid For'), amount, remove]
      .map(control => el('td', {}, control)));
  }));
}

/* The matrix is drawn as an SVG image so it stays sharp at any zoom. */
let zoom = 1;
let imageSize = { width: 0, height: 0 };
function renderMatrix(owes) {
  const people = state.people;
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
  cell(0, 0, 'Names', 'head');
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
    const [status, cls] = t.net > 0 ? ['To Receive', 'receive'] : t.net < 0 ? ['To Pay', 'pay'] : ['Unaffected', 'none'];
    return el('tr', { className: cls },
      el('td', { textContent: state.people[i].name }),
      ...[t.receive, t.pay, t.net].map(v => el('td', { className: 'num', textContent: money(v) })),
      el('td', { textContent: status }));
  }));
}

function renderSettlement(payments) {
  const name = i => state.people[i].name;
  $('payments').replaceChildren(...payments.map(p => el('li', {},
    el('span', { textContent: `${name(p.from)} pays → ${name(p.to)}` }),
    el('strong', { textContent: money(p.amount) }))));
  $('payment-count').textContent = payments.length ? `Total payments: ${payments.length}` : 'No payments needed.';
}

function renderResults() {
  const owes = payMatrix(state.people, state.expenses);
  const totals = netTotals(owes);
  renderMatrix(owes);
  renderSummary(totals);
  renderSettlement(minimumTransactions(totals.map(t => t.net)));
  save();
}
function renderAll() { renderNames(); renderLog(); renderResults(); }

/* ---------- Controls ---------- */
$('add-name').onsubmit = event => {
  event.preventDefault();
  const input = $('new-name');
  const error = checkName(input.value);
  $('name-error').textContent = error;
  if (error) return;
  state.people.push({ id: 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), name: input.value.trim() });
  input.value = '';
  renderAll();
};
$('add-row').onclick = () => { state.expenses.push(blankRow()); renderLog(); save(); };

// Two clicks to clear, to avoid accidents.
let armed;
$('clear').onclick = () => {
  if (!armed) {
    $('clear').textContent = 'Click again to clear';
    armed = setTimeout(() => { armed = null; $('clear').textContent = 'Clear all data'; }, 3000);
    return;
  }
  clearTimeout(armed); armed = null;
  $('clear').textContent = 'Clear all data';
  state = { people: [], expenses: [blankRow()] };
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

// Eye buttons collapse or expand their section.
document.querySelectorAll('.eye').forEach(button => {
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

renderAll();
