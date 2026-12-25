'use strict';
/* FinVault frontend. Screens follow the Stitch export; every figure comes from the API. */

// ---------- helpers ----------
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const h = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nf = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const inr = p => (p < 0 ? '-' : '') + '₹' + nf.format(Math.abs(p) / 100);
const rupees = p => (p / 100).toFixed(2).replace(/\.00$/, '');
const pad = n => String(n).padStart(2, '0');
const today = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const thisMonth = () => today().slice(0, 7);
const shiftMonth = (m, n) => { const [y, mo] = m.split('-').map(Number); const d = new Date(y, mo - 1 + n, 1); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; };
const monthEnd = m => { const [y, mo] = m.split('-').map(Number); return `${m}-${pad(new Date(y, mo, 0).getDate())}`; };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthLabel = m => `${MONTHS[+m.slice(5, 7) - 1]} ${m.slice(0, 4)}`;
const dayLabel = d => `${d.slice(8, 10)} ${MONTHS[+d.slice(5, 7) - 1]} ${d.slice(0, 4)}`;
const icon = (name, cls = 'text-[18px]') => `<span class="material-symbols-outlined ${cls}" aria-hidden="true">${name}</span>`;
const pct = (a, b) => b > 0 ? Math.max(0, Math.min(100, a * 100 / b)) : 0;
const randomKey = () => [...crypto.getRandomValues(new Uint8Array(16))].map(x => x.toString(16).padStart(2, '0')).join('');

const TYPES = {
  expense: { label: 'Expense', short: 'Expense', cls: 'neg', sign: '-', color: '#F43F5E' },
  income: { label: 'Income', short: 'Income', cls: 'pos', sign: '+', color: '#10B981' },
  savings: { label: 'Savings deposit', short: 'Savings', cls: 'pri', sign: '', color: '#3B82F6' },
  withdrawal: { label: 'Savings withdrawal', short: 'Withdraw', cls: 'muted', sign: '', color: '#94A3B8' },
};
const METHODS = ['', 'UPI', 'Cash', 'Debit Card', 'Credit Card', 'Bank Transfer', 'Auto-Debit'];
const PALETTE = ['#3B82F6', '#10B981', '#F59E0B', '#F43F5E', '#38BDF8', '#A78BFA', '#F472B6', '#84CC16', '#94A3B8'];

const state = { user: null, month: thisMonth(), life: null, cats: null, goals: [], charts: [], seq: 0,
  tx: { view: 'daily', type: '', category: '', q: '', from: '', to: '', page: 1, month: null } };

const WAKING = 'The server is waking up. Wait a minute, then try again.';
class ApiError extends Error { constructor(msg, status) { super(msg); this.status = status; } }

async function api(path, method = 'GET', body) {
  let res;
  try {
    res = await fetch('/api' + path, { method, credentials: 'same-origin',
      headers: { 'X-Requested-With': 'finvault', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined });
  } catch (e) { throw new ApiError('Cannot reach the server. Check your connection.', 0); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && state.user) { state.user = null; closeModal(); location.hash = '#/login'; }
    const detail = Array.isArray(data.detail) ? 'Please check the values you entered.' : data.detail;
    throw new ApiError(detail || (res.status >= 502 ? WAKING : 'Something went wrong. Please try again.'), res.status);
  }
  return data;
}

let toastTimer;
function toast(msg, bad) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.remove('hidden', 'neg', 'pos');
  el.classList.add(bad ? 'neg' : 'pos');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), bad ? 5000 : 2500);
}
const guard = fn => async (...args) => { try { await fn(...args); } catch (e) { toast(e.message, true); } };

async function download(fmt, from, to, button) {
  const qs = new URLSearchParams();
  if (from) qs.set('from', from);
  if (to) qs.set('to', to);
  if (button) button.disabled = true;
  try {
    const res = await fetch(`/api/export.${fmt}?${qs}`, { credentials: 'same-origin' });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).detail || 'Export failed.');
    const name = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') || '')?.[1] || `finvault.${fmt}`;
    const url = URL.createObjectURL(await res.blob());
    const a = Object.assign(document.createElement('a'), { href: url, download: name });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    toast(`Downloaded ${name}`);
  } catch (e) { toast(e.message, true); }
  if (button) button.disabled = false;
}

function toggleTheme(force) {
  const root = document.documentElement;
  const dark = force ? force === 'dark' : !root.classList.contains('dark');
  root.classList.toggle('dark', dark);
  try { localStorage.setItem('finvault_theme', dark ? 'dark' : 'light'); } catch (e) { /* storage blocked */ }
}

// ---------- charts ----------
function chart(id, config) {
  const el = document.getElementById(id);
  if (!el) return;
  const dark = document.documentElement.classList.contains('dark');
  Chart.defaults.color = dark ? '#94A3B8' : '#475569';
  Chart.defaults.borderColor = 'rgba(148,163,184,0.14)';
  Chart.defaults.font.family = 'JetBrains Mono';
  Chart.defaults.font.size = 11;
  config.options = { responsive: true, maintainAspectRatio: false, animation: { duration: 200 }, ...config.options };
  config.options.plugins = { ...config.options.plugins, tooltip: { callbacks: {
    label: c => ` ${c.dataset.label || c.label}: ${inr(Math.round((config.type === 'doughnut' ? c.parsed : config.options.indexAxis === 'y' ? c.parsed.x : c.parsed.y) * 100))}` } } };
  state.charts.push(new Chart(el, config));
}
const rupeeAxis = { beginAtZero: true, ticks: { callback: v => new Intl.NumberFormat('en-IN', { notation: 'compact' }).format(v) } };
const emptyNote = text => `<div class="h-full min-h-[120px] flex items-center justify-center text-center muted text-body-sm">${h(text)}</div>`;

// ---------- shell ----------
const NAV = [['overview', 'Overview'], ['dashboard', 'Dashboard'], ['transactions', 'Transactions'], ['analytics', 'Analytics'],
  ['budgets', 'Budgets'], ['goals', 'Savings Goals'], ['settings', 'Settings']];

const logo = tag => `<div class="flex items-center gap-2.5 shrink-0">
  <div class="w-7 h-7 rounded bg-light-primary/10 dark:bg-dark-primary/15 border border-light-primary/30 dark:border-dark-primary/40 flex items-center justify-center pri">${icon('terminal')}</div>
  <span class="font-headline font-bold tracking-tight text-title-md ink">FINVAULT</span>
  ${tag ? `<span class="hidden sm:inline px-1.5 py-0.5 text-[10px] font-mono uppercase tracking-wider rounded chip">${tag}</span>` : ''}</div>`;
const themeButton = () => `<button type="button" data-act="theme" aria-label="Toggle colour theme" class="btn-secondary !px-2 h-9 w-9">${icon('contrast')}</button>`;

function monthOptions() {
  const now = thisMonth();
  const all = [...(state.life?.months || []), now, state.month].sort();
  const first = [all[0], shiftMonth(now, -11)].sort()[0];
  const out = [];
  for (let m = all[all.length - 1]; m >= first; m = shiftMonth(m, -1)) out.push(m);
  return out.map(m => `<option value="${m}" ${m === state.month ? 'selected' : ''}>${monthLabel(m)}</option>`).join('');
}

function shell(route) {
  const initials = state.user.name.split(/\s+/).slice(0, 2).map(w => w[0]).join('').toUpperCase();
  const link = ([id, label]) => `<a href="#/${id}" ${id === route ? 'aria-current="page"' : ''} class="px-3 py-1.5 rounded text-label-sm font-label whitespace-nowrap border ${id === route ? 'bg-light-surface-container-high dark:bg-dark-surface-container-high ink line' : 'border-transparent muted hover:bg-light-surface-container dark:hover:bg-dark-surface'}">${label}</a>`;
  const tab = (id, ic, label) => `<a href="#/${id}" class="flex-1 flex flex-col items-center gap-0.5 py-2 text-[11px] ${id === route ? 'pri' : 'muted'}">${icon(ic, 'text-[22px]')}${label}</a>`;
  return `
  <header class="sticky top-0 z-30 border-b line bg-light-surface/95 dark:bg-dark-background/95 backdrop-blur">
    <div class="max-w-[1440px] mx-auto px-4 md:px-gutter-lg h-14 flex items-center justify-between gap-gutter-sm">
      <div class="flex items-center gap-gutter-lg min-w-0">
        <a href="#/dashboard" aria-label="FinVault dashboard" class="[&_.font-headline]:hidden sm:[&_.font-headline]:inline">${logo('')}</a>
        <nav aria-label="Primary navigation" class="hidden lg:flex items-center gap-1">${NAV.map(link).join('')}</nav>
      </div>
      <div class="flex items-center gap-1.5 md:gap-2 shrink-0 ml-auto">
        <div class="flex items-center">
          <button type="button" data-act="prev-month" aria-label="Previous month" class="icon-btn">${icon('chevron_left')}</button>
          <select id="month-select" aria-label="Select month" class="field !w-auto !py-1.5 !pl-2.5 !pr-8 !font-mono !text-mono-sm uppercase">${monthOptions()}</select>
          <button type="button" data-act="next-month" aria-label="Next month" class="icon-btn">${icon('chevron_right')}</button>
        </div>
        <span class="hidden sm:block">${themeButton()}</span>
        <button type="button" data-act="add" class="btn-primary h-9 hidden sm:inline-flex" title="Keyboard shortcut: N">${icon('add', 'text-[16px]')}<span class="hidden md:inline">Record Entry</span></button>
        <a href="#/settings" aria-label="Account settings" class="w-8 h-8 rounded-full bg-light-surface-container dark:bg-dark-surface-container border line flex items-center justify-center font-mono text-mono-sm font-semibold ink">${h(initials)}</a>
      </div>
    </div>
    <nav aria-label="All sections" class="hidden md:flex lg:hidden gap-1 px-4 pb-2 overflow-x-auto">${NAV.map(link).join('')}</nav>
  </header>
  <main id="page" class="max-w-[1440px] w-full mx-auto px-4 md:px-gutter-lg py-gutter-lg pb-28 md:pb-gutter-lg flex flex-col gap-gutter-md">
    <div class="muted text-body-sm">Loading…</div>
  </main>
  <nav aria-label="Mobile navigation" class="md:hidden fixed bottom-0 inset-x-0 z-40 flex items-center border-t line bg-light-surface dark:bg-dark-surface">
    ${tab('dashboard', 'dashboard', 'Home')}${tab('transactions', 'receipt_long', 'History')}
    <div class="flex-1 flex justify-center"><button type="button" data-act="add" aria-label="Record entry" class="btn-primary !rounded-full w-12 h-12 !p-0">${icon('add', 'text-[26px]')}</button></div>
    ${tab('goals', 'savings', 'Goals')}
    <button type="button" data-act="more" class="flex-1 flex flex-col items-center gap-0.5 py-2 text-[11px] ${['overview', 'analytics', 'budgets', 'settings'].includes(route) ? 'pri' : 'muted'}">${icon('menu', 'text-[22px]')}More</button>
  </nav>`;
}

