// Plan years: starting a client's next year from the year before. Pure functions (no page, no database),
// so the rules are tested from the command line (tests/years.test.js).
//
// A new year starts as a copy of the previous year's answers, then:
//   - Income: last year's current-year figures (cy_ fields) become this year's prior-year figures, and the
//     current-year fields start empty. If last year had no current-year income, the prior-year fields start
//     empty too (last year's prior-year income belongs to the year before, so it is never shifted in).
//   - Ages go up by one (the client's, the spouse's, and children's ages when they are just numbers).
//   - Answers that describe a single year (income notes, the legacy projected income) start empty.
//   - Tax plan: the advisor's assumptions carry over (income buffer, fee, strategy assumptions, state rate,
//     QBI settings, Augusta / Family Payroll settings, line items), and the new year is planned
//     on its own current-year income. Strategies are picked by the advisor each year; the only one carried
//     selected is the Owner's Benefit Plan while years of contributions remain (see carriedPlan).
// Or a year can start blank (blankYear): only who the client is, and the record of earlier years' strategies.

const num = (v) => { const n = parseFloat(String(v ?? '').replace(/[^0-9.-]/g, '')); return Number.isFinite(n) ? n : 0; };
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const blank = (v) => v === undefined || v === null || String(v).trim() === '';

/** Income answers that exist for both years (the current-year copy has the cy_ prefix). */
export const YEAR_INCOME_KEYS = ['w2_income', 'business_income', 'st_cap_gains', 'lt_cap_gains', 'interest_income', 'qualified_dividends',
  'nonqualified_dividends', 'other_income', 'federal_tax_liability', 'state_tax_liability', 'total_income_display', 'effective_tax_rate_display'];
const INCOME_AMOUNTS = YEAR_INCOME_KEYS.slice(0, 8);
/** Answers about one year only: they start empty in the next year. */
export const YEAR_ONLY_KEYS = ['projected_income', 'income_notes', 'investment_income', 'tax_liability'];
/** Tax plan settings (form_data.__tax) that carry into the next year. */
export const TAX_CARRY_KEYS = ['incomeBuffer', 'bufferAuto', 'planningFee', 'params', 'stateRate', 'qbiType', 'qbiWages',
  'augustaDays', 'augustaRate', 'payrollKids', 'payrollWage', 'unwindIncome', 'deductions', 'items', 'leapTranches', 'history'];
// Carryforwards are not copied: last year's opening amounts may have been used up. The tax page offers the
// amounts left at the end of last year's plan ("Use carryforwards").

/** "8, 14 and 22" → "9, 15 and 23"; null when the text isn't just ages (it is then left for the advisor). */
export function bumpAgeList(text) {
  const s = String(text ?? '');
  if (!/\d/.test(s) || !/^[\d\s,;&/+.()-]*$/.test(s.replace(/\band\b/gi, ' '))) return null;
  return s.replace(/\d+(?:\.\d+)?/g, (n) => (+n < 120 && Number.isInteger(+n) ? String(+n + 1) : n));
}
const bumpAge = (v) => (/^\s*\d{1,3}\s*$/.test(String(v ?? '')) ? String(+v + 1) : null);

/**
 * The next year's answers from the previous year's.
 * @returns {{ answers, notes: { incomeCarried, ages: string[], kept: string[] } }}
 *   incomeCarried: the prior-year income was filled from last year's current-year figures;
 *   ages: fields whose ages went up by one; kept: fields that look like ages but were left as they were.
 */