const title = (t, sub, actions = '') => `<div class="flex flex-wrap items-end justify-between gap-gutter-sm">
  <div><h1 class="font-headline text-headline-lg ink">${t}</h1><p class="font-body text-body-sm muted">${sub}</p></div>
  <div class="flex flex-wrap gap-2">${actions}</div></div>`;
const panel = (t, sub, body, side = '', cls = '') => `<section class="card p-4 md:p-gutter-lg flex flex-col gap-gutter-md min-w-0 ${cls}">
  <div class="flex items-start justify-between gap-gutter-sm"><div><h2 class="font-headline text-headline-md ink">${t}</h2><p class="text-body-sm muted">${sub}</p></div>${side}</div>${body}</section>`;
const stat = (label, value, note = '', cls = 'ink', side = '') => `<div class="bg-light-surface dark:bg-dark-surface p-gutter-md min-w-0">
  <div class="flex justify-between gap-2"><span class="kicker">${label}</span>${side}</div>
  <div class="num text-[22px] md:text-mono-lg font-semibold mt-1 break-words ${cls}">${value}</div><div class="text-body-sm muted mt-1">${note}</div></div>`;
const statGrid = (items, cols = 'sm:grid-cols-2 lg:grid-cols-4') => `<section class="grid grid-cols-1 ${cols} gap-px bg-light-outline-variant dark:bg-dark-outline-variant border line rounded-md overflow-hidden">${items.join('')}</section>`;
const bar = (value, max, color = '#10B981') => `<div class="bar"><div class="h-full rounded-full" style="width:${pct(value, max)}%;background:${color}"></div></div>`;

function change(now, before, goodWhenUp = true) {
  const diff = now - before;
  if (!diff) return '<span class="muted">no change</span>';
  const good = (diff > 0) === goodWhenUp;
  const rel = before ? ` (${diff > 0 ? '+' : '-'}${Math.abs(diff * 100 / before).toFixed(1)}%)` : '';
  return `<span class="${good ? 'pos' : 'neg'}">${diff > 0 ? '+' : ''}${inr(diff)}${rel}</span>`;
}

// ---------- modals ----------
let lastFocus;
function closeModal() { $('#modal-root').innerHTML = ''; document.body.style.overflow = ''; lastFocus?.focus?.(); }
function openModal(heading, body) {
  lastFocus = document.activeElement;
  document.body.style.overflow = 'hidden';
  $('#modal-root').innerHTML = `<div class="fixed inset-0 z-50 bg-dark-background/80 flex items-end sm:items-center justify-center sm:p-gutter-md" role="dialog" aria-modal="true" aria-labelledby="modal-title">
    <div class="card w-full sm:max-w-md max-h-[94vh] overflow-y-auto p-gutter-md sm:p-gutter-lg flex flex-col gap-gutter-md rounded-b-none sm:rounded-b-md">
      <div class="flex items-center justify-between border-b line pb-gutter-sm"><h2 id="modal-title" class="font-headline text-headline-md ink">${heading}</h2>
        <button type="button" data-act="close" aria-label="Close" class="icon-btn">${icon('close')}</button></div>${body}</div></div>`;
  return $('#modal-root');
}
const field = (label, control, cls = '') => `<label class="flex flex-col gap-1 ${cls}"><span class="font-label text-label-lg ink">${label}</span>${control}</label>`;
const formError = '<p class="form-error hidden neg text-body-sm" role="alert"></p>';
const formButtons = (save, extra = '') => `${formError}<div class="flex flex-wrap items-center justify-end gap-gutter-sm pt-gutter-sm border-t line">${extra}<button type="button" data-act="close" class="btn-secondary">Cancel</button><button type="submit" class="btn-primary">${save}</button></div>`;

function onSubmit(form, fn) {
  let busy = false;
  form.addEventListener('submit', async e => {
    e.preventDefault();
    if (busy) return;
    busy = true;
    const err = $('.form-error', form);
    err?.classList.add('hidden');
    try { await fn(e.submitter); }
    catch (ex) { if (err) { err.textContent = ex.message; err.classList.remove('hidden'); } else toast(ex.message, true); }
    busy = false;
  });
}

function confirmModal(heading, text, label, fn) {
  const m = openModal(heading, `<form class="flex flex-col gap-gutter-md"><p class="text-body-md ink">${h(text)}</p>${formError}
    <div class="flex justify-end gap-gutter-sm"><button type="button" data-act="close" class="btn-secondary">Cancel</button><button type="submit" class="btn-danger">${label}</button></div></form>`);
  onSubmit($('form', m), async () => { await fn(); closeModal(); await render(); });
}

const loadCats = async () => { state.cats = await api('/categories'); };

async function transactionModal(existing, preset = {}) {
  [state.cats, state.goals] = await Promise.all([api('/categories'), api('/goals')]);
  let type = existing?.type || preset.type || 'expense';
  const defaultDate = state.month === thisMonth() ? today() : monthEnd(state.month);
  const last = key => { try { return localStorage.getItem(`finvault_${key}`) || ''; } catch (e) { return ''; } };
  const m = openModal(existing ? 'Edit Transaction' : 'Record Transaction', `<form id="tx-form" class="flex flex-col gap-gutter-sm" novalidate>
    <div class="segment !grid grid-cols-4" role="group" aria-label="Transaction type">${Object.entries(TYPES).map(([k, t]) => `<button type="button" data-type="${k}" class="seg !px-1 !py-2">${t.short}</button>`).join('')}</div>
    <p id="type-hint" class="text-body-sm muted"></p>
    ${field('Amount (₹)', `<input name="amount" inputmode="decimal" autocomplete="off" placeholder="0.00" class="field !font-mono !text-[26px] !py-2.5" value="${existing ? rupees(existing.amount) : ''}">`)}
    <div class="grid grid-cols-2 gap-gutter-sm">
      ${field('Category', '<select name="category" class="field"></select>')}
      ${field('Date', `<input name="date" type="date" class="field !font-mono" value="${existing?.date || preset.date || defaultDate}">`)}
    </div>
    ${field('New category name', '<input name="custom" maxlength="40" class="field" placeholder="e.g. Pet Care">', 'custom-wrap hidden')}
    ${field('Savings goal (optional)', '<select name="goal" class="field"></select>', 'goal-wrap')}
    <div class="grid grid-cols-2 gap-gutter-sm">
      ${field('Payment method', `<select name="method" class="field">${METHODS.map(x => `<option value="${x}">${x || 'Not set'}</option>`).join('')}</select>`)}
      ${field('Note (optional)', `<input name="description" maxlength="200" class="field" value="${h(existing?.description)}" placeholder="What was it for?">`)}
    </div>
    ${formButtons('Save Entry', existing ? '' : '<button type="submit" name="again" class="btn-secondary mr-auto">Save &amp; add another</button>')}
  </form>`);
  const form = $('#tx-form', m), f = form.elements;

  function setType(next, keep) {
    type = next;
    $$('[data-type]', form).forEach(b => { b.classList.toggle('seg-on', b.dataset.type === type); b.setAttribute('aria-pressed', b.dataset.type === type); });
    const names = [...state.cats[type].all];
    if (keep && !names.includes(keep)) names.push(keep);
    f.method.value = existing ? existing.method : last(`method_${type}`);
    f.category.innerHTML = names.map(n => `<option>${h(n)}</option>`).join('') + '<option value="__custom__">+ Custom category</option>';
    f.category.value = keep || (names.includes(last(`cat_${type}`)) ? last(`cat_${type}`) : names[0]);
    $('.custom-wrap', form).classList.add('hidden');
    const savingsType = type === 'savings' || type === 'withdrawal';
    $('.goal-wrap', form).classList.toggle('hidden', !savingsType || !state.goals.length);
    const goalId = existing?.goal_id ?? preset.goal_id;
    f.goal.innerHTML = '<option value="">No specific goal</option>' + state.goals.filter(g => !g.archived || g.id === goalId).map(g => `<option value="${g.id}">${h(g.name)}</option>`).join('');
    f.goal.value = goalId ?? '';
    $('#type-hint', form).textContent = { expense: 'Money you spent.', income: 'Money you received.', savings: 'Money you moved into savings. Not counted as an expense.', withdrawal: 'Money you moved back out of savings. Not counted as income.' }[type];
  }
  setType(type, existing?.category);
  $$('[data-type]', form).forEach(b => b.addEventListener('click', () => setType(b.dataset.type)));
  f.category.addEventListener('change', () => { const custom = f.category.value === '__custom__'; $('.custom-wrap', form).classList.toggle('hidden', !custom); if (custom) f.custom.focus(); });
  f.amount.focus();

  let key = randomKey();
  onSubmit(form, async submitter => {
    const category = f.category.value === '__custom__' ? f.custom.value.trim() : f.category.value;
    if (!f.amount.value.trim()) throw new Error('Enter an amount.');
    if (!category) throw new Error('Name your new category.');
    const body = { type, amount: f.amount.value.trim(), category, date: f.date.value, method: f.method.value,
      description: f.description.value.trim(), goal_id: f.goal.value ? +f.goal.value : null, client_key: key };
    // When editing, a note that was only the auto-filled category name should follow a category change.
    if (existing && body.description === existing.category) body.description = '';
    await api(existing ? `/transactions/${existing.id}` : '/transactions', existing ? 'PUT' : 'POST', body);
    try { localStorage.setItem(`finvault_method_${type}`, body.method); localStorage.setItem(`finvault_cat_${type}`, category); } catch (e) { /* storage blocked */ }
    const again = submitter?.name === 'again';
    toast(`${TYPES[type].label} of ₹${body.amount} saved for ${dayLabel(body.date)}`);
    if (again) { key = randomKey(); f.amount.value = ''; f.description.value = ''; await loadCats(); setType(type, category); f.amount.focus(); }
    else { closeModal(); if (!existing) state.month = body.date.slice(0, 7); }
    await render();
  });
}