export function rollForward(prev, { fromYear, toYear, plan = null }) {
  const src = clone(prev || {});
  const out = {};
  for (const [k, v] of Object.entries(src)) {
    if (k.startsWith('__') || k.startsWith('cy_') || YEAR_ONLY_KEYS.includes(k) || YEAR_INCOME_KEYS.includes(k)) continue;
    out[k] = v;
  }
  const incomeCarried = INCOME_AMOUNTS.some((k) => num(src[`cy_${k}`]) !== 0);
  if (incomeCarried) for (const k of YEAR_INCOME_KEYS) if (!blank(src[`cy_${k}`])) out[k] = src[`cy_${k}`];

  const ages = [], kept = [];
  for (const k of ['age', 'spouse_age']) {
    if (blank(out[k])) continue;
    const b = bumpAge(out[k]);
    if (b !== null) { out[k] = b; ages.push(k); } else kept.push(k);
  }
  if (!blank(out.children_ages)) {
    const b = bumpAgeList(out.children_ages);
    if (b !== null) { out.children_ages = b; ages.push('children_ages'); } else kept.push('children_ages');
  }

  const t = src.__tax || {};
  const tax = { selectMode: true, taxYear: 'current' };
  for (const k of TAX_CARRY_KEYS) if (t[k] !== undefined) tax[k] = clone(t[k]);
  // Line items are marked with the year they came from, so the review can list them for keep / remove.
  if (Array.isArray(tax.deductions)) tax.deductions = tax.deductions.map((d) => ({ ...d, carried: d.carried || fromYear }));
  if (tax.incomeBuffer === undefined) { tax.incomeBuffer = 0.1; tax.bufferAuto = true; }   // new plans get the optimal buffer (v1.26.0)
  const carried = carriedPlan(plan);
  if (carried) Object.assign(tax, carried);
  out.__tax = tax;
  return { answers: out, notes: { from: fromYear, to: toYear, incomeCarried, ages, kept, carried: carried ? Object.keys(carried.outcomeSel) : [] } };
}

/**
 * What stays selected in the next year, from last year's plan as the page showed it (plan =
 * yearSnapshot(...).plan: { sel, parts, dbYears }). Strategies are the advisor's pick each year, so only a
 * commitment that spans years carries: the Owner's Benefit Plan while years of contributions remain
 * (Years contributing > 1), at last year's amount, with one year fewer left. Marked in outcomeSel so
 * "Not implemented" on the tax page turns it off. Returns the __tax keys to set, or null.
 */
export function carriedPlan(plan) {
  const s = plan && plan.sel;
  if (!s) return null;
  const on = {};
  const out = {};
  const years = Math.max(1, Math.round(num(plan.dbYears)) || 1);
  const db = (plan.parts || []).find((p) => p.key === 'db');
  if (s.db && years > 1 && db && num(db.amount) > 0) {
    on.db = true;
    out.dbContribution = Math.round(num(db.amount));
    out.dbFromOutcome = out.dbContribution;
    if (years - 1 > 1) out.dbYears = years - 1;
  }
  if (!Object.keys(on).length) return null;
  out.plan = { ded: false, db: false, augusta: false, payroll: false, roth: false, adv: [], ...on };
  out.outcomeSel = { ...on };
  out.carried = { ...on };
  return out;
}

/**
 * Priorities and the action plan carried into a new year's row: the same items (their status and notes
 * kept), with fresh ids so the two years' rows never share an id.
 */
export function carryPriorities(row, { items = true, plan = true, uid, fromYear = null } = {}) {
  const fd = (row && row.form_data) || {};
  const fresh = (list, prefix = '') => (Array.isArray(list) ? list : []).filter((x) => x && typeof x === 'object').map((x) => ({ ...clone(x), id: prefix + uid() }));
  // Only the priorities the advisor marked (critical / optional / bypass) carry, tagged with the year they
  // came from (from) and the year they were first on the list (since).
  const marked = (Array.isArray(row && row.items) ? row.items : []).filter((x) => x && x.status);
  const out = { items: items ? fresh(marked, 'p').map((x) => ({ ...x, from: fromYear, since: x.since || x.from || fromYear })) : [], ai_items: [] };
  const pd = fd.__plan_data;
  if (plan && pd && typeof pd === 'object') {
    out.plan = {};
    for (const k of ['goals', 'friction', 'actions', 'accomplished']) out.plan[k] = fresh(pd[k]);
  }
  return out;
}

/** Answers kept when a year starts blank: who the client is (ages move up a year). */
export const IDENTITY_KEYS = ['fname', 'lname', 'email', 'phone', 'advisor_name', 'advisor_email', 'age', 'state', 'filing_status', 'marital',
  'spouse_name', 'spouse_age', 'spouse_email', 'spouse_phone', 'children', 'children_count', 'children_ages'];
/** A year started blank: identity answers and the record of earlier years' strategies (LEAP tranches, history). */
export function blankYear(prev, { fromYear, toYear }) {
  const full = rollForward(prev, { fromYear, toYear });
  const out = {};
  for (const k of IDENTITY_KEYS) if (full.answers[k] !== undefined) out[k] = full.answers[k];
  const t = (prev && prev.__tax) || {}, tax = {};
  for (const k of ['leapTranches', 'history']) if (t[k] !== undefined) tax[k] = clone(t[k]);
  tax.selectMode = true;   // nothing selected until the advisor picks (never the legacy recommended plan)
  tax.taxYear = 'current';
  tax.incomeBuffer = 0.1;
  tax.bufferAuto = true;
  out.__tax = tax;
  return { answers: out, notes: { from: fromYear, to: toYear, blank: true, ages: full.notes.ages.filter((k) => IDENTITY_KEYS.includes(k)), kept: full.notes.kept.filter((k) => IDENTITY_KEYS.includes(k)) } };
}

/** The years a client can start next: the year after its latest, up to next calendar year. */
export function nextPlanYear(years, calendarYear) {
  const latest = Math.max(...years);
  return latest + 1 <= calendarYear + 1 ? latest + 1 : null;
}

// ------------------------------------------------------------------ what was implemented last year
// The advisor confirms each strategy in last year's plan: 'done' (as planned), 'changed' (a different
// amount), or 'not'. Nothing is assumed from the plan alone. Then, in the new year:
//   - Answers never select a strategy (the advisor does). "Not implemented" turns off only a selection
//     that was carried (the Owner's Benefit Plan), never one the advisor made.
//   - Owner's Benefit Plan: carried while years of contributions remain; "Different amount" sets this
//     year's contribution to the actual amount. It is never selected just because it was implemented
//     (only re-selected after "Not implemented" is changed back, when it was carried).
//   - Roth conversion: recorded; the advisor picks it again if the ladder continues.
//   - LEAP: each year is a new, optional tranche. An implemented tranche is recorded (its contribution,
//     Asset Management LLC account and K-1 losses) and carries forward; it is not selected again.
//   - Film and Charitable are one-time each year: recorded, not selected again.
//   - Every implemented strategy is added to a running history (year, strategy, amount).
export const ONGOING = ['db', 'augusta', 'payroll', 'roth'];
export const OUTCOME_LABEL = { done: 'Implemented', changed: 'Different amount', not: 'Not implemented' };

/** The amount actually implemented for a planned part, or null when it wasn't implemented / not answered yet. */
export function actualAmount(part, outcome) {
  if (!outcome || outcome.status === 'not') return null;
  if (outcome.status === 'changed') return outcome.amount === undefined || outcome.amount === null || outcome.amount === '' ? null : Math.max(0, num(outcome.amount));
  if (outcome.status === 'done') return part && part.amount !== null && part.amount !== undefined ? +part.amount : 0;
  return null;
}

/**
 * The new year's tax settings after recording what was implemented in fromYear.
 * parts: last year's plan parts ([{ key, amount, account, k1 }]); outcomes: { [key]: { status, amount } }.
 * onlyKey: the row just answered — only its selection / amount is changed, so the advisor's own choices
 * for other strategies stay. A selection is only turned off again if an answer turned it on
 * (tax.outcomeSel), and the Owner's Benefit Plan amount only if it is still the amount an answer set.
 * LEAP tranches and the history are rebuilt from all the answers (nothing is duplicated).
 */