function goalModal(goal) {
  const m = openModal(goal ? 'Edit Goal' : 'Create Goal', `<form class="flex flex-col gap-gutter-sm">
    ${field('Goal name', `<input name="name" required maxlength="60" class="field" value="${h(goal?.name)}" placeholder="e.g. Emergency fund">`)}
    <div class="grid grid-cols-2 gap-gutter-sm">
      ${field('Target amount (₹)', `<input name="target" required inputmode="decimal" class="field !font-mono" value="${goal ? rupees(goal.target) : ''}">`)}
      ${field('Target date', `<input name="target_date" type="date" class="field !font-mono" value="${goal?.target_date || ''}">`)}
    </div>
    ${field('Already saved (₹)', `<input name="starting" inputmode="decimal" class="field !font-mono" value="${goal?.starting ? rupees(goal.starting) : ''}" placeholder="0">`)}
    <p class="text-body-sm muted">“Already saved” is the part of your opening savings balance set aside for this goal. It does not add new money.</p>
    ${formButtons('Save Goal', goal ? '<button type="button" id="del-goal" class="btn-secondary neg mr-auto">Delete</button>' : '')}</form>`);
  const f = $('form', m).elements;
  f.name.focus();
  $('#del-goal', m)?.addEventListener('click', () => confirmModal('Delete goal?', `“${goal.name}” will be removed. Its transactions stay in your history and savings balance.`, 'Delete goal', () => api(`/goals/${goal.id}`, 'DELETE')));
  onSubmit($('form', m), async () => {
    await api(goal ? `/goals/${goal.id}` : '/goals', goal ? 'PUT' : 'POST', { name: f.name.value, target: f.target.value, starting: f.starting.value || 0, target_date: f.target_date.value || null, archived: goal?.archived || false });
    closeModal(); toast('Goal saved'); await render();
  });
}

function budgetModal(budget) {
  const names = state.cats.expense.all;
  const m = openModal(budget ? 'Edit Budget' : 'Create Budget', `<form class="flex flex-col gap-gutter-sm">
    ${field('Expense category', `<select name="category" class="field" ${budget ? 'disabled' : ''}>${[...new Set([...(budget ? [budget.category] : []), ...names])].map(n => `<option>${h(n)}</option>`).join('')}</select>`)}
    ${field('Monthly limit (₹)', `<input name="amount" required inputmode="decimal" class="field !font-mono" value="${budget ? rupees(budget.amount) : ''}">`)}
    ${formButtons('Save Budget', budget ? '<button type="button" id="del-budget" class="btn-secondary neg mr-auto">Delete</button>' : '')}</form>`);
  const f = $('form', m).elements;
  if (budget) f.category.value = budget.category;
  f.amount.focus();
  $('#del-budget', m)?.addEventListener('click', () => confirmModal('Delete budget?', `The limit for ${budget.category} will be removed.`, 'Delete budget', () => api('/budgets?category=' + encodeURIComponent(budget.category), 'DELETE')));
  onSubmit($('form', m), async () => {
    await api('/budgets', 'PUT', { category: f.category.value, amount: f.amount.value });
    closeModal(); toast('Budget saved'); await render();
  });
}

function targetModal(s) {
  const m = openModal(`Savings target · ${monthLabel(s.month)}`, `<form class="flex flex-col gap-gutter-sm">
    ${field('Target for this month (₹)', `<input name="amount" required inputmode="decimal" class="field !font-mono" value="${s.target ? rupees(s.target) : ''}">`)}
    <p class="text-body-sm muted">This applies to ${monthLabel(s.month)} only. The target for other months is set in Settings.</p>${formButtons('Save Target')}</form>`);
  const f = $('form', m).elements;
  f.amount.focus();
  onSubmit($('form', m), async () => { await api(`/targets/${s.month}`, 'PUT', { amount: f.amount.value }); closeModal(); toast('Target saved'); await render(); });
}

// ---------- shared pieces ----------
function txList(rows) {
  if (!rows.length) return emptyNote('No entries in this month yet.');
  return `<ul class="divide-y divided">${rows.map(r => `<li class="flex items-center justify-between gap-3 py-3">
    <div class="flex items-center gap-2 min-w-0"><span class="w-2 h-2 rounded-full shrink-0" style="background:${TYPES[r.type].color}"></span>
    <div class="min-w-0"><div class="text-body-md font-medium ink truncate">${h(r.description)}</div><div class="num text-mono-sm muted">${dayLabel(r.date)} · ${h(r.category)}</div></div></div>
    <span class="num text-mono-md whitespace-nowrap ${TYPES[r.type].cls}">${TYPES[r.type].sign}${inr(r.amount)}</span></li>`).join('')}</ul>`;
}

const reportButtons = () => `<button type="button" data-act="month-pdf" class="btn-secondary btn-sm">${icon('picture_as_pdf', 'text-[16px]')}Monthly Report</button>
  <button type="button" data-act="month-csv" class="btn-secondary btn-sm">${icon('table_view', 'text-[16px]')}CSV</button>`;

// ---------- pages ----------
const PAGES = {
  async overview() {
    const [s, goals] = await Promise.all([api('/summary?month=' + state.month), api('/goals')]);
    const c = s.current, net = c.available + c.savings;
    const prevNet = s.previous.available + s.previous.savings;
    const live = goals.filter(g => !g.archived);
    return page => {
      page.innerHTML = title('Overview', `What you hold at the end of ${monthLabel(s.month)}`, `<a href="#/dashboard" class="btn-secondary btn-sm">${icon('dashboard', 'text-[16px]')}Open Dashboard</a>`) + `
      <div class="grid grid-cols-1 lg:grid-cols-3 gap-gutter-md">
        <section class="card p-4 md:p-gutter-lg lg:col-span-2 flex flex-col gap-gutter-md">
          <div class="flex flex-wrap justify-between gap-2"><div><span class="kicker">Money you hold</span><div class="num text-[30px] md:text-[34px] font-semibold ink">${inr(net)}</div></div>
          <div class="num text-mono-sm text-right"><span class="muted">vs ${monthLabel(s.previous.month)}</span><br>${change(net, prevNet)}</div></div>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-gutter-sm border-t line pt-gutter-md">
            <div><span class="kicker">Available balance</span><div class="num text-[18px] ink">${inr(c.available)}</div></div>
            <div><span class="kicker">Savings balance</span><div class="num text-[18px] pos">${inr(c.savings)}</div></div></div>
        </section>
        <section class="card p-4 md:p-gutter-lg flex flex-col gap-2">
          <span class="kicker">Savings rate · ${monthLabel(s.month)}</span>
          <div class="num text-[34px] font-semibold ${c.net_savings < 0 ? 'neg' : 'ink'}">${c.savings_rate === null ? '—' : c.savings_rate + '%'}</div>
          <p class="text-body-sm muted">${c.income ? `You kept ${inr(c.net_savings)} of ${inr(c.income)} received.` : 'Record income to see how much of it you keep.'}</p>
          ${bar(c.net_savings, c.income)}
        </section>
      </div>
      <div class="grid grid-cols-1 lg:grid-cols-2 gap-gutter-md">
        ${panel('Savings Goals', `${live.length} active`, live.length ? `<ul class="divide-y divided">${live.map(g => `<li class="py-3 flex flex-col gap-1.5"><div class="flex justify-between gap-2 text-body-md ink"><span class="truncate">${h(g.name)}</span><span class="num text-mono-sm whitespace-nowrap">${inr(g.saved)} / ${inr(g.target)}</span></div>${bar(g.saved, g.target)}</li>`).join('')}</ul>` : emptyNote('No goals yet.'), '<a href="#/goals" class="pri text-label-sm whitespace-nowrap">Manage goals →</a>')}
        ${panel('Budget Watch', `Spending against limits in ${monthLabel(s.month)}`, s.budgets.length ? `<ul class="divide-y divided">${s.budgets.map(b => `<li class="py-3 flex flex-col gap-1.5"><div class="flex justify-between gap-2 text-body-md ink"><span>${h(b.category)}</span><span class="num text-mono-sm ${b.spent > b.amount ? 'neg' : ''}">${inr(b.spent)} / ${inr(b.amount)}</span></div>${bar(b.spent, b.amount, b.spent > b.amount ? '#F43F5E' : '#3B82F6')}</li>`).join('')}</ul>` : emptyNote('No budgets set.'), '<a href="#/budgets" class="pri text-label-sm whitespace-nowrap">Manage budgets →</a>')}
      </div>`;
    };
  },

  async dashboard() {
    const s = await api('/summary?month=' + state.month);
    const c = s.current, p = s.previous;
    return page => {
      const first = !state.life.months.length;
      page.innerHTML = title('Dashboard', `${monthLabel(s.month)} cash flow, savings, and spending by category`, reportButtons()) +
        (first ? `<div class="card p-gutter-md flex flex-wrap items-center justify-between gap-gutter-sm"><p class="text-body-md ink">Start by entering what you already have, then record your first entry.</p><div class="flex gap-2"><a href="#/settings" class="btn-secondary btn-sm">Set opening balances</a><button type="button" data-act="add" class="btn-primary btn-sm">Record first entry</button></div></div>` : '') +
        statGrid([
          stat('Available balance', inr(c.available), 'Ready to spend at month end', c.available < 0 ? 'neg' : 'ink'),
          stat('Total income', inr(c.income), `${c.income_count} ${c.income_count === 1 ? 'entry' : 'entries'}`),
          stat('Total expenses', inr(c.expense), 'Savings transfers excluded'),
          stat('Net savings', inr(c.net_savings), 'Income − expenses', c.net_savings < 0 ? 'neg' : 'pos', c.savings_rate === null ? '' : `<span class="chip">${c.savings_rate}% rate</span>`),
        ]) +
        statGrid([
          stat('Savings deposits', inr(c.deposits), c.withdrawals ? `${inr(c.withdrawals)} withdrawn` : 'Moved into savings', 'pri !text-[18px]'),
          stat('Highest spend', s.highest ? h(s.highest.category) : '—', s.highest ? inr(s.highest.amount) : 'No expenses yet', 'ink !text-[18px]'),
          stat('Lowest spend', s.lowest ? h(s.lowest.category) : '—', s.lowest ? inr(s.lowest.amount) : 'Needs two categories', 'ink !text-[18px]'),
          stat(`Savings balance`, inr(c.savings), 'All savings to month end', 'pos !text-[18px]'),
        ]) +
        panel(`Compared with ${monthLabel(p.month)}`, 'Change from the previous month', `<div class="grid grid-cols-2 lg:grid-cols-4 gap-gutter-md num text-mono-md">
          <div><div class="kicker">Income</div>${change(c.income, p.income)}</div><div><div class="kicker">Expenses</div>${change(c.expense, p.expense, false)}</div>
          <div><div class="kicker">Net savings</div>${change(c.net_savings, p.net_savings)}</div><div><div class="kicker">Deposits</div>${change(c.deposits, p.deposits)}</div></div>`) +
        `<div class="grid grid-cols-1 lg:grid-cols-5 gap-gutter-md">
          ${panel('Income vs Expenditure', 'Last 6 months', '<div class="h-64"><canvas id="c-flow" aria-label="Income and expenses by month" role="img"></canvas></div>', '<span class="chip">INR (₹)</span>', 'lg:col-span-3')}
          ${panel('Expense Breakdown', `By category for ${monthLabel(s.month)}`, `<div class="h-64">${s.categories.length ? '<canvas id="c-cat" aria-label="Spending by category" role="img"></canvas>' : emptyNote('No expenses this month.')}</div>`, '', 'lg:col-span-2')}
        </div>
        <div class="grid grid-cols-1 lg:grid-cols-2 gap-gutter-md">
          ${panel('Monthly Savings Trend', 'Net savings over 6 months', '<div class="h-56"><canvas id="c-trend" aria-label="Net savings trend" role="img"></canvas></div>')}
          ${panel('Recent Transactions', `Latest in ${monthLabel(s.month)}`, txList(s.recent), '<a href="#/transactions" class="btn-secondary btn-sm whitespace-nowrap">All Transactions →</a>')}
        </div>`;
      const labels = s.series.map(x => monthLabel(x.month).slice(0, 3));
      chart('c-flow', { type: 'bar', data: { labels, datasets: [
        { label: 'Income', data: s.series.map(x => x.income / 100), backgroundColor: '#3B82F6', borderRadius: 3 },
        { label: 'Expenses', data: s.series.map(x => x.expense / 100), backgroundColor: '#F43F5E', borderRadius: 3 }] },
        options: { plugins: { legend: { position: 'bottom' } }, scales: { y: rupeeAxis } } });
      chart('c-cat', { type: 'doughnut', data: { labels: s.categories.map(x => x.category), datasets: [{ data: s.categories.map(x => x.amount / 100), backgroundColor: PALETTE, borderWidth: 0 }] },
        options: { cutout: '66%', plugins: { legend: { position: window.innerWidth < 640 ? 'bottom' : 'right' } } } });
      chart('c-trend', { type: 'line', data: { labels, datasets: [{ label: 'Net savings', data: s.series.map(x => x.net_savings / 100), borderColor: '#10B981', backgroundColor: 'rgba(16,185,129,0.12)', fill: true, tension: 0.3 }] },
        options: { plugins: { legend: { display: false } }, scales: { y: rupeeAxis } } });
    };
  },

  async transactions() {
    const t = state.tx;
    if (t.month !== state.month) Object.assign(t, { month: state.month, from: state.month + '-01', to: monthEnd(state.month), page: 1 });
    await loadCats();
    const names = [...new Set(Object.values(state.cats).flatMap(x => x.all))];
    return page => {
      page.innerHTML = title('Transactions &amp; History', 'Every entry, with daily, weekly, monthly and yearly views and exports', `<div class="segment" role="group" aria-label="History view">${['daily', 'weekly', 'monthly', 'yearly'].map(v => `<button type="button" data-view="${v}" class="seg ${t.view === v ? 'seg-on' : ''}" aria-pressed="${t.view === v}">${v}</button>`).join('')}</div>`) +
        statGrid([stat('Lifetime income', inr(state.life.income), '', 'pos !text-[18px]'), stat('Lifetime expenses', inr(state.life.expense), '', 'neg !text-[18px]'), stat('Lifetime savings deposits', inr(state.life.deposits), '', 'pri !text-[18px]')], 'sm:grid-cols-3') + `
        <section class="card p-gutter-md flex flex-col gap-gutter-sm">
          <div class="flex flex-wrap items-center gap-gutter-sm">
            <input id="tx-search" type="search" aria-label="Search transactions" placeholder="Search notes, category or method…" class="field !py-1.5 flex-1 min-w-[180px] max-w-xs" value="${h(t.q)}">
            <div class="segment flex-wrap">${[['', 'All'], ...Object.entries(TYPES).map(([k, v]) => [k, v.short])].map(([k, l]) => `<button type="button" data-filter="${k}" class="seg ${t.type === k ? 'seg-on' : ''}" aria-pressed="${t.type === k}">${l}</button>`).join('')}</div>
            <select id="tx-cat" aria-label="Filter by category" class="field !w-auto !py-1.5"><option value="">All categories</option>${names.map(n => `<option ${t.category === n ? 'selected' : ''}>${h(n)}</option>`).join('')}</select>
          </div>
          <div class="flex flex-wrap items-center justify-between gap-gutter-sm">
            <div class="flex flex-wrap items-center gap-2"><input id="tx-from" type="date" aria-label="From date" class="field !w-auto !py-1.5 !font-mono !text-mono-sm" value="${t.from}"><span class="muted">to</span><input id="tx-to" type="date" aria-label="To date" class="field !w-auto !py-1.5 !font-mono !text-mono-sm" value="${t.to}">
              <button type="button" id="all-time" class="btn-secondary btn-sm">All time</button></div>
            <div class="flex flex-wrap items-center gap-2">
              <select id="export-scope" aria-label="Export period" class="field !w-auto !py-1.5"><option value="range">Selected date range</option><option value="current">Current month</option><option value="previous">Previous month</option><option value="all">Full history</option></select>
              <button type="button" data-export="csv" class="btn-secondary btn-sm">${icon('table_view', 'text-[16px]')}CSV</button>
              <button type="button" data-export="pdf" class="btn-secondary btn-sm pri">${icon('picture_as_pdf', 'text-[16px]')}PDF Report</button>
            </div>
          </div>
          <p class="text-body-sm muted">Exports contain every entry in the chosen period, whatever search or type filter is on.</p>
        </section>
        <section id="tx-results" class="card overflow-hidden"></section>`;

      let searchTimer, ticket = 0;
      const results = guard(async () => {
        const mine = ++ticket;
        const qs = new URLSearchParams();
        for (const k of ['from', 'to', 'type', 'category']) if (t[k]) qs.set(k, t[k]);
        const box = $('#tx-results');
        if (t.view === 'daily') {
          if (t.q) qs.set('q', t.q);
          qs.set('page', t.page);
          const d = await api('/transactions?' + qs);
          if (mine !== ticket) return;
          t.page = d.page;
          state.rows = d.items;
          let lastDay = '';
          const rows = d.items.map(r => {
            let head = '';
            if (r.date !== lastDay) {
              lastDay = r.date;
              const x = d.day_totals[r.date];
              head = `<tr class="bg-light-surface-container/60 dark:bg-dark-surface-container/60"><td colspan="6" class="px-gutter-md py-1.5 num text-mono-sm"><span class="ink font-semibold">${dayLabel(r.date)}</span> <span class="muted ml-2">${[x.income && `in ${inr(x.income)}`, x.expense && `spent ${inr(x.expense)}`, x.deposits && `saved ${inr(x.deposits)}`].filter(Boolean).join(' · ')}</span></td></tr>`;
            }
            const actions = `<button type="button" data-edit="${r.id}" aria-label="Edit ${h(r.description)}" class="icon-btn">${icon('edit')}</button><button type="button" data-del="${r.id}" aria-label="Delete ${h(r.description)}" class="icon-btn">${icon('delete')}</button>`;
            return head + `<tr class="hover:bg-light-surface-container dark:hover:bg-dark-surface-container/50">
              <td class="td min-w-0"><div class="text-body-md font-medium ink break-words">${h(r.description)}</div><div class="md:hidden text-mono-sm num muted">${h(r.category)}${r.method ? ' · ' + h(r.method) : ''} · ${TYPES[r.type].short}</div></td>
              <td class="td hidden md:table-cell"><span class="chip">${h(r.category)}</span></td><td class="td hidden lg:table-cell num text-mono-sm muted">${h(r.method) || '—'}</td>
              <td class="td hidden md:table-cell"><span class="chip ${TYPES[r.type].cls}">${TYPES[r.type].short}</span></td>
              <td class="td text-right num text-mono-md whitespace-nowrap ${TYPES[r.type].cls}">${TYPES[r.type].sign}${inr(r.amount)}<div class="md:hidden">${actions}</div></td>
              <td class="td text-right whitespace-nowrap hidden md:table-cell">${actions}</td></tr>`;
          }).join('');
          box.innerHTML = d.total ? `<table class="w-full text-left border-collapse"><thead class="bg-light-surface-container dark:bg-dark-surface-container border-b line"><tr>
              <th class="th">Description</th><th class="th hidden md:table-cell">Category</th><th class="th hidden lg:table-cell">Method</th><th class="th hidden md:table-cell">Type</th><th class="th text-right">Amount</th><th class="th text-right hidden md:table-cell">Actions</th></tr></thead><tbody class="divide-y divided">${rows}</tbody></table>
            <div class="flex items-center justify-between gap-2 px-gutter-md py-3 border-t line num text-mono-sm muted"><span>Showing ${(d.page - 1) * d.size + 1}–${(d.page - 1) * d.size + d.items.length} of ${d.total}</span>
            <span class="flex items-center gap-2"><button type="button" data-page="-1" class="btn-secondary btn-sm" ${d.page === 1 ? 'disabled' : ''}>Prev</button>${d.page} / ${d.pages}<button type="button" data-page="1" class="btn-secondary btn-sm" ${d.page === d.pages ? 'disabled' : ''}>Next</button></span></div>`
            : `<div class="p-gutter-xl">${emptyNote('No entries match these filters. Try “All time” or record a new entry.')}</div>`;
        } else {
          qs.set('granularity', t.view);
          const list = await api('/history?' + qs);
          if (mine !== ticket) return;
          box.innerHTML = list.length ? `<div class="overflow-x-auto"><table class="w-full border-collapse"><thead class="bg-light-surface-container dark:bg-dark-surface-container border-b line"><tr><th class="th text-left">Period</th>${['Income', 'Expenses', 'Net savings', 'Deposits', 'Report'].map(x => `<th class="th text-right">${x}</th>`).join('')}</tr></thead><tbody class="divide-y divided">
            ${list.map(x => { const from = t.from && t.from > x.from ? t.from : x.from, to = t.to && t.to < x.to ? t.to : x.to; return `<tr><td class="td num text-mono-sm ink whitespace-nowrap">${h(x.label)}</td><td class="td text-right num text-mono-md pos">${inr(x.income)}</td><td class="td text-right num text-mono-md neg">${inr(x.expense)}</td><td class="td text-right num text-mono-md ${x.net_savings < 0 ? 'neg' : 'ink'}">${inr(x.net_savings)}</td><td class="td text-right num text-mono-md pri">${inr(x.deposits)}</td>
              <td class="td text-right whitespace-nowrap"><button type="button" class="icon-btn" data-row="pdf" data-from="${from}" data-to="${to}" aria-label="PDF for ${h(x.label)}">${icon('picture_as_pdf')}</button><button type="button" class="icon-btn" data-row="csv" data-from="${from}" data-to="${to}" aria-label="CSV for ${h(x.label)}">${icon('table_view')}</button></td></tr>`; }).join('')}
            </tbody></table></div><p class="px-gutter-md py-2 border-t line text-body-sm muted">Periods are limited to the dates above. Choose “All time” to see your full history.</p>` : `<div class="p-gutter-xl">${emptyNote('Nothing recorded in these dates.')}</div>`;
        }
      });
      const refresh = () => { t.page = 1; results(); };
      $('#tx-search').addEventListener('input', e => { t.q = e.target.value; clearTimeout(searchTimer); searchTimer = setTimeout(refresh, 200); });
      $('#tx-cat').addEventListener('change', e => { t.category = e.target.value; refresh(); });
      $('#tx-from').addEventListener('change', e => { t.from = e.target.value; refresh(); });
      $('#tx-to').addEventListener('change', e => { t.to = e.target.value; refresh(); });
      $('#all-time').addEventListener('click', () => { t.from = t.to = ''; $('#tx-from').value = $('#tx-to').value = ''; refresh(); });
      $$('[data-filter]', page).forEach(b => b.addEventListener('click', () => { t.type = b.dataset.filter; $$('[data-filter]', page).forEach(x => { x.classList.toggle('seg-on', x === b); x.setAttribute('aria-pressed', x === b); }); refresh(); }));
      $$('[data-view]', page).forEach(b => b.addEventListener('click', () => { t.view = b.dataset.view; $$('[data-view]', page).forEach(x => { x.classList.toggle('seg-on', x === b); x.setAttribute('aria-pressed', x === b); }); refresh(); }));
      $$('[data-export]', page).forEach(b => b.addEventListener('click', () => {
        const scope = $('#export-scope').value, now = thisMonth(), prev = shiftMonth(now, -1);
        const [from, to] = { current: [now + '-01', monthEnd(now)], previous: [prev + '-01', monthEnd(prev)], all: ['', ''], range: [t.from, t.to] }[scope];
        download(b.dataset.export, from, to, b);
      }));
      $('#tx-results').addEventListener('click', e => {
        const b = e.target.closest('button');
        if (!b) return;
        if (b.dataset.page) { t.page += +b.dataset.page; results(); }
        if (b.dataset.row) download(b.dataset.row, b.dataset.from, b.dataset.to, b);
        if (b.dataset.edit) guard(transactionModal)(state.rows.find(r => r.id === +b.dataset.edit));
        if (b.dataset.del) { const r = state.rows.find(x => x.id === +b.dataset.del); confirmModal('Delete transaction?', `${TYPES[r.type].label} of ${inr(r.amount)} on ${dayLabel(r.date)} will be permanently removed.`, 'Delete', () => api(`/transactions/${r.id}`, 'DELETE')); }
      });
      results();
    };
  },

  async analytics() {
    const s = await api('/summary?month=' + state.month);
    const c = s.current;
    const active = s.series.filter(x => x.count);
    const income = active.reduce((a, x) => a + x.income, 0), net = active.reduce((a, x) => a + x.net_savings, 0);
    const days = s.month === thisMonth() ? +today().slice(8) : +monthEnd(s.month).slice(8);
    return page => {
      const share = s.highest ? Math.round(s.highest.amount * 100 / c.expense) : 0;
      page.innerHTML = title('Analytics', `Six months to ${monthLabel(s.month)}`, reportButtons()) +
        statGrid([stat('Average daily spend', inr(Math.round(c.expense / days)), `${monthLabel(s.month)}, over ${days} days`),
          stat('Top expense category', s.highest ? h(s.highest.category) : '—', s.highest ? `${share}% of spending` : 'No expenses', 'pri !text-[18px]'),
          stat('6-month savings rate', income ? (net * 100 / income).toFixed(1) + '%' : '—', 'Net savings ÷ income', 'pos'),
          stat('6-month net savings', inr(net), 'Income − expenses', net < 0 ? 'neg' : 'ink')]) +
        `<div class="grid grid-cols-1 lg:grid-cols-2 gap-gutter-md">
          ${panel('Monthly Spending', 'Total expenses per month', '<div class="h-64"><canvas id="a-spend"></canvas></div>')}
          ${panel('Category-Wise Expenditure', monthLabel(s.month), `<div class="h-64">${s.categories.length ? '<canvas id="a-cat"></canvas>' : emptyNote('No expenses this month.')}</div>`)}
          ${panel('Income vs Expense', 'Monthly spread', '<div class="h-64"><canvas id="a-flow"></canvas></div>')}
          ${panel('Savings Balance', 'Accumulated savings at each month end', '<div class="h-64"><canvas id="a-save"></canvas></div>')}
        </div>`;
      const labels = s.series.map(x => monthLabel(x.month).slice(0, 3));
      const off = { plugins: { legend: { display: false } }, scales: { y: rupeeAxis } };
      chart('a-spend', { type: 'bar', data: { labels, datasets: [{ label: 'Expenses', data: s.series.map(x => x.expense / 100), backgroundColor: '#F43F5E', borderRadius: 3 }] }, options: { ...off } });
      chart('a-cat', { type: 'bar', data: { labels: s.categories.map(x => x.category), datasets: [{ label: 'Spent', data: s.categories.map(x => x.amount / 100), backgroundColor: '#3B82F6', borderRadius: 3 }] }, options: { indexAxis: 'y', plugins: { legend: { display: false } }, scales: { x: rupeeAxis } } });
      chart('a-flow', { type: 'line', data: { labels, datasets: [{ label: 'Income', data: s.series.map(x => x.income / 100), borderColor: '#10B981', tension: 0.3 }, { label: 'Expenses', data: s.series.map(x => x.expense / 100), borderColor: '#F43F5E', tension: 0.3 }] }, options: { plugins: { legend: { position: 'bottom' } }, scales: { y: rupeeAxis } } });
      chart('a-save', { type: 'line', data: { labels, datasets: [{ label: 'Savings balance', data: s.series.map(x => x.savings / 100), borderColor: '#3B82F6', backgroundColor: 'rgba(59,130,246,0.12)', fill: true, tension: 0.3 }] }, options: { ...off } });
    };
  },

  async budgets() {
    const [s] = await Promise.all([api('/summary?month=' + state.month), loadCats()]);
    return page => {
      const limit = s.budgets.reduce((a, b) => a + b.amount, 0), used = s.budgets.reduce((a, b) => a + b.spent, 0);
      page.innerHTML = title('Budget Management', `Monthly limits by category · spending shown for ${monthLabel(s.month)}`) + `
        <section class="card p-4 md:p-gutter-lg flex flex-wrap items-center justify-between gap-gutter-md">
          <div class="flex flex-wrap gap-gutter-xl"><div><span class="kicker">Total monthly budget</span><div class="num text-mono-lg ink">${inr(limit)}</div></div><div><span class="kicker">Consumed</span><div class="num text-mono-lg pri">${inr(used)}</div></div><div><span class="kicker">Remaining</span><div class="num text-mono-lg ${limit - used < 0 ? 'neg' : 'pos'}">${inr(limit - used)}</div></div></div>
          <button type="button" id="new-budget" class="btn-success">${icon('add_chart', 'text-[16px]')}Create Budget</button></section>
        <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-gutter-md">${s.budgets.map((b, i) => {
          const over = b.spent > b.amount, near = !over && b.spent >= b.amount * 0.8;
          const color = over ? '#F43F5E' : near ? '#F59E0B' : '#10B981';
          return `<button type="button" data-budget="${i}" class="card p-gutter-lg text-left flex flex-col gap-gutter-sm hover:border-light-primary dark:hover:border-dark-primary"><div class="flex justify-between gap-2"><div><h3 class="font-headline text-title-lg ink">${h(b.category)}</h3><p class="num text-mono-sm muted">Limit: ${inr(b.amount)}</p></div><span class="chip h-fit" style="color:${color}">${over ? 'EXCEEDED' : near ? Math.round(b.spent * 100 / b.amount) + '% USED' : 'ON TRACK'}</span></div>${bar(b.spent, b.amount, color)}<div class="flex justify-between num text-mono-sm"><span class="ink">${inr(b.spent)} spent</span><span class="${over ? 'neg' : 'muted'}">${over ? inr(b.spent - b.amount) + ' over' : inr(b.amount - b.spent) + ' left'}</span></div></button>`;
        }).join('') || `<div class="card p-gutter-xl md:col-span-2 lg:col-span-3">${emptyNote('No budgets yet. Create one to get a warning before you overspend.')}</div>`}</div>`;
      $('#new-budget').addEventListener('click', () => budgetModal());
      $$('[data-budget]', page).forEach(b => b.addEventListener('click', () => budgetModal(s.budgets[+b.dataset.budget])));
    };
  },

  async goals() {
    const [s, goals] = await Promise.all([api('/summary?month=' + state.month), api('/goals')]);
    const c = s.current;
    return page => {
      const saved = s.saved_toward_target;
      const max = Math.max(1, ...s.series.map(x => x.deposits - x.withdrawals));
      const card = g => {
        const done = g.saved >= g.target;
        return `<section class="card p-4 md:p-gutter-lg flex flex-col gap-gutter-sm ${g.archived ? 'opacity-60' : ''}">
          <div class="flex justify-between gap-2"><div class="min-w-0"><h3 class="font-headline text-title-lg ink break-words">${h(g.name)}</h3><p class="text-body-sm muted">${g.target_date ? 'Target date: ' + dayLabel(g.target_date) : 'No target date'}${g.archived ? ' · Archived' : ''}</p></div><span class="chip h-fit pos">${done ? '100% COMPLETED' : Math.floor(pct(g.saved, g.target)) + '%'}</span></div>
          ${bar(g.saved, g.target)}<div class="num text-mono-sm muted">${inr(g.saved)} / ${inr(g.target)}</div>
          <div class="flex flex-wrap justify-end gap-2 border-t line pt-gutter-sm"><button type="button" data-goal-edit="${g.id}" class="btn-secondary btn-sm">Edit Goal</button>
          ${done || g.archived ? `<button type="button" data-goal-archive="${g.id}" class="btn-secondary btn-sm">${g.archived ? 'Restore' : 'Archive'}</button>` : ''}${g.archived ? '' : `<button type="button" data-goal-add="${g.id}" class="btn-primary btn-sm">Record Contribution</button>`}</div></section>`;
      };
      page.innerHTML = title('Savings &amp; Goal Tracking', 'Daily savings, monthly targets, and goals', `<button type="button" id="daily-save" class="btn-primary">${icon('savings', 'text-[16px]')}Record Daily Savings</button><button type="button" id="new-goal" class="btn-success">${icon('flag', 'text-[16px]')}Create Goal</button>`) + `
        <div class="grid grid-cols-1 lg:grid-cols-3 gap-gutter-md">
          <section class="card p-4 md:p-gutter-lg lg:col-span-2 flex flex-col gap-gutter-lg">
            <div class="flex flex-wrap justify-between gap-gutter-md"><div><span class="kicker">Total savings accumulated</span><div class="num text-mono-lg pos">${inr(c.savings)}</div></div>
              <div><span class="kicker">${monthLabel(s.month)} saved / target</span><div class="num text-mono-lg ink">${inr(saved)} / ${s.target ? inr(s.target) : 'not set'}</div></div>
              <div><span class="kicker">Share of income saved</span><div class="num text-mono-lg pri">${c.deposit_rate === null ? '—' : c.deposit_rate + '%'}</div></div></div>
            <div class="flex flex-col gap-2"><div class="flex flex-wrap justify-between gap-2 num text-mono-sm muted"><span>MONTHLY TARGET PROGRESS</span><span>${s.target ? (saved >= s.target ? 'TARGET MET' : `${Math.floor(pct(saved, s.target))}% · ${inr(s.target - saved)} TO GO`) : ''}</span></div>${bar(saved, s.target)}
              <div class="flex justify-between items-center gap-2 text-body-sm muted"><span>Saved = deposits − withdrawals this month.</span><button type="button" id="set-target" class="btn-secondary btn-sm">${s.target ? 'Change target' : 'Set target'}</button></div></div>
          </section>
          ${panel('6-Month Comparison', `Saved per month · ${change(saved, s.previous.deposits - s.previous.withdrawals)} vs ${monthLabel(s.previous.month)}`, `<div class="flex items-end gap-2 h-32">${s.series.map(x => { const v = x.deposits - x.withdrawals; return `<div class="flex-1 flex flex-col items-center justify-end h-full gap-1" title="${monthLabel(x.month)}: ${inr(v)}${x.target ? ' of ' + inr(x.target) : ''}"><div class="w-full rounded-t" style="height:${pct(v, max)}%;background:${x.target && v >= x.target ? '#10B981' : '#3B82F6'};min-height:2px"></div><span class="num text-[10px] muted">${monthLabel(x.month).slice(0, 3).toUpperCase()}</span></div>`; }).join('')}</div><p class="text-body-sm muted">Green bars met that month’s target.</p>`)}
        </div>
        ${panel('Daily Savings', `Deposits on each day of ${monthLabel(s.month)}`, `<div class="h-40">${Object.keys(s.daily_savings).length ? '<canvas id="g-daily"></canvas>' : emptyNote('Nothing saved yet this month.')}</div>`)}
        <div class="grid grid-cols-1 md:grid-cols-2 gap-gutter-md">${goals.map(card).join('') || `<div class="card p-gutter-xl md:col-span-2">${emptyNote('No goals yet. Create one to track progress toward something specific.')}</div>`}</div>`;
      const days = Array.from({ length: +monthEnd(s.month).slice(8) }, (_, i) => i + 1);
      chart('g-daily', { type: 'bar', data: { labels: days, datasets: [{ label: 'Saved', data: days.map(d => (s.daily_savings[`${s.month}-${pad(d)}`] || 0) / 100), backgroundColor: '#3B82F6', borderRadius: 2 }] }, options: { plugins: { legend: { display: false } }, scales: { y: rupeeAxis } } });
      const byId = id => goals.find(g => g.id === +id);
      $('#daily-save').addEventListener('click', () => guard(transactionModal)(null, { type: 'savings' }));
      $('#new-goal').addEventListener('click', () => goalModal());
      $('#set-target').addEventListener('click', () => targetModal(s));
      $$('[data-goal-edit]', page).forEach(b => b.addEventListener('click', () => goalModal(byId(b.dataset.goalEdit))));
      $$('[data-goal-add]', page).forEach(b => b.addEventListener('click', () => guard(transactionModal)(null, { type: 'savings', goal_id: +b.dataset.goalAdd })));
      $$('[data-goal-archive]', page).forEach(b => b.addEventListener('click', guard(async () => {
        const g = byId(b.dataset.goalArchive);
        await api(`/goals/${g.id}`, 'PUT', { name: g.name, target: rupees(g.target), starting: rupees(g.starting), target_date: g.target_date, archived: !g.archived });
        await render();
      })));
    };
  },

  async settings() {
    await loadCats();
    const u = state.user;
    return page => {
      const box = (heading, sub, body) => `<section class="card p-4 md:p-gutter-lg flex flex-col gap-gutter-md"><div><h2 class="font-headline text-headline-md ink">${heading}</h2><p class="text-body-sm muted">${sub}</p></div>${body}</section>`;
      const save = label => `${formError}<div class="flex justify-end"><button type="submit" class="btn-secondary">${label}</button></div>`;
      const custom = Object.entries(state.cats).flatMap(([type, v]) => v.custom.map(c => ({ ...c, type })));
      page.innerHTML = `<div class="max-w-[912px] w-full mx-auto flex flex-col gap-gutter-md">${title('Account &amp; Settings', 'Profile, balances, categories and security')}
        ${box('User Profile', 'Your name appears on PDF reports', `<form id="f-profile" class="flex flex-col gap-gutter-sm"><div class="grid grid-cols-1 sm:grid-cols-2 gap-gutter-sm">${field('Full name', `<input name="name" maxlength="80" required class="field" value="${h(u.name)}">`)}${field('Email address', `<input class="field !font-mono opacity-60" value="${h(u.email)}" disabled>`)}</div>${save('Save Profile')}</form>`)}
        ${box('Opening Balances &amp; Monthly Target', 'What you had before your earliest recorded entry', `<form id="f-balances" class="flex flex-col gap-gutter-sm"><div class="grid grid-cols-1 sm:grid-cols-3 gap-gutter-sm">
          ${field('Opening available balance', `<input name="opening_balance" inputmode="decimal" class="field !font-mono" value="${rupees(u.opening_balance)}">`)}${field('Opening savings balance', `<input name="opening_savings" inputmode="decimal" class="field !font-mono" value="${rupees(u.opening_savings)}">`)}${field('Monthly savings target', `<input name="default_target" inputmode="decimal" class="field !font-mono" value="${rupees(u.default_target)}">`)}</div>${save('Update Balances')}</form>`)}
        ${box('Categories', 'Add your own. Removing one keeps past entries unchanged.', `<form id="f-cat" class="flex flex-wrap gap-2 items-end">${field('Type', `<select name="type" class="field">${Object.entries(TYPES).map(([k, t]) => `<option value="${k}">${t.label}</option>`).join('')}</select>`)}${field('Name', '<input name="name" maxlength="40" required class="field">', 'flex-1 min-w-[140px]')}<button type="submit" class="btn-secondary">Add</button></form>
          <div class="flex flex-wrap gap-2">${custom.map(c => `<span class="chip !flex items-center gap-1">${h(c.name)} · ${TYPES[c.type].short}<button type="button" data-cat-del="${c.id}" aria-label="Remove ${h(c.name)}" class="neg">${icon('close', 'text-[14px]')}</button></span>`).join('') || '<span class="text-body-sm muted">No custom categories yet.</span>'}</div>`)}
        ${box('Theme Preferences', 'Institutional Light or Obsidian Terminal', `<div class="grid grid-cols-1 sm:grid-cols-2 gap-gutter-md"><button type="button" data-theme="light" class="rounded-md border border-slate-300 bg-slate-50 text-slate-900 p-gutter-md text-left flex justify-between items-center"><span><b class="block text-title-md">Institutional Light</b><span class="text-body-sm text-slate-600">Crisp daylight slate</span></span>${icon('light_mode', 'text-[22px]')}</button><button type="button" data-theme="dark" class="rounded-md border border-slate-700 bg-slate-900 text-slate-100 p-gutter-md text-left flex justify-between items-center"><span><b class="block text-title-md">Obsidian Terminal</b><span class="text-body-sm text-slate-400">Deep void &amp; electric cobalt</span></span>${icon('dark_mode', 'text-[22px]')}</button></div>`)}
        ${box('Your Data', 'Download everything, or bring in a CSV from the old tracker or FinVault', `<div class="flex flex-wrap gap-2"><button type="button" id="all-csv" class="btn-secondary">${icon('table_view', 'text-[16px]')}Full history CSV</button><button type="button" id="all-pdf" class="btn-secondary">${icon('picture_as_pdf', 'text-[16px]')}Full history PDF</button></div>${field('Import CSV', '<input id="import-file" type="file" accept=".csv,text/csv" class="text-body-sm muted">')}`)}
        ${box('Change Password', 'At least 8 characters with letters and numbers', `<form id="f-pass" class="flex flex-col gap-gutter-sm"><div class="grid grid-cols-1 sm:grid-cols-2 gap-gutter-sm">${field('Current password', '<input name="current" type="password" required autocomplete="current-password" class="field">')}${field('New password', '<input name="new" type="password" required autocomplete="new-password" minlength="8" class="field">')}</div>${save('Update Password')}</form>`)}
        <section class="card !border-light-error/40 dark:!border-dark-error/40 p-4 md:p-gutter-lg flex flex-wrap items-center justify-between gap-gutter-md"><div><h2 class="font-headline text-headline-md neg">Sign Out</h2><p class="text-body-sm muted">End your FinVault session on this device</p></div><button type="button" id="logout" class="btn-danger">Log Out</button></section></div>`;
      const values = form => Object.fromEntries(new FormData(form));
      const reload = async msg => { state.user = await api('/me'); toast(msg); await render(); };
      onSubmit($('#f-profile'), async () => { await api('/me', 'PUT', values($('#f-profile'))); await reload('Profile saved'); });
      onSubmit($('#f-balances'), async () => { const v = values($('#f-balances')); for (const k in v) v[k] = v[k].trim() || '0'; await api('/me', 'PUT', v); await reload('Balances updated'); });
      onSubmit($('#f-cat'), async () => { await api('/categories', 'POST', values($('#f-cat'))); toast('Category added'); await render(); });
      onSubmit($('#f-pass'), async () => { await api('/password', 'PUT', values($('#f-pass'))); $('#f-pass').reset(); toast('Password changed. Other devices were signed out.'); });
      $$('[data-cat-del]', page).forEach(b => b.addEventListener('click', guard(async () => { await api('/categories/' + b.dataset.catDel, 'DELETE'); await render(); })));
      $$('[data-theme]', page).forEach(b => b.addEventListener('click', () => toggleTheme(b.dataset.theme)));
      $('#all-csv').addEventListener('click', e => download('csv', '', '', e.currentTarget));
      $('#all-pdf').addEventListener('click', e => download('pdf', '', '', e.currentTarget));
      $('#import-file').addEventListener('change', guard(async e => {
        const file = e.target.files[0];
        if (!file) return;
        e.target.value = '';
        if (file.size > 1500000) throw new Error('That file is too large. Split it into smaller files.');
        const r = await api('/import', 'POST', { csv: await file.text() });
        toast(`Imported ${r.added} entries${r.skipped ? `, skipped ${r.skipped} already imported` : ''}`);
        await render();
      }));
      $('#logout').addEventListener('click', guard(async () => { await api('/auth/logout', 'POST'); state.user = state.life = null; state.month = thisMonth(); state.tx.month = null; Object.assign(state.tx, { view: 'daily', type: '', category: '', q: '' }); location.hash = '#/login'; }));
    };
  },
};