export function applyOutcomes(taxIn, parts, outcomes, fromYear, onlyKey = null) {
  const tax = clone(taxIn || {});
  const by = Object.fromEntries((parts || []).map((p) => [p.key, p]));
  const sel = { ...(tax.outcomeSel || {}) };
  const carried = tax.carried || {};   // selected when the year started (carriedPlan)
  const dbOurs = !!(carried.db || sel.db);   // the OBP amount is only ever set or cleared when an answer or the carry put it there
  let plan = null;
  for (const k of ONGOING) {
    if (!by[k] || (onlyKey && k !== onlyKey)) continue;
    const o = outcomes && outcomes[k];
    if (!o || !o.status) continue;
    const on = o.status === 'done' || (o.status === 'changed' && actualAmount(by[k], o) !== null);
    const edit = () => { if (!plan) { plan = { ded: false, db: false, augusta: false, payroll: false, roth: false, adv: [], ...(tax.plan || {}) }; plan.adv = Array.isArray(plan.adv) ? [...plan.adv] : []; } return plan; };
    const cur = (plan || tax.plan || {})[k];
    if (on) { if (!cur && k === 'db' && carried.db) { sel[k] = true; edit()[k] = true; } }
    else if (o.status === 'not' && sel[k]) { edit()[k] = false; delete sel[k]; }
    if (k === 'db') {
      const amt = actualAmount(by.db, o);
      if (amt !== null && dbOurs && (plan || tax.plan || {}).db) { tax.dbContribution = amt; tax.dbFromOutcome = amt; }
      else if (o.status === 'not' && dbOurs && tax.dbFromOutcome !== undefined && tax.dbContribution === tax.dbFromOutcome) { delete tax.dbContribution; delete tax.dbFromOutcome; }
      if (o.status === 'not' && carried.db && !(plan || tax.plan || {}).db) delete tax.dbYears;   // the carried commitment ended
    }
  }
  if (plan) tax.plan = plan;
  if (Object.keys(sel).length) tax.outcomeSel = sel; else delete tax.outcomeSel;

  // LEAP tranches: replace this year's entry.
  const tranches = (Array.isArray(tax.leapTranches) ? tax.leapTranches : []).filter((t) => t.year !== fromYear);
  const leapAmt = actualAmount(by.leap, outcomes && outcomes.leap);
  if (leapAmt !== null && leapAmt > 0) {
    const r = by.leap && by.leap.amount > 0 ? leapAmt / by.leap.amount : 1;
    tranches.push({ year: fromYear, contribution: Math.round(leapAmt), account: Math.round(num(by.leap.account) * r), k1: Math.round(num(by.leap.k1) * r) });
  }
  if (tranches.length) tax.leapTranches = tranches.sort((a, b) => a.year - b.year); else delete tax.leapTranches;

  // History of implemented strategies: replace this year's entries.
  const history = (Array.isArray(tax.history) ? tax.history : []).filter((h) => h.year !== fromYear);
  for (const p of parts || []) {
    if (p.combined) continue;
    const amt = actualAmount(p, outcomes && outcomes[p.key]);
    if (amt === null) continue;
    history.push({ year: fromYear, key: p.key, label: p.label, amount: amt, planned: p.amount === null ? null : +p.amount, status: outcomes[p.key].status });
  }
  if (history.length) tax.history = history; else delete tax.history;
  return tax;
}

/** Last year's computed carryforwards are a fair starting point only when every planned strategy was done as planned. */
export function suggestedCarryforwards(parts, outcomes, computed) {
  const real = (parts || []).filter((p) => !p.combined);
  if (!real.length || !computed) return null;
  if (!real.every((p) => outcomes && outcomes[p.key] && outcomes[p.key].status === 'done')) return null;
  const out = {};
  for (const k of ['charitable', 'capitalLoss', 'nol', 'credit']) out[k] = Math.round(num(computed[k]));
  return out;
}

/** Value today of a LEAP tranche's Asset Management LLC account (grows at rate, less DRO servicing). */
export const trancheValue = (t, year, rate = 0.07, dro = 0.04) => num(t.account) * Math.pow(1 + rate - dro, Math.max(0, year - t.year));