// ---------- public pages ----------
function welcome() {
  const feature = (ic, t, d) => `<div class="p-gutter-lg bg-light-surface dark:bg-dark-surface"><div class="w-9 h-9 rounded border line flex items-center justify-center pri mb-3">${icon(ic, 'text-[20px]')}</div><h3 class="font-headline text-headline-md ink mb-2">${t}</h3><p class="text-body-md muted">${d}</p></div>`;
  return `<header class="border-b line"><div class="max-w-[1440px] mx-auto px-4 md:px-gutter-lg h-14 flex items-center justify-between">${logo('PERSONAL')}<div class="flex items-center gap-2">${themeButton()}<a href="#/login" class="btn-secondary">Sign In</a></div></div></header>
  <main class="max-w-[1440px] mx-auto px-4 md:px-gutter-lg py-12 flex flex-col gap-gutter-xl">
    <section class="grid lg:grid-cols-5 gap-gutter-xl items-center"><div class="lg:col-span-3 flex flex-col gap-gutter-md"><span class="chip w-fit pos">● PERSONAL TREASURY TERMINAL</span>
      <h1 class="font-headline text-display-lg-mobile md:text-display-lg ink">Know exactly what you receive, spend, save and keep.</h1>
      <p class="text-body-lg muted max-w-xl">Record an entry in seconds. See your month at a glance, look back at any period, and download it as PDF or CSV.</p>
      <div class="flex flex-wrap gap-2"><a href="#/login?new" class="btn-primary !px-5 !py-2.5">Create Free Account ${icon('arrow_forward', 'text-[16px]')}</a><a href="#/login" class="btn-secondary !px-5 !py-2.5">Sign In</a></div></div>
      <div class="lg:col-span-2 card p-gutter-lg flex flex-col gap-gutter-sm"><div class="flex justify-between kicker border-b line pb-2"><span>Example month</span><span class="chip">SAMPLE</span></div>
        <div class="grid grid-cols-2 gap-gutter-sm"><div><span class="kicker">Income</span><div class="num text-[18px] ink">₹80,000</div></div><div><span class="kicker">Expenses</span><div class="num text-[18px] ink">₹48,000</div></div><div><span class="kicker">Net savings</span><div class="num text-[18px] pos">₹32,000</div></div><div><span class="kicker">Savings rate</span><div class="num text-[18px] ink">40%</div></div></div>${bar(40, 100)}</div></section>
    <section class="grid md:grid-cols-3 gap-px bg-light-outline-variant dark:bg-dark-outline-variant border line rounded-md overflow-hidden">
      ${feature('receipt_long', 'Precision Ledger', 'Search, filter and export every income, expense and savings entry.')}${feature('account_balance_wallet', 'Budget Guardrails', 'Set monthly category limits and see when you are close to them.')}${feature('savings', 'Goal Milestones', 'Track monthly savings targets and progress toward individual goals.')}</section></main>`;
}

function authPage(register) {
  return `<div class="min-h-screen flex flex-col"><header class="p-4 md:p-gutter-lg flex justify-between"><a href="#/welcome">${logo('')}</a>${themeButton()}</header>
  <main class="flex-1 flex items-center justify-center p-4"><section class="card w-full max-w-[440px] p-gutter-lg sm:p-gutter-xl flex flex-col gap-gutter-md">
    <div><h1 class="font-headline text-headline-lg ink">${register ? 'Create your account' : 'Welcome back'}</h1><p class="text-body-sm muted">${register ? 'Your records are private to this account' : 'Access your personal finances'}</p></div>
    <div class="segment !grid grid-cols-2"><a href="#/login" class="seg !normal-case text-center !py-1.5 ${register ? '' : 'seg-on'}">Sign In</a><a href="#/login?new" class="seg !normal-case text-center !py-1.5 ${register ? 'seg-on' : ''}">Create Account</a></div>
    <form id="auth" class="flex flex-col gap-gutter-sm">
      ${register ? field('Full name', '<input name="name" required maxlength="80" autocomplete="name" class="field">') : ''}
      ${field('Email address', '<input name="email" type="email" required autocomplete="email" class="field">')}
      ${field('Password', `<span class="relative"><input name="password" type="password" required autocomplete="${register ? 'new-password' : 'current-password'}" class="field !pr-10"><button type="button" id="peek" aria-label="Show password" class="icon-btn absolute right-1 top-1/2 -translate-y-1/2">${icon('visibility')}</button></span>`)}
      ${register ? '<p class="text-body-sm muted">At least 8 characters with letters and numbers. Keep it safe: there is no email reset.</p>' : '<label class="flex items-center gap-2 text-body-sm muted"><input name="remember" type="checkbox" checked class="rounded border-slate-400 bg-transparent"> Keep me signed in for 30 days</label>'}
      ${formError}<button type="submit" class="btn-primary !py-2.5 mt-1">${register ? 'Create Account' : 'Sign In to FinVault'} ${icon('arrow_forward', 'text-[16px]')}</button>
      ${register ? '' : '<p class="text-body-sm muted">Forgot your password? Whoever runs this FinVault server can reset it.</p>'}
    </form></section></main></div>`;
}

// ---------- router ----------
async function render() {
  const seq = ++state.seq;
  const [route, query] = location.hash.replace(/^#\/?/, '').split('?');
  if (!state.user) {
    try { state.user = await api('/me'); }
    catch (e) {
      if (e.status !== 401) { $('#app').innerHTML = `<div class="p-8 flex flex-col items-start gap-3"><p class="neg">${h(e.message)}</p><button type="button" data-act="retry" class="btn-secondary">Retry</button></div>`; return; }
    }
  }
  if (seq !== state.seq) return;
  state.charts.forEach(c => c.destroy());
  state.charts = [];
  if (!state.user) {
    closeModal();
    if (route === 'login') {
      const register = query === 'new';
      $('#app').innerHTML = authPage(register);
      const form = $('#auth'), f = form.elements;
      $('#peek').addEventListener('click', () => { f.password.type = f.password.type === 'password' ? 'text' : 'password'; });
      onSubmit(form, async () => {
        const body = { email: f.email.value, password: f.password.value };
        if (register) body.name = f.name.value; else body.remember = f.remember.checked;
        await api(`/auth/${register ? 'register' : 'login'}`, 'POST', body);
        state.month = thisMonth();
        location.hash = '#/dashboard';
        if (location.hash === '#/dashboard') await render();
      });
      (register ? f.name : f.email).focus();
    } else $('#app').innerHTML = welcome();
    return;
  }
  const name = PAGES[route] ? route : 'dashboard';
  try {
    state.life = await api('/lifetime');
    if (seq !== state.seq) return;
    const sameRoute = $('#app').dataset.route === name;
    const scroll = window.scrollY;
    // Keep the old page visible while refreshing it, so the screen does not flash.
    if (!sameRoute || !$('#page')) { $('#app').innerHTML = shell(name); $('#app').dataset.route = name; }
    const paint = await PAGES[name]();
    if (seq !== state.seq) return;
    $('#app').innerHTML = shell(name);
    $('#month-select').addEventListener('change', e => { state.month = e.target.value; render(); });
    paint($('#page'));
    window.scrollTo(0, sameRoute ? scroll : 0);
  } catch (e) {
    if (e.status !== 401 && $('#page')) $('#page').innerHTML = `<div class="card p-gutter-lg neg">${h(e.message)} <button type="button" data-act="retry" class="btn-secondary btn-sm ml-2">Retry</button></div>`;
  }
}
document.addEventListener('click', e => {
  const b = e.target.closest('[data-act]');
  if (!b) return;
  const act = b.dataset.act;
  if (act === 'theme') { toggleTheme(); if (state.user) render(); }
  if (act === 'close') closeModal();
  if (act === 'retry') render();
  if (act === 'add') guard(transactionModal)();
  if (act === 'prev-month') { state.month = shiftMonth(state.month, -1); render(); }
  if (act === 'next-month') { state.month = shiftMonth(state.month, 1); render(); }
  if (act === 'month-pdf') download('pdf', state.month + '-01', monthEnd(state.month), b);
  if (act === 'month-csv') download('csv', state.month + '-01', monthEnd(state.month), b);
  if (act === 'more') openModal('More', `<div class="grid grid-cols-2 gap-2">${[['overview', 'Overview'], ['analytics', 'Analytics'], ['budgets', 'Budgets'], ['settings', 'Settings']].map(([id, l]) => `<a href="#/${id}" data-act="close" class="btn-secondary !py-3">${l}</a>`).join('')}</div>`);
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') closeModal();
  if (e.key.toLowerCase() === 'n' && state.user && !e.ctrlKey && !e.metaKey && !e.altKey && !$('#modal-root').firstChild && !/INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) { e.preventDefault(); guard(transactionModal)(); }
});
window.addEventListener('hashchange', () => { closeModal(); render(); });
render();
