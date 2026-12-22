// "Tax strategies" step for the intake site (beta).
// Builds a calculator model from the client's intake answers, runs every strategy, and renders
// a comparison and a Detailed Results page. All tax math lives in ../engine.
//
// The site starts from the spreadsheet method (the PFO Tax Strategy Calculator's own math) with these
// tax-law corrections (engine/rules.js): the standard deduction (federal, or itemized if larger, plus
// the 65+ and senior deductions, and the state's standard deduction); capital gains stacked on top of
// ordinary income; NIIT on investment income only, included in every total; the QBI deduction (with
// the W-2 wage limit when business wages are entered) and self-employment / Additional Medicare tax;
// charitable deduction limits with carryforward; RMD start age by birth year; and strategy amounts
// that would come out negative are set to $0 instead of raising taxes.

import { runComparison } from '../engine/compare.js';
import { SCENARIOS, RETURN_KINDS, situationFor } from '../engine/scenarios.js';
import { defaultModel } from '../engine/model.js';
import { ALL_OFF, normalizeRules } from '../engine/rules.js';
import { computeReturn } from '../engine/taxReturn.js';
import { STRATEGIES, defaultParams } from '../strategies/index.js';
import { stateCodeFor, stateTables } from '../tables/states/index.js';
import { federalTables } from '../tables/federal.js';
import { money, pct } from '../engine/ledger.js';
import { augustaRule, familyPayroll, FOUNDATIONAL_PARAMS, entityOf } from './foundational.js';
import { planContext, computePlan, recommendedPlan, scenarioFor, attribution, prune, normalize, ITEM_SCOPES, ITEM_KINDS, INCOME_KINDS, BASE_KINDS, lineItemsOf, baseIncomeItems } from './plan.js';
import { beforeAfter, short, investChart, realisticPath, contributionPath, lineChart } from './charts.js';
import { form1040HTML, form1040Lines, FORM1040_CSS } from './form1040.js';
import { trancheValue } from './years.js';
export * from './years.js';

export const SITE_RULES = {
  ...ALL_OFF, clampNegative: true, standardDeduction: true, stateStandardDeduction: true,
  capitalGainsStacking: true, niit: true, qbi: true, medicareSurtax: true, charitableLimits: true, rmdStartAge: true, excessBusinessLoss: true,
};

// Specified service trades or businesses (§199A(d)(2)): guessed from the intake's industry text.
// Engineering and architecture are excluded by statute; real estate and insurance are not SSTBs.
const SSTB_RE = /medic|physician|doctor|dental|dentist|orthodont|health|clinic|hospital|chiropract|therap|pharma|veterinar|nurs|\blaw\b|legal|attorney|accountan|\bcpa\b|tax prep|bookkeep|consult|financ|wealth|invest|advis|brokerage|actuar|athlet|perform|music|entertain/i;
export const QBI_LABEL = { nonsstb: 'Not a specified service business', sstb: 'Specified service business', none: 'No QBI deduction' };

/** QBI treatment for the client's business: { type, guessed, why }. */
export function qbiTreatment(fd = {}) {
  const saved = fd.__tax || {};
  if (saved.qbiType && QBI_LABEL[saved.qbiType]) return { type: saved.qbiType, guessed: false, why: 'set under Strategy assumptions' };
  const entity = entityOf(fd);
  if (entity.kind === 'ccorp') return { type: 'none', guessed: true, why: 'C corp income does not qualify' };
  if (fd.business_sstb === 'Yes') return { type: 'sstb', guessed: false, why: 'intake: specified service field' };
  if (fd.business_sstb === 'No') return { type: 'nonsstb', guessed: false, why: 'intake: not a specified service field' };
  const ind = String(fd.business_industry || '').trim();
  if (ind && SSTB_RE.test(ind)) return { type: 'sstb', guessed: true, why: `industry "${ind}" looks like a specified service` };
  return { type: 'nonsstb', guessed: true, why: ind ? `industry "${ind}"` : 'no industry in the intake' };
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = (v) => { const n = parseFloat(String(v ?? '').replace(/[^0-9.-]/g, '')); return Number.isFinite(n) ? n : 0; };
const commas = (n) => (n ? Math.round(n).toLocaleString('en-US') : '');
const FILING = { 'Married filing jointly': 'mfj', 'Single': 'single', 'Head of household': 'hoh', 'Married filing separately': 'mfs' };
const FILING_LABEL = { mfj: 'Married filing jointly', single: 'Single', hoh: 'Head of household', mfs: 'Married filing separately' };

// Strategy groups on the tax page. Foundational strategies stand alone: the DB plan (which can also be
// combined with an advanced strategy), the Augusta Rule and Family Payroll (./foundational.js).
// A Roth conversion, alone or with the DB plan, is only offered combined with an advanced strategy
// (on its own it rarely helps). Dual advanced strategies pair two advanced strategies.
export const FOUNDATIONAL = ['db'];
export const FOUNDATION = {
  db: { label: 'Owner\'s Benefit Plan', short: 'Owner\'s benefit plan', blurb: 'Tax-deductible contribution to an owner\'s benefit (defined benefit / cash balance) plan, funded from business income. The money stays the client\'s.' },
  roth: { label: 'Roth Conversion', short: 'Roth conversion', blurb: 'Moves pre-tax retirement money to a Roth: tax is paid now instead of on withdrawals later, and future growth is tax-free.' },
  augusta: { label: 'Augusta Rule', short: 'Augusta Rule', blurb: 'The business rents the client\'s home for business meetings, up to 14 days a year. The business deducts the rent, and the client receives it tax-free (IRC §280A(g)).' },
  payroll: { label: 'Family Payroll', short: 'Family payroll', blurb: 'The business pays the client\'s children reasonable wages for real work, up to the standard deduction, so the children owe no federal income tax and the business deducts the wages.' },
  ded: { label: 'Additional Deductions', short: 'Additional deductions', blurb: 'Deductions the advisor adds for this year, such as cost segregation or equipment purchases.' },
  dbRoth: { label: 'Owner\'s Benefit Plan + Roth Conversion', short: 'Owner\'s benefit plan + Roth conversion', blurb: 'Both in the same year: the plan contribution lowers this year\'s income, so the Roth conversion is taxed at lower rates.' },
};
const hasDb = (b) => b === 'db' || b === 'dbRoth';
const hasRoth = (b) => b === 'roth' || b === 'dbRoth';
// Solar, Solar & Charitable and a separate "LEAP & Charitable" listing were removed in v1.17.0: LEAP and
// Charitable can still be selected together in the plan. The engine still models Solar (workbook parity).
export const ADVANCED = ['film', 'charitable', 'leap'];
export const COMBINED = [];
const SITE_SCENARIOS = SCENARIOS.filter((s) => !/solar/i.test(s.id));
const ADV_OF = { none: [], film: ['film'], charitable: ['charitable'], leap: ['leap'], leapCharitable: ['leap', 'charitable'] };
const amountOf = (model, kind) => (kind === 'db' ? model.db.contribution : kind === 'roth' ? model.roth.conversion : model.db.contribution + model.roth.conversion);
const amountText = (model, kind) => (kind === 'dbRoth' ? `${money(model.db.contribution)} + ${money(model.roth.conversion)}` : money(amountOf(model, kind)));

/** A foundational strategy on its own: { kind, amount, savings, liability, baseline, pct }. */
export function foundationResult(cmp, model, kind) {
  const blk = cmp.blocks[kind];
  const r = blk.scenarios.none;
  return { kind, amount: amountOf(model, kind), savings: r.savings, liability: liabilityOf(r), baseline: blk.baseline, pct: blk.baseline > 0 ? r.savings / blk.baseline : 0 };
}

// ------------------------------------------------------------------ tax year
// The intake asks for prior-year income and (since v1.17.0) the same figures for the current year
// (cy_ fields). Clients created from v1.17.0 on are stamped __tax.taxYear = 'current' and are planned on
// current-year income; earlier clients keep their prior-year estimates, labelled as such.
export const INCOME_FIELDS = ['w2_income', 'business_income', 'st_cap_gains', 'lt_cap_gains', 'interest_income', 'qualified_dividends', 'nonqualified_dividends', 'other_income', 'federal_tax_liability', 'state_tax_liability'];
export const CURRENT_PREFIX = 'cy_';
const PLAN_YEAR = defaultModel().year;
/**
 * The tax year a client is planned in: the year the client was created (fd.__planYear, added by the site
 * and never saved), never before 2026, so clients created in 2026 keep 2026 and the intake's year labels
 * always match the plan. Later years without published tables use indexed estimates (tables/federal.js).
 */
export const planYearOf = (fd = {}) => Math.max(PLAN_YEAR, Math.round(num(fd.__planYear)) || PLAN_YEAR);

/** Which year's income the plan uses: { basis: 'current'|'prior', year, label, short, fallback }. */
export function taxYearOf(fd = {}) {
  const wants = (fd.__tax || {}).taxYear === 'current';
  const hasCurrent = INCOME_FIELDS.slice(0, 8).some((k) => num(fd[CURRENT_PREFIX + k]) !== 0);
  const Y = planYearOf(fd), est = federalTables(Y).estimated ? ' (estimated tax tables)' : '';
  if (wants && hasCurrent) return { basis: 'current', year: Y, label: `${Y} tax year (current year)${est}`, short: `${Y} tax year${est}`, fallback: false };
  const y = Y - 1;
  const e = fd.__priorIncomeEst ? ', estimated last year' : '';   // a copied year: last year's current-year estimate
  return { basis: 'prior', year: y, label: `Prior tax year (${y} income${e})`, short: `Prior year (${y}${e ? ' est.' : ''})`, fallback: wants };
}

/** The intake with the plan year's income in the standard fields. */
function incomeView(fd) {
  if (taxYearOf(fd).basis !== 'current') return fd;
  const out = { ...fd };
  for (const k of INCOME_FIELDS) out[k] = fd[CURRENT_PREFIX + k];
  return out;
}

/**
 * The intake's "Calculate tax" button (v1.22.0): federal and state tax with no planning on one year's
 * income — which: 'prior' (the standard fields, last year's tables) or 'current' (cy_ fields, the plan
 * year's). The tax page's 1040 line items (IRA distributions, Social Security…) count for the year the
 * tax plan uses. Returns { year, federal, state (null when the state's rate isn't known), total }.
 */
export function intakeTaxEstimate(fdIn = {}, which = 'prior') {
  const Y = planYearOf(fdIn);
  const t = fdIn.__tax || {};
  const planBasis = taxYearOf(fdIn).basis;
  const tax = { ...t, taxYear: which === 'current' ? 'current' : 'prior' };
  if (planBasis !== which) { delete tax.deductions; delete tax.items; delete tax.carryforwards; }
  const fd = { ...fdIn, __tax: tax };
  // The state rate of an unlisted state comes from the advisor (Scenario options), never from this answer.
  if (!(t.stateRate !== undefined && t.stateRate !== null && t.stateRate !== '')) { fd.state_tax_liability = ''; fd.cy_state_tax_liability = ''; }
  const conv = intakeToModel(fd);
  const m = conv.model;
  m.year = which === 'current' ? Y : Y - 1;
  if (which === 'current' && conv.taxYear.basis !== 'current') return null; // no current-year income entered
  const r = computeReturn(situationFor(m, 'base'), normalizeRules(m.rules), { ledger: false });
  const stateKnown = conv.stateCode !== 'CUSTOM' || conv.stateRate !== null;
  const state = stateKnown ? Math.round(r.totals.state) : null;
  const federal = Math.round(r.totals.federal);
  return { year: m.year, federal, state, total: federal + (state || 0), estimated: !!federalTables(m.year).estimated };
}

export const incomeBufferOf = (saved = {}) => Math.min(0.9, Math.max(0, num(saved.incomeBuffer)));

// ------------------------------------------------------------------ intake → model
export function intakeToModel(fdIn = {}) {
  const ty = taxYearOf(fdIn);
  const fd = incomeView(fdIn);
  const saved = fd.__tax || {};
  const notes = [];
  if (ty.fallback) notes.push({ text: `Current-year income not entered — using ${ty.year} income.`, section: 'income' });
  const m = defaultModel();
  m.year = planYearOf(fdIn);
  const p = m.profile;

  let fs = FILING[fd.filing_status];
  if (!fs) {
    fs = fd.marital === 'Married' ? 'mfj' : 'single';
    notes.push({ text: `Filing status not entered — assumed ${FILING_LABEL[fs].toLowerCase()}.`, section: 'personal' });
  }
  p.filingStatus = fs;

  const stateName = String(fd.state || '').trim() || 'Louisiana';
  if (!fd.state) notes.push({ text: 'State not entered — assumed Louisiana.', section: 'personal' });
  const code = stateCodeFor(stateName);
  p.state = code;
  // Income entered as plan-wide line items (e.g. stock options) is part of the client's income.
  const incomeItems = baseIncomeItems(saved);
  const income = num(fd.w2_income) + num(fd.business_income) + num(fd.st_cap_gains) + num(fd.lt_cap_gains)
    + num(fd.interest_income) + num(fd.qualified_dividends) + num(fd.nonqualified_dividends) + num(fd.other_income)
    + incomeItems.filter((d) => INCOME_KINDS.includes(d.kind) || ['income', 'ssa'].includes((RETURN_KINDS[d.kind] || {}).type)).reduce((t, d) => t + d.amount, 0);
  let stateRate = null, stateRateSource = null;
  if (code === 'CUSTOM') {
    if (saved.stateRate !== undefined && saved.stateRate !== null && saved.stateRate !== '') {
      stateRate = +saved.stateRate; stateRateSource = 'entered';
    } else if (num(fd.state_tax_liability) > 0 && income > 0) {
      stateRate = num(fd.state_tax_liability) / income; stateRateSource = 'intake';
    }
    p.stateCustom = { rate: stateRate || 0, name: stateName };
  } else if (code === 'NONE') {
    p.stateCustom = { name: stateName };
  }

  p.age = num(fd.age) || null;
  p.spouseAge = fs === 'mfj' && num(fd.spouse_age) ? num(fd.spouse_age) : null;
  Object.assign(p, {
    w2: num(fd.w2_income), businessIncome: num(fd.business_income), stcg: num(fd.st_cap_gains), ltcg: num(fd.lt_cap_gains),
    interest: num(fd.interest_income), qualifiedDividends: num(fd.qualified_dividends), nonqualifiedDividends: num(fd.nonqualified_dividends),
    otherIncome: num(fd.other_income), planningFee: num(saved.planningFee),
  });
  // Business type: sole proprietors pay self-employment tax; QBI treatment from the intake or the advisor.
  p.businessType = entityOf(fd).kind === 'sole' ? 'scheduleC' : 'passthrough';
  const qbi = qbiTreatment(fd);
  p.qbiType = qbi.type;
  // Business W-2 wages (for the QBI wage limit): Strategy assumptions, else the intake; blank = limit not applied.
  const wagesSaved = saved.qbiWages !== undefined && saved.qbiWages !== null && saved.qbiWages !== '';
  p.qbiWages = wagesSaved ? num(saved.qbiWages) : num(fd.biz_w2_wages) > 0 ? num(fd.biz_w2_wages) : null;
  if (incomeItems.length) p.extraItems = incomeItems;
  // Carryforwards from last year's return (Scenario options > Strategy assumptions).
  const cfw = saved.carryforwards;
  if (cfw && ['charitable', 'capitalLoss', 'nol', 'credit'].some((k) => num(cfw[k]) > 0)) {
    p.carryforwards = { from: cfw.from || null, charitable: num(cfw.charitable), capitalLoss: num(cfw.capitalLoss), nol: num(cfw.nol), credit: num(cfw.credit) };
  }
  // Income buffer (v1.17.2): the share of income each strategy leaves un-offset. New clients (v1.26.0) get
  // the optimal one (bufferAuto, see optimalBuffer); earlier clients keep the 10% or 0% they had unless it's
  // changed under Scenario options.
  m.incomeBuffer = incomeBufferOf(saved);
  m.db.contribution = num(saved.dbContribution);
  m.roth.conversion = num(saved.rothConversion);
  m.roth.retirementAge = num(fd.retirement_target_age) || 65;
  // No age entered: left blank so the 65+ deductions aren't applied (the Roth projection assumes 65).
  if (!p.age) notes.push({ text: 'Age not entered — 65+ deductions not applied; the Roth projection assumes age 65.', section: 'personal' });
  const params = defaultParams();
  // The charitable gift is limited to 50% of AGI (v1.15.3; 30% before).
  params.charitable.giftType = 'property50';
  for (const [sid, vals] of Object.entries(saved.params || {})) if (params[sid]) Object.assign(params[sid], vals);
  m.params = params;
  m.rules = { ...SITE_RULES };
  // Picking an earlier client's strategies (legacyRecommended): the rules they were picked under.
  if (fdIn.__pickRules) m.rules.excessBusinessLoss = false;
  // Other income in the year LEAP unwinds (Strategy assumptions; blank = none).
  if (num(saved.unwindIncome) > 0) m.unwindIncome = num(saved.unwindIncome);
  // Film is sized to fill the 12% bracket in every block (the workbook's DB / Roth blocks default to a
  // 100% income offset, which over-sizes it once QBI and the standard deduction are counted).
  const fill12 = { film: { film: { offset: { fillToBracket: 0.12 } } } };
  m.sizing = { ...m.sizing, db: { ...fill12, ...(m.sizing.db || {}) }, roth: { ...fill12, ...(m.sizing.roth || {}) }, dbRoth: { ...fill12, ...(m.sizing.dbRoth || {}) } };
  // Tax tables not yet published for the year: last year's indexed for inflation (labelled on the page).
  let estimatedTables = false;
  try { estimatedTables = federalTables(m.year).estimated ? 'federal' : stateTables(code, m.year, p.stateCustom).estimated ? 'state' : false; } catch (e) { /* reported by the engine */ }
  return { model: m, notes, stateName, stateCode: code, stateRate, stateRateSource, income, qbi, taxYear: ty, estimatedTables };
}

// ------------------------------------------------------------------ results
const cache = new Map(); // last few comparisons (existing clients' plans also run a 30%-charitable pass)
export function analyze(fd) {
  const built = intakeToModel(fd);
  const key = JSON.stringify(built.model);
  let value = cache.get(key);
  if (!value) {
    value = runComparison(built.model);
    cache.set(key, value);
    if (cache.size > 4) cache.delete(cache.keys().next().value);
  }
  return { ...built, comparison: value };
}

function blocksFor(model) {
  const db = model.db.contribution > 0, roth = model.roth.conversion > 0;
  return ['base', ...(db ? ['db'] : []), ...(roth ? ['roth'] : []), ...(db && roth ? ['dbRoth'] : [])];
}

// "Total tax outlay" = tax + strategy contribution + planning fee (what the client pays out).
const liabilityOf = (r) => r.rows.totalOutlay;

function strategyRows(cmp, block) {
  const blk = cmp.blocks[block];
  const none = blk.scenarios.none;
  return SITE_SCENARIOS.filter((s) => s.id !== 'none').map((s) => {
    const r = blk.scenarios[s.id];
    // A strategy applies if it costs something or changes the tax (the planning fee alone doesn't count).
    const applies = Math.abs(r.rows.contribution) > 0.5 || Math.abs(r.rows.totalTax - none.rows.totalTax) > 0.5;
    return { id: s.id, label: s.label, r, applies, savings: r.savings, liability: liabilityOf(r), pct: blk.baseline > 0 ? r.savings / blk.baseline : 0 };
  }).sort((a, b) => (b.applies - a.applies) || (b.savings - a.savings));
}

// ------------------------------------------------------------------ suggestions (DB plan, Roth conversion)
/** Pre-tax retirement balance from the intake (financial statement rows, or the simplified-view field). */
export function taxDeferredBalance(fd = {}) {
  const sheet = Array.isArray(fd.nw_sheet) ? fd.nw_sheet : [];
  if (sheet.length && fd.nw_view !== 'simple') {
    const v = sheet.filter((r) => !/roth/i.test(r.label || '') && /pre-tax|401|403|457|\bira\b|deferred|\bsep\b/i.test(r.label || ''))
      .reduce((s, r) => s + num(r.value), 0);
    if (v > 0) return v;
  }
  return num(fd.nw_tax_deferred);
}

const ADV_SCENARIOS = SITE_SCENARIOS.filter((s) => s.id !== 'none');
const bestSavings = (blk) => Math.max(0, ...ADV_SCENARIOS.map((s) => blk.scenarios[s.id].savings));
const bestLabel = (blk) => ADV_SCENARIOS.reduce((b, s) => (blk.scenarios[s.id].savings > blk.scenarios[b.id].savings ? s : b), ADV_SCENARIOS[0]).label;
const round = (x, step) => Math.round(x / step) * step;
const floorTo = (x, step) => Math.floor(x / step) * step;

// Sizing knobs for the suggestions. Amounts scale with the client; these only bound them.
export const SIZING = {
  // Largest first-year DB (cash balance) contribution for one participant, by age, with the funding
  // front-loaded (about 1.5× a level annual contribution under the 2026 §415(b) benefit limit).
  // Actual figures come from the plan actuary.
  dbMaxByAge: [[40, 150000], [45, 200000], [50, 260000], [55, 340000], [60, 430000], [65, 500000], [Infinity, 525000]],
  dbAgeUnknown: 55,          // size as if 50–54 when the intake has no age
  dbShareOfBusiness: 0.9,    // the plan is funded from business income
  dbMin: 25000,
  rothMin: 25000,
  rothYearCap: { floor: 1000000, incomeMultiple: 2 }, // one year's conversion: up to max($1M, 2× income)
  // Keep adding while each extra dollar still saves at least this much:
  dbMarginalFloor: 0.12,     // DB: 12¢ of tax per extra dollar contributed
  rothMarginalFloor: 0.05,   // Roth paired with a strategy: 5¢ per extra dollar converted
};

export function dbMaxForAge(age) {
  const a = num(age) || SIZING.dbAgeUnknown - 1;
  return SIZING.dbMaxByAge.find(([below]) => a < below)[1];
}

/**
 * Walks amounts upward and keeps the largest one that is still efficient: each added dollar must save
 * at least `floor` (the first pick is judged on its average rate). Returns { c, s } or null.
 */
function largestEfficient(amounts, savingsAt, floor) {
  let pick = null;
  for (const c of amounts) {
    const s = savingsAt(c);
    const rate = pick ? (s - pick.s) / (c - pick.c) : s / c;
    if (rate >= floor) pick = { c, s };
    else if (pick) break;
  }
  return pick;
}

let suggestCache = { key: null, value: null };

/**
 * When a DB plan contribution or Roth conversion looks worthwhile under the calculator's own model,
 * returns short suggestions: [{ kind: 'db'|'roth', amount, savings, text }]. Amounts scale with the
 * client and are as large as they stay efficient (see SIZING):
 *   DB plan: needs business income. Tries amounts up to the smaller of the front-loaded age-based limit
 *     and 90% of business income; keeps the largest amount where each extra dollar still saves 12¢. Shown
 *     when it lowers this year's tax by > $2,500.
 *   Roth conversion: needs a pre-tax retirement balance. Tries amounts up to the balance (one year
 *     capped at max($1M, 2× income)). Standalone, the best amount is the one that saves the most
 *     versus paying the projected rate on later withdrawals. Paired with a strategy, it is the
 *     largest amount where each extra dollar converted still adds 5¢. Suggests the paired amount when it
 *     saves more, and notes the standalone figure.
 */
/**
 * The suggested DB contribution { amount, savings, text } (as if none were entered), or null.
 * Sized as described above suggestions().
 */
export function dbSuggestion(fd = {}) {
  const saved = { ...(fd.__tax || {}), dbContribution: 0 };
  const base = analyze({ ...fd, __tax: saved });
  const p = base.model.profile;
  if (base.income <= 0 || p.businessIncome < 50000) return null;
  const baseTax = base.comparison.blocks.base.scenarios.none.rows.totalTax;
  // At most 90% of business income, less if the income buffer is larger.
  // (An automatic buffer is picked after the plan contribution, so it doesn't limit it.)
  const auto = saved.bufferAuto || saved.bufferBest;
  const share = Math.min(SIZING.dbShareOfBusiness, auto ? 1 : 1 - base.model.incomeBuffer);
  const cap = floorTo(Math.min(dbMaxForAge(fd.age), p.businessIncome * share), 5000);
  const amounts = [];
  const dbStep = cap > 300000 ? 50000 : 25000;
  for (let c = SIZING.dbMin; c < cap; c += dbStep) amounts.push(c);
  if (cap >= SIZING.dbMin) amounts.push(cap);
  const pick = largestEfficient(amounts, (c) =>
    baseTax - analyze({ ...fd, __tax: { ...saved, dbContribution: c } }).comparison.blocks.db.scenarios.none.rows.totalTax, SIZING.dbMarginalFloor);
  if (!pick || pick.s <= 2500) return null;
  const has = fd.business_defined_benefit === 'Yes';
  return { amount: pick.c, savings: pick.s, text: has
    ? `Given the business's defined benefit plan, consider adding this year's owner's benefit plan contribution. About ${money(pick.c)} would lower tax by roughly ${money(pick.s)}.`
    : `Given ${money(p.businessIncome)} of business income, consider adding an owner's benefit plan contribution. About ${money(pick.c)} would lower tax by roughly ${money(pick.s)}, and the money stays the client's.` };
}

let autoDbCache = { key: null, value: null };
/**
 * The DB plan is applied automatically: when no contribution has been entered (field never set),
 * the suggested amount is used. An entered amount, including 0 to turn it off, always wins.
 * The income buffer is then set to the optimal one, for clients on the automatic buffer.
 */
export const withAutoDb = (fd = {}) => withAutoBuffer(withDbAmount(fd));
function withDbAmount(fd) {
  const saved = fd.__tax || {};
  if (saved.dbContribution !== undefined && saved.dbContribution !== null && saved.dbContribution !== '') return fd;
  const key = JSON.stringify(fd);
  if (autoDbCache.key !== key) autoDbCache = { key, value: dbSuggestion(fd) };
  const s = autoDbCache.value;
  return s ? { ...fd, __tax: { ...saved, dbContribution: s.amount, dbAuto: true } } : fd;
}

// ------------------------------------------------------------------ optimal income buffer
// Optimal = the client is furthest ahead after a 15-year LEAP unwind (user, 2026-12-21): the plan's savings
// invested + the Asset Management LLC account − the recapture tax. Always at the default 7% return and 4%
// DRO servicing, so the growth controls on the page (which aren't saved) never change the plan's figures.
export const BUFFER_BASIS = Object.freeze({ years: 15, rate: 0.07, dro: 0.04 });
// Maximizing dollars at 7% is also the IRR rule: extra LEAP is taken while the tax it saves now costs less than
// 7% a year to repay at the unwind.
export const DEFAULT_BUFFER = 0.1;   // when no strategy is affected by the buffer
// The suggested buffer stays within these (user, 2026-12-21); an entered one can be anything from 0 to 90%.
export const MIN_BUFFER = 0.05, MAX_BUFFER = 0.5;

/** Where the plan stands after 15 years at one buffer, or null when its advanced strategy doesn't lower tax. */
export function aheadAtBuffer(fd, buffer) {
  const saved = fd.__tax || {};
  const f = { ...fd, __tax: { ...saved, incomeBuffer: buffer, bufferAuto: undefined, bufferBest: true } };
  const a = analyze(f);
  const { ctx } = contextFor(f, a);
  let sel;
  if (!saved.plan && !saved.selectMode) sel = legacyRecommended(f);
  else {
    const picked = (saved.plan && saved.plan.adv) || [];
    const adv = picked.length ? picked : ['leap'];   // nothing advanced selected yet: what LEAP would use
    sel = normalize(ctx, { ...(saved.plan || EMPTY_SEL), adv });
  }
  if (!sel.adv.length) return null;
  const p = computePlan(ctx, sel);
  if (p.savings <= computePlan(ctx, { ...sel, adv: [] }).savings + 0.5) return null;
  return leapAhead({ ...leapFacts(p.res, a), savings: p.savings, rate: BUFFER_BASIS.rate, dro: BUFFER_BASIS.dro }, BUFFER_BASIS.years);
}

/** The optimal buffer for the plan as selected (5–50%, to the nearest 1%): tries every 5%, then every 1% around the best three. */
export function optimalBuffer(fd = {}) {
  if (analyze(fd).income <= 0) return DEFAULT_BUFFER;
  const tried = new Map();
  const at = (n) => { if (!tried.has(n)) tried.set(n, aheadAtBuffer(fd, n / 100)); return tried.get(n); };
  const ranked = () => [...tried].filter(([, v]) => v !== null).sort((x, y) => (Math.abs(y[1] - x[1]) > 0.5 ? y[1] - x[1] : x[0] - y[0]));
  const low = Math.round(MIN_BUFFER * 100), high = Math.round(MAX_BUFFER * 100);
  for (let n = low; n <= high; n += 5) at(n);
  for (const [n] of ranked().slice(0, 3)) for (let k = Math.max(low, n - 4); k <= Math.min(high, n + 4); k++) at(k);
  const best = ranked()[0];
  return best ? best[0] / 100 : DEFAULT_BUFFER;
}

const bufferCache = new Map();
function withAutoBuffer(fd) {
  const saved = fd.__tax || {};
  if (!saved.bufferAuto) return fd;
  const key = JSON.stringify(fd);
  if (!bufferCache.has(key)) {
    if (bufferCache.size > 7) bufferCache.delete(bufferCache.keys().next().value);
    bufferCache.set(key, optimalBuffer(fd));
  }
  const { bufferAuto, ...rest } = saved;
  return { ...fd, __tax: { ...rest, incomeBuffer: bufferCache.get(key), bufferBest: true } };
}

export function suggestions(fd = {}) {
  const key = JSON.stringify(fd);
  if (suggestCache.key === key) return suggestCache.value;
  const value = computeSuggestions(fd);
  suggestCache = { key, value };
  return value;
}

function computeSuggestions(fd) {
  const saved = fd.__tax || {};
  const base = analyze(fd);
  if (base.income <= 0) return [];
  const out = [];
  const p = base.model.profile;

  if (!num(saved.dbContribution)) {
    const db = dbSuggestion(fd);
    if (db) out.push({ kind: 'db', ...db });
  }

  const balance = taxDeferredBalance(fd);
  if (!num(saved.rothConversion) && balance >= 25000) {
    const yearCap = Math.max(SIZING.rothYearCap.floor, base.income * SIZING.rothYearCap.incomeMultiple);
    const top = Math.min(balance, yearCap);
    const step = top > 2000000 ? 50000 : top > 500000 ? 25000 : 5000;
    const amounts = [...new Set([0.05, 0.1, 0.15, 0.2, 0.25, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1]
      .map((f) => (f === 1 ? floorTo(top, 5000) : round(top * f, step))))].filter((c) => c >= SIZING.rothMin);
    // With a DB plan in place, size the conversion on top of it (DB + Roth vs. DB alone).
    const withDb = num(saved.dbContribution) > 0;
    const rb = withDb ? 'dbRoth' : 'roth';
    const ref = base.comparison.blocks[withDb ? 'db' : 'base'];
    const refBest = bestSavings(ref);
    const refAlone = ref.baseline - ref.scenarios.none.rows.totalTax;
    const runs = new Map();
    const at = (c) => {
      if (!runs.has(c)) {
        const a = analyze({ ...fd, __tax: { ...saved, rothConversion: c } });
        const blk = a.comparison.blocks[rb];
        runs.set(c, { c, alone: blk.baseline - blk.scenarios.none.rows.totalTax - refAlone, paired: bestSavings(blk) - refBest, label: bestLabel(blk), rate: a.model.roth.projectedTaxRate });
      }
      return runs.get(c);
    };
    const alone = amounts.map(at).reduce((b, t) => (t.alone > b.alone ? t : b), at(amounts[0]));
    const pairedPick = largestEfficient(amounts, (c) => at(c).paired, SIZING.rothMarginalFloor);
    const paired = pairedPick && at(pairedPick.c);
    const later = (c) => (balance - c >= SIZING.rothMin ? ` That leaves ${money(balance - c)} to convert in later years.` : '');
    if (paired && paired.paired > 5000 && paired.paired > alone.alone + 1000) {
      const solo = alone.alone > 2000 ? ` On its own, ${money(alone.c)} is the most efficient conversion (saves about ${money(alone.alone)} versus paying ${pct(alone.rate, 0)} on withdrawals later).` : '';
      out.push({ kind: 'roth', amount: paired.c, savings: paired.paired, text: `Given ${money(balance)} in pre-tax retirement accounts, consider a Roth conversion paired with ${paired.label}${withDb ? ' on top of the owner\'s benefit plan' : ''}. Converting about ${money(paired.c)} this year would add roughly ${money(paired.paired)} in savings versus not converting${withDb ? ' (beyond the owner\'s benefit plan with ' + paired.label + ')' : ''}.${solo}${later(paired.c)}` });
    } else if (alone.alone > 2000) {
      out.push({ kind: 'roth', amount: alone.c, savings: alone.alone, text: `Given ${money(balance)} in pre-tax retirement accounts, consider adding a Roth conversion. Converting about ${money(alone.c)} this year would save roughly ${money(alone.alone)} versus paying ${pct(alone.rate, 0)} on those withdrawals later.${later(alone.c)}` });
    }
  }
  return out;
}
/**
 * Compact summary for the internal email and the priorities prompt. Null without income.
 * strategies: foundational (on their own, when an amount is entered), then advanced, then combined;
 * each row has a `group`. scenarios: the best advanced strategy combined with each foundational one.
 */
export function taxSummary(fd = {}) {
  fd = withAutoDb(fd);
  const a = analyze(fd);
  if (a.income <= 0) return null;
  const cmp = a.comparison;
  const P = planFor(fd);
  // Each strategy on its own, through the plan engine (so its line items count).
  const solo = (id, block = 'base') => {
    const r = computePlan(P.ctx, detailSel(id, block));
    return { savings: r.savings, pct: r.savings / Math.max(1, r.baseline), liabilityAfter: r.liability };
  };
  const base = strategyRows(cmp, 'base').filter((r) => r.applies).map((r) => ({ ...r, ...solo(r.id) }));
  const found = blocksFor(a.model).filter((b) => FOUNDATIONAL.includes(b)).map((b) => ({ group: 'Foundational', label: `${FOUNDATION[b].label} (${amountText(a.model, b)})`, ...solo('none', b) }));
  for (const x of [P.aug, P.pay]) {
    if (!x.applies) continue;
    const label = x.id === 'augusta' ? `Augusta Rule (${x.days} days × ${money(x.rate)})` : `Family Payroll (${x.count} × ${money(x.wage)})`;
    found.push({ group: 'Foundational', label, ...solo(x.id) });
  }
  const row = (group) => (r) => ({ group, label: r.label, savings: r.savings, pct: r.pct, liabilityAfter: r.liabilityAfter });
  const scenarios = blocksFor(a.model).filter((b) => b !== 'base').map((b) => {
    const r = strategyRows(cmp, b).find((x) => x.applies && ADVANCED.includes(x.id));
    if (!r) return null;
    const v = solo(r.id, b);
    return { label: `${FOUNDATION[b].short} (${amountText(a.model, b)}) combined with ${r.label}`, strategy: r.label, savings: v.savings, pct: v.pct };
  }).filter(Boolean);
  const top = base.filter((r) => ADVANCED.includes(r.id)).sort((x, y) => y.savings - x.savings).find((r) => r.savings > 0.5);
  // Nothing selected yet: the recommended plan (computed here, so the email never shows "no plan" just
  // because no one has picked strategies on the tax page).
  const useRec = P.mode === 'none';
  const pSel = useRec ? P.rec : P.sel, pPlan = useRec ? P.recPlan : P.plan;
  const planNamesList = planNames(pSel);
  return {
    taxYear: a.taxYear,
    modelYear: a.model.year,
    plan: planNamesList.length && (pPlan.savings > 0.5 || !useRec) ? { label: planNamesList.join(' + '), savings: pPlan.savings, pct: pPlan.savings / Math.max(1, pPlan.baseline), custom: P.mode === 'custom' } : null,
    liability: cmp.blocks.base.baseline,
    strategies: [
      ...found,
      ...base.filter((r) => ADVANCED.includes(r.id)).map(row('Advanced')),
    ],
    best: top ? { label: top.label, savings: top.savings, pct: top.pct } : null,
    scenarios,
    suggestions: suggestions(fd).map((s) => s.text),
  };
}

// ------------------------------------------------------------------ the client's plan
const labelOfScenario = (id) => (SCENARIOS.find((s) => s.id === id) || {}).label || id;
const ADV_LABEL = { film: 'Film', charitable: 'Charitable', leap: 'LEAP' };

export const EMPTY_SEL = Object.freeze({ ded: false, db: false, augusta: false, payroll: false, roth: false, adv: [] });
const sameSel = (x, y) => ['ded', 'db', 'augusta', 'payroll', 'roth'].every((k) => !!x[k] === !!y[k]) && [...x.adv].sort().join() === [...y.adv].sort().join();
const isEmptySel = (x) => !x.ded && !x.db && !x.augusta && !x.payroll && !x.roth && !x.adv.length;

/**
 * The tax plan for the page: the strategies the advisor selected (saved.plan; nothing until they pick
 * or choose the recommended plan), plus the recommended mix (every foundational strategy that applies
 * plus the advanced mix that saves the most) and, for every strategy, what it adds to the selection.
 * mode: 'none' (nothing selected), 'recommended' (selection = recommended plan) or 'custom'.
 * fd should already have the automatic DB plan applied (withAutoDb).
 */
/** The plan context for an analysis: { ctx, aug, pay, rows }. */
function contextFor(fd, a) {
  const saved = fd.__tax || {};
  const aug = augustaRule(fd, a.model, saved), pay = familyPayroll(fd, a.model, saved);
  const rows = strategyRows(a.comparison, 'base');
  const appliesSet = new Set(rows.filter((r) => r.applies && r.savings > 0.5).map((r) => r.id));
  return { ctx: planContext(fd, a, aug, pay, appliesSet), aug, pay, rows };
}

export function planFor(fd) {
  const a = analyze(fd);
  const saved = fd.__tax || {};
  const { ctx, aug, pay, rows } = contextFor(fd, a);
  // No saved selection: new clients (selectMode, set when created after v1.15.0) start empty; earlier
  // clients keep the recommended plan they have always shown. That plan is still picked with the 30%
  // charitable limit it was built with, so the 50% limit (v1.15.3) changes its figures, not its strategies.
  const legacy = !saved.plan && !saved.selectMode;
  const rec = legacy ? legacyRecommended(fd) : recommendedPlan(ctx);
  // Anything that doesn't lower the overall tax liability is left out, even if it was selected.
  const sel = saved.plan ? prune(ctx, saved.plan, { keep: true }) : saved.selectMode ? normalize(ctx, EMPTY_SEL) : rec;
  const plan = computePlan(ctx, sel);
  const shares = attribution(ctx, sel).map((s) => ({ ...s, label: partLabel(s.key, sel) }));
  const recPlan = computePlan(ctx, rec);
  const mode = isEmptySel(sel) ? 'none' : sameSel(sel, rec) ? 'recommended' : 'custom';
  const P = { a, aug, pay, rows, ctx, rec, sel, plan, shares, steps: shares, recPlan, mode, custom: mode === 'custom' };
  P.choices = choicesFor(P);
  return P;
}

// The recommended plan as it was always picked for earlier clients: the charitable gift limited to 30% of AGI
// (before v1.15.3) and no business loss limit (before v1.28.0). New rules change their figures, never which
// strategies are selected (user, 2026-12-21).
function legacyRecommended(fd) {
  const saved = fd.__tax || {};
  const params = { ...(saved.params || {}), charitable: { giftType: 'property', ...(saved.params?.charitable || {}) } };
  const f = { ...fd, __pickRules: true, __tax: { ...saved, params } };
  return recommendedPlan(contextFor(f, analyze(f)).ctx);
}

/**
 * Every strategy that can be selected, with what it's worth given the current selection:
 * selected → its share of the plan's savings; not selected → the savings it would add (with the swap
 * when it can't be paired with the selected advanced strategy). Computed up front, so a figure is
 * always shown. [{ key, id, group, label, on, amount, ok, inRec, hint }]
 */
function choicesFor(P) {
  const { ctx, sel, plan, shares, rec } = P;
  const shareOf = (k) => { const x = shares.find((y) => y.key === k); return x ? x.amount : 0; };
  const gain = (next) => computePlan(ctx, normalize(ctx, next)).savings - plan.savings;
  const out = [];
  if (ctx.avail.ded) {
    const on = sel.ded;
    out.push({ key: 'ded', group: 'Deductions', label: FOUNDATION.ded.label, on, amount: on ? shareOf('ded') : gain({ ...sel, ded: true }), ok: true, inRec: rec.ded });
  }
  for (const k of ['db', 'augusta', 'payroll']) {
    if (!ctx.avail[k]) continue;
    const on = sel[k];
    out.push({ key: k, group: 'Foundational', label: FOUNDATION[k].label, on, amount: on ? shareOf(k) : gain({ ...sel, [k]: true }), ok: true, inRec: rec[k], keep: k === 'db' });
  }
  for (const id of ctx.advAvail) {
    const on = sel.adv.includes(id);
    const fits = on || ctx.setOk([...sel.adv, id]);
    const next = fits ? [...sel.adv, id] : [id];
    out.push({ key: `adv:${id}`, id, group: 'Advanced', label: ADV_LABEL[id], on, ok: true, inRec: rec.adv.includes(id),
      amount: on ? (sel.adv.length === 1 ? shareOf('adv') : null) : gain({ ...sel, adv: next }),
      hint: fits ? '' : `Replaces ${sel.adv.map((x) => ADV_LABEL[x]).join(' & ')}` });
  }
  if (ctx.avail.roth) {
    const on = sel.roth;
    out.push({ key: 'roth', group: 'Foundational', label: FOUNDATION.roth.label, on, ok: true, inRec: rec.roth, keep: true,
      amount: on ? shareOf('roth') : gain({ ...sel, roth: true }) });
  }
  return out;
}

const partLabel = (key, sel) => (key === 'adv' ? labelOfScenario(scenarioFor(sel.adv)) : FOUNDATION[key].label);

/** Names of the strategies in a plan selection. */
export function planNames(sel) {
  const out = [];
  if (sel.ded) out.push(FOUNDATION.ded.label);
  if (sel.db) out.push(FOUNDATION.db.label);
  if (sel.augusta) out.push(FOUNDATION.augusta.label);
  if (sel.payroll) out.push(FOUNDATION.payroll.label);
  if (sel.adv.length) out.push(labelOfScenario(scenarioFor(sel.adv)));
  if (sel.roth) out.push(FOUNDATION.roth.label);
  return out;
}

// Client-facing descriptions (second person). CLIENT_BLURB: detail pages; ONE_LINE: the plan summary.
const CLIENT_BLURB = {
  db: 'A pension-style retirement plan funded by your business. Contributions are deductible and the money stays yours.',
  augusta: 'Your business rents your home for business meetings, up to 14 days a year. The business deducts the rent and you receive it tax-free (IRC §280A(g)).',
  payroll: 'Your business pays your children fair wages for real work. Up to the standard deduction they owe no federal income tax, and the business deducts the wages.',
  roth: 'Moves pre-tax retirement money to a Roth: tax is paid now, at lower rates, and future growth and withdrawals are tax-free.',
};
const ONE_LINE = {
  db: 'Business-funded retirement plan. Contributions are deductible and stay yours.',
  augusta: 'Your business rents your home for meetings. Deductible to it, tax-free to you.',
  payroll: 'Your business pays your children for real work. Their wages are largely untaxed.',
  roth: 'Converts pre-tax IRA money to a Roth while the other deductions keep the rate low.',
  ded: 'Deductions for this year, such as cost segregation, taken against your income.',
  film: 'Film production investment with a deduction several times the amount invested.',
  charitable: 'A gift of property, deducted at its appraised value.',
  leap: 'Entity investment whose K-1 loss offsets business income and gains.',
  leapCharitable: 'LEAP, then a charitable gift against the income that remains.',
};

const yearsToRetire = (fd) => {
  const age = num(fd.age), ret = num(fd.retirement_target_age);
  return age && ret > age ? Math.max(5, Math.min(30, ret - age)) : 15;
};
const IRA_LIMIT = 7500; // 2026 IRA contribution limit (under 50)

/** Plain steps for the walkthrough, plus the strategy's own line items. */
function walkSteps(key, P, fd) {
  const keys = key === 'adv' ? P.sel.adv : [key];
  const extra = P.plan.items.filter((d) => keys.includes(d.key)).map(itemSentence);
  return [...walkBase(key, P, fd), ...extra];
}
const itemSentence = (d, entity = {}) => {
  const name = d.label || ITEM_KIND_LABEL[d.kind];
  if (d.kind === 'cost') return `${name}: ${money(d.amount)} paid.`;
  const rt = (RETURN_KINDS[d.kind] || {}).type;
  if (INCOME_KINDS.includes(d.kind) || rt === 'income' || rt === 'ssa') return `${name}: ${money(d.amount)} of ${ITEM_KIND_LABEL[d.kind].toLowerCase()} added.`;
  if (rt === 'adjust') return `${name}: ${money(d.amount)} deducted from your income.`;
  if (rt === 'itemized' || rt === 'charity') return `${name}: ${money(d.amount)} itemized deduction.`;
  if (rt === 'credit') return `${name}: ${money(d.amount)} credit against your tax.`;
  if (d.kind === 'itemized') return `${name}: ${money(d.amount)} itemized deduction.`;
  if (d.kind === 'capitalLoss') return `${name}: ${money(d.amount)} capital loss against your gains.`;
  if (d.kind === 'credit') return `${name}: ${money(d.amount)} credit against your tax.`;
  return `${name}: ${money(d.amount)} deducted from ${d.kind === 'business' ? (entity.kind === 'ccorp' ? 'the corporation\'s income' : 'business income') : 'your ordinary income'}.`;
};

// ------------------------------------------------------------------ line items (one list, two editors)
// Scenario options shows every line item; a strategy's detail page shows the ones that belong to it.
// Both edit saved.deductions (plan.js lineItemsOf), so the same item reads the same everywhere.
const ITEM_KIND_LABEL = {
  w2: 'W-2 / salary income', options: 'Stock option income (NSO exercise)', bizIncome: 'Business income', stcg: 'Short-term capital gain',
  ltcg: 'Long-term capital gain', interest: 'Interest income', qdiv: 'Qualified dividends', odiv: 'Non-qualified dividends', other: 'Other income (rental, royalties)',
  business: 'Business deduction', personal: 'Personal deduction (above the line)', itemized: 'Itemized deduction', capitalLoss: 'Capital loss',
  credit: 'Tax credit', cost: 'Cost (paid out)',
  ...Object.fromEntries(Object.entries(RETURN_KINDS).map(([k, v]) => [k, v.name])),
};
const KIND_GROUPS = [
  ['Income', [...INCOME_KINDS, 'ira', 'pension', 'ssa', 'stateRefund', 'alimony', 'unemployment', 'gambling']],
  ['Adjustments (Schedule 1)', ['sep', 'hsa', 'seHealth', 'iraDed', 'alimonyPaid', 'studentLoan', 'educator', 'personal']],
  ['Itemized (Schedule A)', ['mortgage', 'charityCash', 'itemized']],
  ['Deductions', ['business', 'capitalLoss']],
  ['Credits', ['childCredit', 'foreignCredit', 'energyCredit', 'credit']],
  ['Other', ['cost']]];
const SCOPE_LABEL = { plan: 'Whole plan', db: 'Owner\'s Benefit Plan', augusta: 'Augusta Rule', payroll: 'Family Payroll', roth: 'Roth Conversion', film: 'Film', charitable: 'Charitable', leap: 'LEAP' };

/**
 * Why a line item doesn't change the no-planning 1040, by item index ('' when it does): a child tax
 * credit phased out by income, itemized deductions below the standard deduction, a planning item.
 */
export function lineItemNotes(fd) {
  const items = lineItemsOf(fd.__tax || {});
  if (!items.length) return [];
  let R = null, fs = 'mfj';
  try {
    const a = analyze(withAutoDb(fd));
    if (a.income > 0) { R = a.comparison.blocks.base.scenarios.none.return; fs = a.model.profile.filingStatus; }
  } catch (e) { R = null; }
  const start = fs === 'mfj' ? 400000 : 200000;
  const ctc = items.filter((d) => d.kind === 'childCredit').reduce((t, d) => t + num(d.amount), 0);
  const cut = R ? 50 * Math.ceil(Math.max(0, R.agi - start) / 1000) : 0;
  return items.map((d) => {
    if (!num(d.amount)) return '';
    if (!BASE_KINDS.includes(d.kind)) return 'Planning item: shows on the with-planning 1040.';
    if (!R) return '';
    if (d.kind === 'childCredit' && cut > 0) return cut >= ctc ? `Phased out: income is over ${money(start)} ($50 less per $1,000 over).` : `Reduced by ${money(cut)}: income is over ${money(start)}.`;
    if ((d.kind === 'mortgage' || d.kind === 'charityCash') && R.usedStandard) return 'Under the standard deduction, so no effect.';
    return '';
  });
}
function showLineItemNotes(el, fd) {
  const notes = lineItemNotes(fd);
  el.querySelectorAll('[data-tx-li-note]').forEach((n) => { n.textContent = notes[+n.dataset.txLiNote] || ''; });
}

/** Editor rows for the line items whose scope is in `scopes`; "+ Add" creates one with `addScope`. */
function lineItemsEditorHTML(saved, { scopes = ITEM_SCOPES, addScope = 'plan', cls = '' } = {}) {
  const opts = (map, cur) => Object.entries(map).map(([v, l]) => `<option value="${v}"${cur === v ? ' selected' : ''}>${esc(l)}</option>`).join('');
  const rows = lineItemsOf(saved).map((d, i) => ({ d, i })).filter(({ d }) => scopes.includes(d.scope)).map(({ d, i }) => `<div class="tx-li-row">
      <span class="tx-input"><select data-tx-li="${i}:kind" aria-label="Type">${KIND_GROUPS.map(([g, ks]) => `<optgroup label="${g}">${ks.map((k) => `<option value="${k}"${(ITEM_KINDS.includes(d.kind) ? d.kind : 'business') === k ? ' selected' : ''}>${esc(ITEM_KIND_LABEL[k])}</option>`).join('')}</optgroup>`).join('')}</select></span>
      <span class="tx-input"><input type="text" data-tx-li="${i}:label" value="${esc(d.label || '')}" placeholder="Description" aria-label="Description"></span>
      <span class="tx-input tx-money"><input type="text" inputmode="decimal" data-money data-tx-li="${i}:amount" value="${esc(commas(num(d.amount)))}" placeholder="0" aria-label="Amount"></span>
      <span class="tx-input"><select data-tx-li="${i}:scope" aria-label="Applies to">${opts(SCOPE_LABEL, d.scope)}</select></span>
      <button type="button" class="tx-ded-del" data-tx-li-del="${i}" aria-label="Remove line item">×</button>
      <small class="tx-li-note" data-tx-li-note="${i}"></small></div>`).join('');
  return `<div class="tx-li ${cls}"><div class="tx-li-head"><h3>Line items</h3><button type="button" class="btn btn-sm tx-li-add" data-tx-li-add="${addScope}">+ Add line item</button></div>
    ${rows || '<p class="tx-li-empty">Income (e.g. stock options), deductions, credits or costs.</p>'}</div>`;
}

/** Applies an edit to the line-item list (moving any v1.17.0 saved.items into it). */
function editLineItems(saved, fn) {
  const list = lineItemsOf(saved).map((d) => ({ ...d }));
  fn(list);
  delete saved.items;
  if (list.length) saved.deductions = list; else delete saved.deductions;
  return list;
}

/**
 * Handles a line-item event on either page. Returns null if the event isn't one, else
 * { structural (rows added/removed: redraw the editor), focus (data-tx-li of the field to focus), toPlan }.
 */
function lineItemEvent(e, saved) {
  const el = e.target;
  if (e.type === 'input' && el.dataset && el.dataset.txLi) {
    const [i, field] = el.dataset.txLi.split(':');
    let toPlan = false;
    editLineItems(saved, (list) => {
      if (!list[+i]) return;
      list[+i][field] = field === 'amount' ? num(el.value) : el.value;
      toPlan = field === 'scope' && el.value === 'plan';
    });
    return { structural: false, field, toPlan };
  }
  if (e.type !== 'click') return null;
  const add = el.closest && el.closest('[data-tx-li-add]');
  if (add) {
    const list = editLineItems(saved, (l) => l.push({ kind: 'business', label: '', amount: 0, scope: add.dataset.txLiAdd }));
    return { structural: true, focus: `${list.length - 1}:label`, toPlan: add.dataset.txLiAdd === 'plan' };
  }
  const del = el.closest && el.closest('[data-tx-li-del]');
  if (del) {
    editLineItems(saved, (l) => l.splice(+del.dataset.txLiDel, 1));
    return { structural: true };
  }
  return null;
}

function walkBase(key, P, fd) {
  const { a, aug, pay, plan, sel } = P;
  const m = a.model;
  const retAge = num(fd.retirement_target_age);
  if (key === 'ded') return P.ctx.ded.map((d) => itemSentence(d, aug.entity));
  if (key === 'db') return [
    `Your business contributes ${money(m.db.contribution)} to your owner's benefit plan.`,
    'The contribution is deducted from business income.',
    `The money stays in your account, invested${retAge ? ` for retirement at ${retAge}` : ''}.`];
  if (key === 'augusta') return [
    `Your ${aug.entity.label} rents your home for ${aug.days} meeting days at ${money(aug.rate)} a day.`,
    `The business deducts the ${money(aug.rent)} of rent.`,
    'You receive the rent tax-free (IRC §280A(g)).'];
  if (key === 'payroll') return [
    `Your business pays ${pay.count === 1 ? 'your child' : `your ${pay.count} children`} ${money(pay.wage)}${pay.count === 1 ? '' : ' each'} for real work.`,
    `The ${money(pay.wages)} of wages is deducted by the business.`,
    pay.wage <= pay.stdSingle ? 'The wages fall within each child\'s standard deduction: no federal income tax.' : 'Wages above the standard deduction are taxed at the child\'s low rates.',
    `Each child can put up to ${money(Math.min(pay.wage, IRA_LIMIT))} a year in a Roth IRA.`];
  if (key === 'roth') return [
    `You convert ${money(m.roth.conversion)} of pre-tax retirement savings to a Roth.`,
    `${labelOfScenario(scenarioFor(sel.adv))} offsets much of the added income, so it's taxed at lower rates.`,
    'Future growth and withdrawals are tax-free.'];
  // Advanced strategy (or pair): from the plan's own return.
  const r = plan.res, sit = r.situation;
  const sum = (xs) => xs.reduce((s, x) => s + x.amount, 0);
  const losses = sum(sit.businessLosses) + sum(sit.capitalLosses);
  const gifts = sum(sit.charitable);
  const credit = r.return.creditAllowed || 0;
  const acct = r.rows.investmentAccount;
  const lossWord = sel.adv.includes('leap') ? 'K-1 loss' : sel.adv.includes('film') ? 'deduction' : 'depreciation';
  return [
    r.rows.contribution > 0.5 ? `You put in ${money(r.rows.contribution)}, including fees.` : '',
    losses > 0.5 ? `A ${money(losses)} ${lossWord} passes through against your income.` : '',
    gifts > 0.5 ? `A charitable gift is deducted at its appraised ${money(gifts)}.` : '',
    credit > 0.5 ? `A ${money(credit)} energy credit lowers tax dollar for dollar.` : '',
    acct > 0.5 ? `${money(acct)} stays ${sel.adv.includes('leap') ? 'in your Asset Management LLC account' : 'in an investment account in your name'}.` : '',
  ].filter(Boolean);
}

/** Where a plan part's detail page is. */
function detailAttrs(key, P) {
  const { sel, plan } = P;
  if (key === 'ded') return '';
  if (key === 'db') return 'data-tx-detail="none" data-tx-detail-block="db"';
  if (key === 'augusta' || key === 'payroll') return `data-tx-detail="${key}" data-tx-detail-block="base"`;
  return `data-tx-detail="${scenarioFor(sel.adv)}" data-tx-detail-block="${plan.block}"`;
}

// ------------------------------------------------------------------ step page
/**
 * @param root     container element
 * @param fd       intake form data (read-only here; tax inputs are saved via handlers.save)
 * @param handlers { save(taxInputs), editIntake(sectionId), openDetail(scenarioId, block), clientName }
 */
export function renderTaxStep(root, fd, handlers) {
  const saved = { ...(fd.__tax || {}) };
  root.innerHTML = `<div id="tx-head"></div><div class="tx-layout"><div id="tx-results"></div><aside class="tx-aside"><div id="tx-builder"></div><div id="tx-options"></div></aside></div>`;
  const headEl = root.querySelector('#tx-head');
  const resultsEl = root.querySelector('#tx-results');
  const builderEl = root.querySelector('#tx-builder');
  const optionsEl = root.querySelector('#tx-options');

  const effective = () => withAutoDb({ ...fd, __tax: saved });
  // 'plan' (the tax plan) or '1040' (the Form 1040 drafts); the right-hand column works in both.
  let view = handlers.view === '1040' ? '1040' : 'plan';
  const setView = (v) => { view = v; if (handlers.onView) handlers.onView(v); draw(); window.scrollTo(0, 0); };
  const draw = () => {
    const f = effective();
    const a = analyze(f);
    showLineItemNotes(optionsEl, f);
    syncBuffer(optionsEl, f);
    headEl.innerHTML = docHeadHTML(a, handlers.clientName);
    if (view === '1040' && a.income > 0) {
      resultsEl.innerHTML = draftsHTML(form1040Drafts(f, handlers.clientName));
      builderEl.innerHTML = builderHTML(planFor(f), suggestions(f));
      return;
    }
    if (a.income <= 0) {
      resultsEl.innerHTML = `<section class="tx-card tx-empty"><h3>No income entered yet</h3>
        <p>Add the client's income in the intake to build the tax plan.</p>
        <button type="button" class="btn btn-primary btn-sm" data-tx-edit="income">Go to Income</button></section>`;
      builderEl.innerHTML = '';
      return;
    }
    const P = planFor(f);
    const tips = suggestions(f);
    resultsEl.innerHTML = resultsHTML(P, tips, f) + earlierYearsHTML(f) + (handlers.yearsSummary ? planYearsHTML(handlers.yearsSummary(f), planYearOf(f)) : '');
    builderEl.innerHTML = builderHTML(P, tips);
  };
  const drawOptions = () => { const f = effective(); optionsEl.innerHTML = optionsHTML(intakeToModel(f), f.__tax || {}, fd); showLineItemNotes(optionsEl, f); };
  const built = intakeToModel(effective());
  drawOptions();
  draw();

  const side = asideEvents(saved, effective, optionsEl, { draw, drawOptions, save: () => handlers.save({ ...saved }) });
  optionsEl.addEventListener('input', side.input);
  root.addEventListener('change', (e) => {
    if (side.change(e)) return;
    if (e.target.matches('[data-tx-aml]')) { amlChange(e.target, saved, () => handlers.save({ ...saved })); draw(); }
  });
  root.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('[role="button"][data-tx-detail]')) { e.preventDefault(); e.target.click(); }
  });
  root.onclick = (e) => {
    if (e.target.closest('label, input, textarea, summary') && !e.target.closest('button')) return;
    const vw = e.target.closest('[data-tx-view]');
    if (vw) { setView(vw.dataset.txView); return; }
    const dt = e.target.closest('[data-tx-draft]');
    if (dt) { draftTab = dt.dataset.txDraft; draw(); return; }
    const pr = e.target.closest('[data-tx-draft-print]');
    if (pr) {
      const D = form1040Drafts(effective(), handlers.clientName);
      const ids = pr.dataset.txDraftPrint === 'both' ? ['none', 'plan', 'compare'] : [draftTab];
      handlers.print(form1040Document(D, ids));
      return;
    }
    if (e.target.closest('[data-tx-draft-email]')) { draftEmailOpen = !draftEmailOpen; draw(); return; }
    if (e.target.closest('[data-tx-draft-send]')) {
      const input = resultsEl.querySelector('[data-tx-draft-to]');
      const status = resultsEl.querySelector('.tx-draft-status');
      draftEmailTo = input ? input.value.trim() : '';
      const say = (msg, ok) => { if (status) { status.textContent = msg; status.className = `tx-draft-status ${ok ? 'ok' : 'err'}`; } };
      say('Sending…', true);
      Promise.resolve(handlers.email(form1040Drafts(effective(), handlers.clientName), draftEmailTo)).then((r) => say(r.msg, r.ok)).catch((err) => say(String(err), false));
      return;
    }
    const g = e.target.closest('[data-tx-gtab]');
    if (g) { growthTab = g.dataset.txGtab; draw(); return; }
    if (side.click(e)) return;
    const d = e.target.closest('[data-tx-detail]');
    if (d) { handlers.openDetail(d.dataset.txDetail, d.dataset.txDetailBlock || 'base'); return; }
    const ed = e.target.closest('[data-tx-edit]');
    if (ed) { handlers.editIntake(ed.dataset.txEdit); return; }
  };
  return { hasResults: built.income > 0, setView };
}

/**
 * The right-hand column (Select strategies, Line items, Scenario options), shared by the tax plan page
 * and the strategy detail pages. Edits `saved`; draw() redraws the page and the strategy list,
 * drawOptions() the line items and options. Each handler returns true when it handled the event.
 */
/** The advisor chose strategy k (or the whole selection): it is theirs now, so last year's answers no longer change it. */
export function ownSelection(saved, k = null) {
  for (const f of ['outcomeSel', 'carried']) {
    if (!saved[f]) continue;
    if (k === null) delete saved[f];
    else { const o = { ...saved[f] }; delete o[k]; if (Object.keys(o).length) saved[f] = o; else delete saved[f]; }
  }
}
function asideEvents(saved, effective, optionsEl, { draw, drawOptions, save }) {
  // Plan-wide line items go in the plan (a client with no saved plan and no selection yet starts one).
  const addDedToPlan = () => {
    if (saved.plan) saved.plan = { ...saved.plan, ded: true };
    else if (saved.selectMode) saved.plan = { ...EMPTY_SEL, adv: [], ded: true };
  };
  let t;
  const later = () => { save(); clearTimeout(t); t = setTimeout(draw, 250); };
  const now = () => { clearTimeout(t); draw(); save(); };
  const input = (e) => {
    const el = e.target;
    const li = lineItemEvent(e, saved);
    if (li) { if (li.toPlan) addDedToPlan(); later(); return true; }
    const key = el.dataset.tax;
    if (!key) return false;
    if (key.startsWith('param:')) {
      const [, sid, pk, kind] = key.split(':');
      saved.params = saved.params || {};
      saved.params[sid] = saved.params[sid] || {};
      if (el.value === '') delete saved.params[sid][pk];
      else saved.params[sid][pk] = kind === 'pct' ? num(el.value) / 100 : num(el.value);
    } else if (key.startsWith('cf:')) {
      const cf = { ...(saved.carryforwards || {}) };
      const v = num(el.value);
      if (v) cf[key.slice(3)] = v; else delete cf[key.slice(3)];
      if (CARRY_FIELDS.some(([k]) => cf[k])) saved.carryforwards = cf; else delete saved.carryforwards;
    } else if (key === 'incomeBuffer') {
      saved.incomeBuffer = Math.min(0.9, Math.max(0, num(el.value) / 100));
      delete saved.bufferAuto;
    } else if (key === 'stateRate') {
      saved.stateRate = el.value === '' ? null : num(el.value) / 100;
    } else if (key === 'qbiType') {
      if (el.value) saved.qbiType = el.value; else delete saved.qbiType;
    } else if (['augustaDays', 'augustaRate', 'payrollKids', 'payrollWage', 'qbiWages', 'unwindIncome'].includes(key) && el.value.trim() === '') {
      delete saved[key]; // blank = estimated from the intake
    } else {
      saved[key] = num(el.value);
    }
    later();
    return true;
  };
  const change = (e) => {
    const el = e.target;
    if (!el.matches('[data-tx-plan]')) return false;
    if (el.dataset.txRoth && el.checked) {
      saved.rothConversion = +el.dataset.txRoth;
      const inp = optionsEl.querySelector('[data-tax="rothConversion"]');
      if (inp) inp.value = commas(+el.dataset.txRoth);
    }
    const P = planFor(effective());
    const sel = { ...P.sel, adv: [...P.sel.adv] };
    const k = el.dataset.txPlan;
    if (k.startsWith('adv:')) {
      const id = k.slice(4);
      if (el.checked) sel.adv = P.ctx.setOk([...sel.adv, id]) ? [...sel.adv, id] : [id];
      else sel.adv = sel.adv.filter((x) => x !== id);
    } else sel[k] = el.checked;
    saved.plan = sel;
    ownSelection(saved, k.startsWith('adv:') ? null : k);
    now();
    return true;
  };
  const click = (e) => {
    if (e.target.closest('[data-tx-recommended]')) { const P = planFor(effective()); saved.plan = { ...P.rec, adv: [...P.rec.adv] }; ownSelection(saved); now(); return true; }
    if (e.target.closest('[data-tx-clear]')) { saved.plan = { ...EMPTY_SEL, adv: [] }; ownSelection(saved); now(); return true; }
    const add = e.target.closest('[data-tx-add]');
    if (add) {
      const P = planFor(effective());
      const sel = { ...P.sel, adv: [...P.sel.adv] };
      const k = add.dataset.txAdd;
      if (k.startsWith('adv:')) { const id = k.slice(4); sel.adv = P.ctx.setOk([...sel.adv, id]) ? [...sel.adv, id] : [id]; } else sel[k] = true;
      saved.plan = sel; now(); return true;
    }
    const ap = e.target.closest('[data-tx-apply]');
    if (ap) {
      const [kind, amount] = ap.dataset.txApply.split(':');
      const key = kind === 'db' ? 'dbContribution' : 'rothConversion';
      saved[key] = +amount;
      if (saved.plan) saved.plan = { ...saved.plan, [kind]: true };
      const inp = optionsEl.querySelector(`[data-tax="${key}"]`);
      if (inp) inp.value = commas(+amount);
      now(); return true;
    }
    const li = lineItemEvent(e, saved);
    if (li) {
      if (li.toPlan) addDedToPlan();
      drawOptions(); now();
      const f = li.focus && optionsEl.querySelector(`[data-tx-li="${li.focus}"]`);
      if (f) f.focus();
      return true;
    }
    if (e.target.closest('[data-tx-autodb]')) { delete saved.dbContribution; drawOptions(); now(); return true; }
    if (e.target.closest('[data-tx-optbuffer]')) { saved.bufferAuto = true; drawOptions(); now(); return true; }
    if (e.target.closest('[data-tx-reset]')) {
      delete saved.params;
      delete saved.planningFee;
      for (const k of ['augustaDays', 'augustaRate', 'payrollKids', 'payrollWage', 'qbiType', 'qbiWages', 'unwindIncome']) delete saved[k];
      drawOptions(); now(); return true;
    }
    return false;
  };
  return { input, change, click };
}

function profileFacts(a) {
  const p = a.model.profile;
  return [
    ['Tax year', a.taxYear.label],
    ['Filing status', FILING_LABEL[p.filingStatus]],
    ['State', a.stateName],
    ['W-2 income', p.w2], ['Business income', p.businessIncome], ['Short-term gains', p.stcg], ['Long-term gains', p.ltcg],
    ['Interest', p.interest], ['Qualified dividends', p.qualifiedDividends], ['Non-qualified dividends', p.nonqualifiedDividends],
    ['Other income', p.otherIncome],
    ['Line-item income', (p.extraItems || []).reduce((t, d) => t + d.amount, 0)],
    ['Income buffer', a.model.incomeBuffer > 0 ? pctOf(a.model.incomeBuffer) : ''],
    ['QBI', p.businessIncome > 0 ? QBI_LABEL[p.qbiType] : ''], ['Business W-2 wages', p.businessIncome > 0 && p.qbiType !== 'none' ? p.qbiWages || 0 : 0],
  ].filter(([, v]) => v);
}
function profileChips(a) {
  return profileFacts(a).map(([k, v]) => `<div class="tx-chip"><span>${esc(k)}</span><b>${typeof v === 'number' ? money(v) : esc(v)}</b></div>`).join('');
}

const pctOf = (x) => `${(Math.round(x * 1000) / 10).toFixed(1).replace(/\.0$/, '')}%`;
let growthTab = null;

/** What the Augusta Rule / Family Payroll need in practice (detail page). */
function extraRequirements(x) {
  const ent = x.entity.known ? '' : ' Entity type not entered — treated as an S corp.';
  return x.id === 'augusta'
    ? `Needs real business meetings at the home on each rental day, a written rental agreement and minutes, and rent at a fair local rate (comparable venue or short-term rental quotes). Must be rented fewer than 15 days in total for the year.${ent}`
    : `Needs real, age-appropriate work, a reasonable wage for it, timesheets, and wages paid through payroll with a W-2. Children aged ${FOUNDATIONAL_PARAMS.childMinAge}–${FOUNDATIONAL_PARAMS.childMaxAge} from the intake; assumes they have no other income. They can put the wages in a Roth IRA.${ent}`;
}

const section = (title, body, opts = {}) => `<section class="tx-card tx-group ${opts.cls || ''}">
  <div class="tx-card-head"><h3>${esc(title)}</h3>${opts.right || ''}</div>${body}</section>`;

function docHeadHTML(a, clientName) {
  const p = a.model.profile;
  const date = new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
  const notes = a.notes.map((n) => `<li>${esc(n.text)} <button type="button" class="tx-link" data-tx-edit="${n.section}">Edit</button></li>`).join('');
  return `<header class="tx-doc">
    <div class="tx-doc-top">
      <div><div class="tx-doc-eyebrow">Pelican Family Office</div>
        <h2 class="tx-doc-title">Tax Plan</h2>
        <div class="tx-doc-meta">${clientName ? `<span>Prepared for <b>${esc(clientName)}</b></span>` : ''}<span>${esc(date)}</span><span class="tx-doc-year">${esc(a.taxYear.label)}</span>${a.estimatedTables ? `<span class="tx-doc-est" title="Official ${a.model.year} figures are not loaded yet: last year's amounts indexed for inflation">${a.estimatedTables === 'federal' ? `Estimated ${a.model.year} tax tables` : `Estimated ${a.model.year} ${esc(a.stateName)} deduction`}</span>` : ''}<span>${esc(FILING_LABEL[p.filingStatus])}</span><span>${esc(a.stateName)}</span></div></div>
      <details class="tx-doc-profile"><summary>Inputs</summary>
        <div class="tx-chips">${profileChips(a)}</div>
        <button type="button" class="tx-link" data-tx-edit="income">Edit income</button>
      </details>
    </div>
    ${notes ? `<ul class="tx-notes">${notes}</ul>` : ''}
    ${a.stateCode === 'CUSTOM' && !a.stateRate ? `<p class="tx-warn">Enter ${esc(a.stateName)}'s income tax rate under Scenario options to include state tax.</p>` : ''}
  </header>`;
}

// Visuals used on the Augusta / Family Payroll detail pages.
function augustaVisual(x) {
  const cells = Array.from({ length: 14 }, (_, i) => `<i class="${i < x.days ? 'on' : ''}"></i>`).join('');
  return `<div class="tx-viz tx-viz-aug"><div class="tx-cal" role="img" aria-label="${x.days} of 14 days">${cells}</div>
    <div class="tx-flow"><span class="fl-node">Your business</span><span class="fl-arrow">${money(x.rent)} rent →<small>deductible</small></span><span class="fl-node fl-you">You<small>tax-free</small></span></div></div>`;
}
function payrollVisual(x) {
  const kids = Array.from({ length: x.count }, (_, i) => {
    const pc = x.perChild ? x.perChild[i] : null;
    return `<div class="tx-kid"><span class="tx-kid-ic" aria-hidden="true">${pc && pc.age !== null ? pc.age : '?'}</span><div><b>${money(x.wage)}</b><small>${pc && pc.age !== null ? `age ${pc.age}` : 'age not entered'} · $0 federal tax</small></div></div>`;
  }).join('');
  return `<div class="tx-viz tx-kids">${kids}</div>`;
}

/** Two bars: the tax liability before and after the plan. */
function liabilityBars(plan, roth) {
  const w = (v) => `${Math.max(0.5, Math.max(0, v) / Math.max(1, plan.baseline) * 100)}%`;
  return `<div class="tx-lbars" role="img" aria-label="Tax liability ${money(plan.baseline)} before, ${money(plan.liability)} after">
      <div class="tx-lbr"><span>${roth ? 'Without converting' : 'Current liability'}</span><div class="tx-lbr-track"><i class="lb-before" style="width:${w(plan.baseline)}"></i></div><b>${money(plan.baseline)}</b></div>
      <div class="tx-lbr"><span>With the plan</span><div class="tx-lbr-track"><i class="lb-after" style="width:${w(plan.liability)}"></i></div><b>${money(plan.liability)}</b></div>
    </div>`;
}

function resultsHTML(P, tips, fd) {
  const { a, aug, pay, rows, sel, plan, shares } = P;
  const { model, comparison: cmp } = a;
  const roth = hasRoth(plan.block);
  // An advisor's selection always shows (an owner's benefit plan or Roth conversion may not lower this year's tax).
  const hasPlan = shares.length > 0 && (plan.savings > 0.5 || !!(fd.__tax || {}).plan);

  if (!hasPlan && P.recPlan.savings > 0.5) return pickHTML(P) + estimatesHTML(fd, P);
  if (!hasPlan) {
    return `<section class="tx-hero tx-hero-none"><div><div class="tx-hero-label">Estimated tax savings</div>
        <div class="tx-hero-value">—</div><div class="tx-hero-sub">None of the modeled strategies lower the tax liability at this income.</div></div>
        <div class="tx-hero-side"><div><span>Tax liability</span><b>${money(cmp.blocks.base.baseline)}</b></div></div></section>${estimatesHTML(fd, P)}`;
  }

  // ---- Plan summary: the number, the bar, and one line per strategy.
  const effBefore = plan.baseline / a.income, effAfter = plan.liability / a.income;
  const red = plan.savings / Math.max(1, plan.baseline);
  const hero = `<section class="tx-hero tx-plan-hero">
      <div class="tx-plan-top">
        <div><div class="tx-hero-label">Estimated tax savings · ${esc(a.taxYear.short)}</div>
          <div class="tx-hero-value">${money(plan.savings)}</div>
          <div class="tx-hero-red">${pctOf(Math.abs(red))} ${red < 0 ? 'higher' : 'lower'} tax liability</div></div>
        ${roth ? '' : `<div class="tx-hero-stats"><div><span>Effective rate</span><b>${pctOf(effBefore)} → ${pctOf(effAfter)}</b></div></div>`}
      </div>
      ${liabilityBars(plan, roth)}
    </section>`;
  const summary = section('Your strategies', `<div class="tx-sumlist">
      <div class="tx-sum tx-sum-head"><span>Strategy</span><span></span><span class="tx-sum-h">Savings</span><span></span></div>
      ${shares.map((s) => `<div class="tx-sum${s.key === 'ded' ? ' tx-static' : ''}" ${s.key === 'ded' ? '' : `role="button" tabindex="0" ${detailAttrs(s.key, P)}`}>
        <b class="tx-sum-name">${esc(s.label)}</b>
        <span class="tx-sum-desc">${esc(ONE_LINE[s.key === 'adv' ? scenarioFor(sel.adv) : s.key])}</span>
        <b class="tx-sum-amt">${money(s.amount)}</b><span class="tx-sum-go" aria-hidden="true">${s.key === 'ded' ? '' : '›'}</span></div>`).join('')}
      <div class="tx-sum tx-sum-total"><b class="tx-sum-name">Total savings</b><span class="tx-sum-desc"></span><b class="tx-sum-amt">${money(plan.savings)}</b><span></span></div>
    </div>`, { cls: 'tx-summary' });

  // ---- Walkthrough: how each one works, with the client's numbers.
  const walk = section('How it works', `<div class="tx-walk">${shares.map((s) => `<div class="tx-step${s.key === 'ded' ? ' tx-static' : ''}" ${s.key === 'ded' ? '' : `role="button" tabindex="0" ${detailAttrs(s.key, P)}`}>
      <div class="tx-step-head"><b>${esc(s.label)}</b><span>${money(s.amount)}</span></div>
      <ol>${walkSteps(s.key, P, fd).map((x) => `<li>${esc(x)}</li>`).join('')}</ol></div>`).join('')}</div>`);

  // ---- Also considered: strategies that help on their own but aren't in the plan.
  const planSc = scenarioFor(sel.adv);
  const alt = [];
  const solo = (id, block = 'base') => computePlan(P.ctx, detailSel(id, block)).savings;
  const add = (name, key, sav, attrs) => { if (sav > 0.5) alt.push({ name, key, sav, attrs }); };
  if (!sel.db && model.db.contribution > 0) add(FOUNDATION.db.label, 'db', solo('none', 'db'), 'data-tx-detail="none" data-tx-detail-block="db"');
  if (!sel.augusta && aug.applies) add(FOUNDATION.augusta.label, 'augusta', solo('augusta'), 'data-tx-detail="augusta" data-tx-detail-block="base"');
  if (!sel.payroll && pay.applies) add(FOUNDATION.payroll.label, 'payroll', solo('payroll'), 'data-tx-detail="payroll" data-tx-detail-block="base"');
  for (const r of rows) {
    if (!r.applies || r.savings <= 0.5 || r.id === planSc || !ADVANCED.includes(r.id)) continue;
    add(r.label, r.id, solo(r.id), `data-tx-detail="${r.id}" data-tx-detail-block="base"`);
  }
  alt.sort((x, y) => y.sav - x.sav);
  const also = alt.length ? section('Also considered', `<div class="tx-sumlist tx-alt"><div class="tx-sum tx-sum-head"><span>Strategy</span><span></span><span class="tx-sum-h">Savings on its own</span><span></span></div>${alt.map((x) => `<div class="tx-sum" role="button" tabindex="0" ${x.attrs}>
      <b class="tx-sum-name">${esc(x.name)}</b><span class="tx-sum-desc">${esc(ONE_LINE[x.key])}</span><b class="tx-sum-amt">${money(x.sav)}</b><span class="tx-sum-go" aria-hidden="true">›</span></div>`).join('')}</div>`) : '';

  return `${hero}${summary}${estimatesHTML(fd, P)}${walk}${growthSectionHTML(P, fd)}${also}${strategyComparisonHTML(P)}`;
}

/**
 * Strategy comparison (v1.22.0, trial for Jack): every selected strategy run on its own, side by side,
 * then the plan together. Tax saved − contribution & fees (before the account) = gross cash flow savings; − what
 * goes into the Asset Management LLC account = net cash flow; what stays in the owner's benefit plan (not cash flow); and where each stands after the LEAP term (net savings invested, the account grown — LEAP's net
 * of DRO servicing — less LEAP's recapture tax on unwinding).
 */
export function strategyComparison(P, { min = 2 } = {}) {
  const { ctx, sel, plan, a } = P;
  const { rate, dro, years: T } = AML;
  const one = (part) => ({ ...EMPTY_SEL, adv: [], ...part });
  const parts = [
    ...['ded', 'db', 'augusta', 'payroll', 'roth'].filter((k) => sel[k]).map((k) => ({ key: k, label: FOUNDATION[k].label, sel: one({ [k]: true }) })),
    ...sel.adv.map((id) => ({ key: id, label: ADV_LABEL[id], sel: one({ adv: [id] }) })),
  ];
  if (parts.length < min) return null;
  const figures = (pl) => {
    const r = pl.res.rows;
    const costs = r.contribution + r.fee + pl.payrollCost + pl.itemCosts;
    const leap = pl.sel.adv.includes('leap') ? leapFacts(pl.res, a) : null;
    const leapAcct = leap ? leap.acct : 0;
    const otherAcct = r.investmentAccount - leapAcct + (pl.sel.db ? +a.model.db.contribution || 0 : 0);
    const recapture = leap ? leap.recapture : 0;
    const later = pl.savings * Math.pow(1 + rate, T) + leapAcct * Math.pow(1 + rate - dro, T) + otherAcct * Math.pow(1 + rate, T) - recapture;
    return { taxSaved: pl.savings + costs, costs, net: pl.savings, recapture, later, acct: leapAcct, gross: pl.savings + leapAcct, inPlan: otherAcct };
  };
  const cols = parts.length > 1 ? parts.map((x) => ({ label: x.label, key: x.key, ...figures(computePlan(ctx, normalize(ctx, x.sel))) })) : [];
  cols.push({ label: 'Plan (together)', key: 'plan', total: true, ...figures(plan) });
  return { cols, years: T, rate };
}

function strategyComparisonHTML(P) {
  const c = strategyComparison(P);
  if (!c) return '';
  const { cols, years: T, rate } = c;
  const anyRecap = cols.some((x) => x.recapture > 0.5);
  const anyAcct = cols.some((x) => x.acct > 0.5), anyPlan = cols.some((x) => x.inPlan > 0.5);
  const cell = (v, neg) => `<td>${Math.abs(v) < 0.5 ? '—' : `${neg && v > 0 ? '−' : ''}${money(v)}`}</td>`;
  const row = (label, f, { neg = false, strong = false } = {}) => `<tr${strong ? ' class="tx-cmp-strong"' : ''}><th scope="row">${esc(label)}</th>${cols.map((x) => cell(f(x), neg)).join('')}</tr>`;
  const body = `<div class="tx-table-wrap"><table class="tx-compare tx-cmp">
    <thead><tr><th></th>${cols.map((x) => `<th${x.total ? ' class="tx-cmp-total"' : ''}>${esc(x.label)}</th>`).join('')}</tr></thead><tbody>
    ${row('Tax saved', (x) => x.taxSaved)}
    ${row(anyAcct ? 'Contribution & fees (excl. account)' : 'Contribution & fees', (x) => x.costs - x.acct, { neg: true })}
    ${row('Gross cash flow savings', (x) => x.gross, { strong: true })}
    ${anyAcct ? row('Asset Management LLC account', (x) => x.acct, { neg: true }) + row('Net cash flow savings', (x) => x.net, { strong: true }) : ''}
    ${anyPlan ? row("Kept in the owner's benefit plan", (x) => x.inPlan) : ''}
    ${anyRecap ? row('Recapture tax on unwinding', (x) => x.recapture, { neg: true }) : ''}
    ${row(`After ${T} years at ${pctOf(rate)}`, (x) => x.later, { strong: true })}
  </tbody></table></div>`;
  return section('Strategy comparison', body, { cls: 'tx-cmp-card' });
}

// ------------------------------------------------------------------ estimated tax payments
export const EST_FIELDS = ['cy_est_q1', 'cy_est_q2', 'cy_est_q3', 'cy_est_q4'];
export const WITHHOLDING_FIELD = 'cy_fed_withholding';
const shortDate = (d) => `${d.getMonth() + 1}/${d.getDate()}/${String(d.getFullYear() % 100).padStart(2, '0')}`;

/**
 * The client's federal estimated payments for the plan year against the federal tax (Form 1040 line 24)
 * with no planning and with the selected plan. The year's federal withholding counts in full (the IRS treats
 * it as paid evenly through the year). A payment whose due date has passed counts as paid; what's
 * left of the tax is spread over the payments still to come. Only for plans on current-year income.
 * Returns null when there's nothing to show.
 */
export function estimatesFor(fd, P, today = new Date()) {
  const ty = P.a.taxYear;
  if (ty.basis !== 'current') return null;
  const amounts = EST_FIELDS.map((k) => Math.max(0, num(fd[k])));
  const withheld = Math.max(0, num(fd[WITHHOLDING_FIELD]));
  if (!amounts.some((v) => v > 0) && !withheld) return null;
  const y = ty.year;
  const due = [new Date(y, 3, 15), new Date(y, 5, 15), new Date(y, 8, 15), new Date(y + 1, 0, 15)];
  const quarters = due.map((d, i) => ({ q: i + 1, date: shortDate(d), amount: amounts[i], past: today >= new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1) }));
  const estPaid = quarters.filter((q) => q.past).reduce((t, q) => t + q.amount, 0);
  const paid = withheld + estPaid;
  const future = quarters.filter((q) => !q.past);
  const tax = (res) => Math.max(0, form1040Lines(res).lines['24']);
  const side = (t) => {
    const owe = Math.max(0, t - paid);
    return { tax: t, owe, each: future.length ? owe / future.length : 0, refund: Math.max(0, paid - t) };
  };
  const hasPlan = P.mode !== 'none' && P.shares.length > 0 && (P.plan.savings > 0.5 || !!(fd.__tax || {}).plan);
  const none = side(tax(P.a.comparison.blocks.base.scenarios.none));
  const plan = hasPlan ? side(tax(P.plan.res)) : null;
  return { year: y, quarters, past: quarters.filter((q) => q.past), future, withheld, estPaid, paid, none, plan,
    avoided: plan && future.length ? Math.max(0, none.owe - plan.owe) : 0, filing: `4/15/${String((y + 1) % 100).padStart(2, '0')}` };
}

function estimatesHTML(fd, P) {
  const E = estimatesFor(fd, P);
  if (!E) return '';
  const { none, plan, future } = E;
  const when = future.length ? 'in remaining estimates' : `by ${E.filing}`;
  const tile = (label, value, cls = '') => `<div class="tx-est-tile ${cls}"><span>${esc(label)}</span><b>${money(value)}</b></div>`;
  const tiles = [tile(`Due with no planning`, none.owe, 'due') ];
  if (plan) {
    if (future.length) tiles.push(tile('Estimates avoided with the plan', E.avoided, 'good'));
    tiles.push(plan.refund > 0.5 ? tile('Refund with the plan', plan.refund, 'good') : tile('Still due with the plan', plan.owe));
  } else if (none.refund > 0.5) tiles.push(tile('Overpaid', none.refund, 'good'));
  const cols = plan ? [none, plan] : [none];
  // Paid = what the client has paid (or scheduled, for a date still to come); the plan columns = what each
  // quarter needs to be: a quarter already past stays as paid, the ones to come cover what's left.
  const row = (label, paid, get, cls = '') => `<tr class="${cls}"><td>${label}</td><td>${paid}</td>${cols.map((c) => `<td>${money(get(c))}</td>`).join('')}</tr>`;
  const qRow = (x) => x.past
    ? row(`Q${x.q} · ${x.date} <small>paid</small>`, money(x.amount), () => x.amount, 'tx-est-q')
    : row(`Q${x.q} · ${x.date} <small>due</small>`, x.amount ? `<small>scheduled</small> ${money(x.amount)}` : '—', (c) => c.each, 'tx-est-q tx-est-due');
  const table = `<table class="tx-est-table"><thead><tr><th></th><th>Paid</th><th>No planning</th>${plan ? '<th>With plan</th>' : ''}</tr></thead><tbody>
      ${row('Federal tax <small>(Form 1040 line 24)</small>', '', (c) => c.tax, 'tx-est-tax')}
      ${E.withheld ? row('Federal withholding', money(E.withheld), () => E.withheld) : ''}
      <tr class="tx-est-sub"><td colspan="${2 + cols.length}">Quarterly estimates</td></tr>
      ${E.quarters.map(qRow).join('')}
      ${future.length ? '' : row(`Balance due ${E.filing}`, '', (c) => c.owe)}
      ${row('Refund', '', (c) => c.refund, 'tx-est-refund')}
    </tbody></table>`;
  return section(`Estimated tax payments · ${E.year}`, `<div class="tx-est-tiles">${tiles.join('')}</div>${table}`, { cls: 'tx-est' });
}

/** Nothing selected yet: each strategy's savings on its own, and the recommended plan one click away. */
function pickHTML(P) {
  const { recPlan, rec } = P;
  const hero = `<section class="tx-hero tx-pick-hero"><div>
      <div class="tx-hero-label">Current tax liability · ${esc(P.a.taxYear.short)}</div>
      <div class="tx-hero-value">${money(recPlan.baseline)}</div>
      <div class="tx-hero-sub">Recommended plan: ${esc(planNames(rec).join(' + '))}</div>
      <button type="button" class="btn btn-sm tx-hero-btn" data-tx-recommended>Use recommended plan</button></div></section>`;
  const list = P.choices.filter((c) => c.ok && c.amount !== null && c.amount > 0.5).sort((x, y) => y.amount - x.amount);
  const body = `<div class="tx-sumlist tx-pick-list"><div class="tx-sum tx-sum-head"><span>Strategy</span><span></span><span class="tx-sum-h">Savings on its own</span><span></span></div>
    ${list.map((c) => `<div class="tx-sum">
      <b class="tx-sum-name">${esc(c.label)}</b>
      <span class="tx-sum-desc">${esc(ONE_LINE[c.id || c.key] || '')}</span>
      <b class="tx-sum-amt">${money(c.amount)}</b>
      <button type="button" class="btn btn-sm tx-add-btn" data-tx-add="${c.key}" aria-label="Add ${esc(c.label)}">+ Add</button></div>`).join('')}</div>`;
  return `${hero}${section('Available strategies', body)}`;
}

// ------------------------------------------------------------------ plan builder (right column)
function builderHTML(P, tips) {
  const { ctx, sel, plan, mode, recPlan } = P;
  const fig = (c) => {
    if (c.on) return c.amount === null ? '' : `<b>${short(c.amount)}</b>`;
    if (!c.ok || c.amount === null) return '';
    if (c.amount > 0.5) return `<b class="inc">+${short(c.amount)}</b>`;
    return (c.hint || c.keep) && c.amount < -0.5 ? `<b class="muted">${short(c.amount)}</b>` : '<b class="muted">no added savings</b>';
  };
  const check = (c) => {
    // A swap (advanced strategy that can't be paired) stays selectable even when it saves less.
    // The owner's benefit plan and a Roth conversion are always selectable: when done, they show their real effect.
    const off = !c.on && !c.keep && (!c.ok || c.amount === null || (c.amount <= 0.5 && !(c.hint && c.amount < -0.5)));
    return `<label class="tx-check${off ? ' is-off' : ''}">
      <input type="checkbox" data-tx-plan="${c.key}"${c.on ? ' checked' : ''}${off ? ' disabled' : ''}>
      <span class="tx-check-box" aria-hidden="true"></span><span class="tx-check-label">${esc(c.label)}${c.hint ? `<small>${esc(c.hint)}</small>` : ''}</span>${fig(c)}</label>`;
  };
  const ded = P.choices.filter((c) => c.group === 'Deductions').map(check);
  const found = P.choices.filter((c) => c.group === 'Foundational').map(check);
  // No Roth amount yet: list it like the owner's benefit plan, at the suggested amount.
  const rothTip = !ctx.avail.roth && tips.find((t) => t.kind === 'roth');
  if (rothTip) found.push(`<label class="tx-check"><input type="checkbox" data-tx-plan="roth" data-tx-roth="${Math.round(rothTip.amount)}">
      <span class="tx-check-box" aria-hidden="true"></span><span class="tx-check-label">${esc(FOUNDATION.roth.label)}<small>Suggested ${short(rothTip.amount)}</small></span><b class="inc">+${short(rothTip.savings)}</b></label>`);
  const adv = P.choices.filter((c) => c.group === 'Advanced').map(check);
  const pairShare = sel.adv.length > 1 ? (P.shares.find((x) => x.key === 'adv') || {}).amount : null;
  const badge = mode === 'recommended' ? '<span class="tx-badge">Recommended</span>' : mode === 'custom' ? '<span class="tx-badge custom">Custom</span>' : '<span class="tx-badge none">Nothing selected</span>';
  const total = mode === 'none'
    ? `<div class="tx-builder-total"><b>$0</b><small>Current liability ${money(recPlan.baseline)}</small></div>`
    : `<div class="tx-builder-total"><b>${money(plan.savings)}</b><small>${money(plan.baseline)} → ${money(plan.liability)}</small></div>`;
  return `<section class="tx-card tx-builder">
    <div class="tx-builder-head"><h3>Select strategies</h3>${badge}</div>
    ${total}
    ${ded.length ? `<div class="tx-bgroup">Deductions</div>${ded.join('')}` : ''}
    ${found.length ? `<div class="tx-bgroup">Foundational</div>${found.join('')}` : ''}
    ${adv.length ? `<div class="tx-bgroup">Advanced${pairShare != null ? ` <span>${esc(labelOfScenario(scenarioFor(sel.adv)))} <b>${short(pairShare)}</b></span>` : ''}</div>${adv.join('')}` : ''}
    <div class="tx-builder-actions">
      ${mode !== 'recommended' && recPlan.savings > 0.5 ? `<button type="button" class="btn btn-sm btn-primary" data-tx-recommended>Use recommended plan</button>` : ''}
      ${mode !== 'none' ? '<button type="button" class="btn btn-sm" data-tx-clear>Clear</button>' : ''}
    </div>
  </section>`;
}

// ------------------------------------------------------------------ growth over time
// One contribution this year (no repeats) and the tax it saves, both invested at the chosen return
// (AML.rate, shared with LEAP; default 7%), drawn as a line with a band 1% either side.
const GROUP_CLS = ['ic-a', 'ic-b', 'ic-c'];
const pctN = (r) => `${Math.round(r * 100)}%`;

/** Return (and, for LEAP, DRO servicing) selects; changes go through setAml and redraw every growth view. */
function rateCtrl({ dro = false, dbYears = 0, dbCur = 1 } = {}) {
  const opt = (list, cur) => list.map((x) => `<option value="${x}"${Math.abs(x - cur) < 1e-9 ? ' selected' : ''}>${pctN(x)}</option>`).join('');
  const yrs = dbYears ? [...new Set([1, 2, 3, 5, 10, 15, 20, 25, 30].filter((n) => n <= dbYears).concat(Math.min(dbCur, dbYears)))].sort((x, y) => x - y) : [];
  return `<div class="tx-aml-ctrl">${dbYears ? `<label>Years contributing <select data-tx-aml="dbYears" aria-label="Years the business contributes">${yrs.map((n) => `<option value="${n}"${n === Math.min(dbCur, dbYears) ? ' selected' : ''}>${n}</option>`).join('')}</select></label>` : ''}<label>Return <select data-tx-aml="rate" aria-label="Annual return">${opt(AML.rates, AML.rate)}</select></label>
    ${dro ? `<label>DRO servicing <select data-tx-aml="dro" aria-label="Taken off the account each year to service the DRO">${opt(AML.dros, AML.dro)}</select></label>` : ''}</div>`;
}

function investBlock({ years, groups, xLabel = null }) {
  const gs = groups.filter((g) => g.amount > 0.5).map((g, i) => ({ ...g, cls: GROUP_CLS[i] }));
  if (!gs.length) return '';
  const rate = AML.rate, lo = Math.max(0, rate - 0.01), hi = rate + 0.01;
  const lab = xLabel || ((t) => (t ? `${t} yrs` : 'Today'));
  const ms = [...new Set([Math.round(years / 2), years])];
  const at = (g, r, t) => g.amount * contributionPath(r, years, g.n || 1)[t];
  const cell = (g, t) => `<td><b>${money(at(g, rate, t))}</b><small>${short(at(g, lo, t))}–${short(at(g, hi, t))}</small></td>`;
  return `<div class="tx-gwrap"><div class="tx-gchart">${investChart({ years, groups: gs, rate, xLabel: lab })}
      <div class="gc-legend">${gs.map((g) => `<span><i class="ic-key ${g.cls}"></i>${esc(g.label)}</span>`).join('')}<span class="ic-note">Line ${pctN(rate)} · band ${Math.round(lo * 100)}–${pctN(hi)}</span></div></div>
    <div class="tx-table-wrap tx-gtable"><table class="tx-compare tx-growth tx-itable"><thead><tr><th></th><th>Today</th>${ms.map((t) => `<th>${esc(lab(t))}</th>`).join('')}</tr></thead><tbody>
      ${gs.map((g) => `<tr><th scope="row"><i class="ic-key ${g.cls}"></i>${esc(g.label)}</th><td><b>${money(g.amount)}</b></td>${ms.map((t) => cell(g, t)).join('')}</tr>`).join('')}
      ${gs.length > 1 ? `<tr class="sub"><th scope="row">Together</th><td><b>${money(gs.reduce((s, g) => s + g.amount, 0))}</b></td>${ms.map((t) => `<td><b>${money(gs.reduce((s, g) => s + at(g, rate, t), 0))}</b></td>`).join('')}</tr>` : ''}
    </tbody></table></div></div>`;
}

const kidsRothOnce = (pay) => Math.min(pay.wage, IRA_LIMIT) * pay.count;

/** The growth views for a plan: [{ id, label, sub, html }]. share(key) = that strategy's tax savings. */
function growthViews(P, fd, share = (k) => { const s = (P.shares || []).find((x) => x.key === k); return s ? s.amount : 0; }) {
  const { a, sel, plan, pay } = P;
  const model = a.model;
  const out = [];
  const age = num(fd.age), retAge = num(fd.retirement_target_age);
  const toRet = age && retAge > age ? Math.max(10, Math.min(30, retAge - age)) : 20;
  const ageLabel = age ? (t) => (t ? `Age ${age + t}` : 'Today') : null;
  const view = (id, label, sub, years, groups, xl = null, ctrl = rateCtrl()) => out.push({ id, label, sub, ctrl, html: investBlock({ years, groups, xLabel: xl }) });
  const custom = (id, label, sub, html, ctrl = '') => out.push({ id, label, sub, html, ctrl, own: true });
  if (sel.db) {
    // Years contributing (Jack, 2026-12-09): the same contribution and tax savings each year for n years.
    const dbCur = dbYearsOf(fd.__tax), c = model.db.contribution, s = share('db'), n = Math.max(1, Math.min(dbCur, toRet));
    const to = age ? ` to age ${age + toRet}` : ` for ${toRet} years`;
    const sub = n > 1
      ? `${money(c)} contributed each year for ${n} years by your business (${money(c * n)} in all, a deductible expense), plus the ${money(s)} a year it saves in tax (${money(s * n)}), all invested${to}.`
      : `${money(c)} contributed once this year by your business (a deductible expense), plus the ${money(s)} it saves in tax, both invested${to}.`;
    view('db', 'Owner\'s benefit plan', sub, toRet,
      [{ label: 'Plan contribution', amount: c, n }, { label: 'Tax savings', amount: s, n }], ageLabel, rateCtrl({ dbYears: toRet, dbCur }));
  }
  const lf = sel.adv.includes('leap') && plan.res && plan.res.situation ? leapFacts(plan.res, a) : null;
  if (lf && lf.acct > 0.5) {
    const g = amlGrowth({ ...lf, savings: share('adv') });
    custom('leap', 'LEAP', g.sub, g.html, rateCtrl({ dro: true }));
  }
  if (sel.roth) {
    view('roth', 'Roth conversion', `${money(model.roth.conversion)} converted once this year and growing tax-free, plus the ${money(share('roth'))} of tax savings.`, 20,
      [{ label: 'Roth account', amount: model.roth.conversion }, { label: 'Tax savings', amount: share('roth') }]);
  }
  if (sel.payroll) {
    view('kids', 'Children\'s Roth IRAs', `${money(Math.min(pay.wage, IRA_LIMIT))} per child put in a Roth IRA once this year, plus the ${money(share('payroll'))} of tax savings.`, 20,
      [{ label: 'Children\'s Roth IRAs', amount: kidsRothOnce(pay) }, { label: 'Tax savings', amount: share('payroll') }]);
  }
  if (plan.savings > 0.5 && P.shares) {
    view('savings', 'Total tax savings', `This year's ${money(plan.savings)} of tax savings, invested once.`, toRet, [{ label: 'Tax savings', amount: plan.savings }], ageLabel);
  }
  return out;
}

function growthSectionHTML(P, fd) {
  const views = growthViews(P, fd);
  if (!views.length) return '';
  const v = views.find((x) => x.id === growthTab) || views[0];
  const tabs = views.length > 1 ? `<div class="tx-gtabs" role="tablist">${views.map((x) => `<button type="button" role="tab" data-tx-gtab="${x.id}" aria-selected="${x.id === v.id}">${esc(x.label)}</button>`).join('')}</div>` : '';
  return section('Growth over time', `${v.ctrl || ''}${v.sub ? `<p class="tx-gsub">${esc(v.sub)}</p>` : ''}${v.html}
`, { cls: 'tx-growth-card', right: tabs });
}

function simplifyWarning(w) {
  if (/Charitable donation came out negative/.test(w)) return 'Charitable portion doesn\'t apply below the 24% bracket.';
  if (/credit is more than/.test(w)) return 'Part of the credit carries forward to future years.';
  if (/over the AGI limit/.test(w)) return 'Part of the gift carries forward to future years.';
  if (/LEAP does not apply/.test(w)) return 'LEAP portion doesn\'t apply: no business income or long-term gains.';
  if (/LEAP business-income K-1 came out negative/.test(w)) return 'LEAP portion doesn\'t apply.';
  return w;
}

export const CARRY_FIELDS = [['charitable', 'Charitable'], ['capitalLoss', 'Capital loss'], ['nol', 'Net operating loss'], ['credit', 'Business credit']];
const bufferText = (b) => +(b * 100).toFixed(2);
const bufferHint = (saved) => `<span data-tx-buffer-hint>${saved.bufferBest ? 'Suggested: furthest ahead after 15 years.' : '<button type="button" class="tx-link" data-tx-optbuffer>Suggested income buffer</button>'}</span>`;
/** Keeps the buffer field current when the plan changes (the optimal buffer moves with it), without redrawing the options. */
function syncBuffer(el, fd) {
  const hint = el.querySelector('[data-tx-buffer-hint]');
  if (!hint) return;
  const saved = fd.__tax || {};
  hint.outerHTML = bufferHint(saved);
  const inp = el.querySelector('[data-tax="incomeBuffer"]');
  if (saved.bufferBest && inp) inp.value = bufferText(incomeBufferOf(saved));
}
function optionsHTML(built, saved, fd, { addScope = 'plan' } = {}) {
  const m = built.model;
  const field = (key, label, value, hint, kind = 'money') => `<label class="tx-field"><span>${esc(label)}</span>
    <span class="tx-input tx-${kind}"><input type="text" inputmode="decimal" data-tax="${key}" ${kind === 'money' ? 'data-money' : ''} value="${esc(value)}" placeholder="0"></span>
    ${hint ? `<small>${hint}</small>` : ''}</label>`;
  const taxDeferred = taxDeferredBalance(fd);
  let html = `<section class="tx-card tx-items tx-items-aside">${lineItemsEditorHTML(saved, { cls: 'tx-li-narrow', addScope })}</section>
    <section class="tx-card tx-options"><h3>Scenario options</h3>`;
  html += field('incomeBuffer', 'Income buffer', bufferText(m.incomeBuffer), bufferHint(saved), 'pct');
  if (built.stateCode === 'CUSTOM') {
    const v = saved.stateRate !== undefined && saved.stateRate !== null ? +(saved.stateRate * 100).toFixed(3) : (built.stateRate ? +(built.stateRate * 100).toFixed(2) : '');
    html += field('stateRate', `${built.stateName} income tax rate`, v, built.stateRateSource === 'intake' ? `Estimated from the ${built.taxYear.basis === 'current' ? 'current' : 'prior'}-year state tax in the intake.` : 'Approximate flat rate on income.', 'pct');
  }
  const dbHint = saved.dbAuto ? 'Set automatically from business income and age. Change it, or enter 0 for none.'
    : m.profile.businessIncome > 0 ? `Foundational strategy. <button type="button" class="tx-link" data-tx-autodb>Use the suggested amount</button>` : 'Funded from business income; none in the intake.';
  html += field('dbContribution', 'Owner\'s benefit plan contribution', commas(m.db.contribution), dbHint);
  html += field('rothConversion', 'Roth conversion', commas(m.roth.conversion), taxDeferred ? `Pre-tax retirement balance in the intake: ${money(taxDeferred)}.` : 'Foundational strategy; can be combined with an advanced strategy.');
  const aug = augustaRule(fd, m, saved);
  const pay = familyPayroll(fd, m, saved);
  const plain = (key, label, value, placeholder, hint, kind = '') => `<label class="tx-field tx-field-sm"><span>${esc(label)}</span>
    <span class="tx-input ${kind}"><input type="text" inputmode="decimal" data-tax="${key}" ${kind === 'tx-money' ? 'data-money' : ''} value="${esc(value)}" placeholder="${esc(placeholder)}"></span>
    ${hint ? `<small>${hint}</small>` : ''}</label>`;
  const set = (k) => saved[k] !== undefined && saved[k] !== null && saved[k] !== '';
  html += `<details class="tx-assume"><summary>Strategy assumptions</summary>`;
  html += `<label class="tx-field tx-field-sm"><span>Planning fee</span><span class="tx-input tx-money"><input type="text" inputmode="decimal" data-tax="planningFee" data-money value="${esc(commas(m.profile.planningFee))}" placeholder="0"></span></label>`;
  if (m.profile.businessIncome > 0) {
    const q = built.qbi;
    html += `<div class="tx-assume-title">QBI deduction</div><label class="tx-field tx-field-sm"><span>Business type</span><span class="tx-input"><select data-tax="qbiType">
      <option value="">Auto: ${esc(QBI_LABEL[q.guessed ? q.type : qbiTreatment({ ...fd, __tax: {} }).type].toLowerCase())}</option>
      ${Object.entries(QBI_LABEL).map(([k, v]) => `<option value="${k}"${saved.qbiType === k ? ' selected' : ''}>${esc(v)}</option>`).join('')}
    </select></span><small>Specified service = health, law, accounting, consulting, financial services, performing arts, athletics.</small></label>`;
    const intakeWages = num(fd.biz_w2_wages);
    html += plain('qbiWages', 'W-2 wages the business pays', saved.qbiWages !== undefined && saved.qbiWages !== null ? commas(saved.qbiWages) : '', intakeWages ? commas(intakeWages) : 'Not entered',
      intakeWages ? 'Blank = the amount in the intake.' : 'All W-2 payroll, including an S corp owner\'s salary. Blank = the wage limit is not applied.', 'tx-money');
  }
  html += `<div class="tx-assume-title">Augusta Rule</div>`;
  html += plain('augustaDays', 'Rental days', set('augustaDays') ? saved.augustaDays : '', String(FOUNDATIONAL_PARAMS.augustaMaxDays), 'Up to 14 a year.');
  html += plain('augustaRate', 'Daily rental rate', set('augustaRate') ? commas(saved.augustaRate) : '', aug.estRate ? commas(aug.estRate) : '0',
    aug.homeValue ? `Blank = estimated at 0.1% of the ${money(aug.homeValue)} home value (max $3,000).` : 'No home value in the intake; enter a rate.', 'tx-money');
  html += `<div class="tx-assume-title">Family Payroll</div>`;
  html += plain('payrollKids', 'Children employed', set('payrollKids') ? saved.payrollKids : '', String(pay.eligibleCount || 0), `Blank = children aged ${FOUNDATIONAL_PARAMS.childMinAge}–${FOUNDATIONAL_PARAMS.childMaxAge} in the intake.`);
  html += plain('payrollWage', 'Wages per child', set('payrollWage') ? commas(saved.payrollWage) : '', commas(pay.stdSingle), `Blank = the ${built.model.year} standard deduction (${money(pay.stdSingle)}).`, 'tx-money');
  for (const s of Object.values(STRATEGIES).filter((x) => x.id !== 'solar')) {
    html += `<div class="tx-assume-title">${esc(s.name)}</div>`;
    for (const p of s.params) {
      if (p.type === 'choice') continue;
      const v = m.params[s.id][p.key];
      html += `<label class="tx-field tx-field-sm"><span>${esc(p.label)}</span><span class="tx-input ${p.type === 'pct' ? 'tx-pct' : ''}"><input type="text" inputmode="decimal" data-tax="param:${s.id}:${p.key}:${p.type}" value="${p.type === 'pct' ? +(v * 100).toFixed(4) : v}"></span></label>`;
    }
    if (s.id === 'leap') html += plain('unwindIncome', `Other income in year ${AML.years}`, num(saved.unwindIncome) ? commas(saved.unwindIncome) : '', '0', '', 'tx-money');
  }
  const cf = saved.carryforwards || {};
  html += `<div class="tx-assume-title">Carryforwards from last year's return</div>`;
  for (const [k, label] of CARRY_FIELDS) html += plain(`cf:${k}`, label, num(cf[k]) ? commas(cf[k]) : '', '0', '', 'tx-money');
  html += `<button type="button" class="tx-link" data-tx-reset>Reset assumptions</button></details></section>`;
  return html;
}

// ------------------------------------------------------------------ Detailed Results page
// Every detail page runs through the plan engine (computePlan) with just that strategy selected (and
// the block's owner's benefit plan / Roth conversion), so the strategy's own line items count and the
// figures match what the strategy adds to a plan on its own.
const relabel = (t) => String(t || '').replace(/defined benefit plan/gi, 'owner\'s benefit plan').replace(/\bDB plan\b/g, 'owner\'s benefit plan');

/** The selection a detail page shows: a strategy (scenario id, or augusta / payroll) in a block. */
export function detailSel(scenario, block = 'base') {
  if (scenario === 'augusta' || scenario === 'payroll') return { ...EMPTY_SEL, adv: [], [scenario]: true };
  return { ...EMPTY_SEL, db: hasDb(block), roth: hasRoth(block), adv: [...(ADV_OF[scenario] || [])] };
}
const selKeys = (sel) => [...['db', 'augusta', 'payroll', 'roth'].filter((k) => sel[k]), ...sel.adv];
const KEY_LABEL = { db: FOUNDATION.db.label, augusta: FOUNDATION.augusta.label, payroll: FOUNDATION.payroll.label, roth: FOUNDATION.roth.label, film: 'Film', charitable: 'Charitable', leap: 'LEAP' };

/** Line-by-line comparison of the no-planning return with the strategy's, from income to total liability. */
function breakdownRows(ctx, plan, pv) {
  const a = ctx.a;
  const none = a.comparison.blocks.base.scenarios.none;
  const res = plan.res;
  const N = none.return, R = res.return, nsit = none.situation, sit = res.situation;
  const ccorp = ctx.entity.kind === 'ccorp';
  const sum = (xs) => xs.reduce((t, x) => t + (+x.amount || 0), 0);
  const out = [];
  const line = (label, before, after, opts = {}) => {
    if (opts.skipZero && Math.abs(before) < 0.5 && Math.abs(after) < 0.5) return;
    const diff = after - before;
    const showDiff = Math.abs(diff) >= 0.5;
    out.push(`<tr class="${opts.cls || ''}"><th scope="row">${esc(label)}${opts.hint ? `<small>${esc(opts.hint)}</small>` : ''}</th>
      <td>${opts.blankBefore ? '' : money(before)}</td><td>${money(after)}</td>
      <td class="${showDiff && opts.good ? (diff < 0 ? 'up' : 'down') : ''}">${showDiff ? `${diff > 0 ? '+' : '−'}${money(Math.abs(diff)).replace('−', '')}` : ''}</td></tr>`);
  };
  const head = (t) => out.push(`<tr class="grp"><th scope="rowgroup" colspan="4">${esc(t)}</th></tr>`);

  head('Income');
  line('W-2 wages', nsit.income.w2, sit.income.w2, { skipZero: true });
  const biz0 = nsit.income.business;
  const adj = [];
  if (!ccorp && plan.rent > 0.5) adj.push(['Less Augusta Rule rent', plan.rent, 'paid to you tax-free (§280A(g))']);
  if (!ccorp && plan.payDeduction > 0.5) adj.push(['Less children\'s wages + employer payroll tax', plan.payDeduction, '']);
  for (const x of sit.businessIncomeAdjustments) adj.push([relabel(x.label), x.amount, '']);
  if (biz0 || adj.length) {
    line('Business income', biz0, biz0);
    for (const [l, v, h] of adj) line(l, 0, -v, { hint: h, blankBefore: true });
    if (adj.length) line('Business income after deductions', nsit.income.business, sit.income.business, { cls: 'sub' });
  }
  line('Short-term capital gains', nsit.income.stcg, sit.income.stcg, { skipZero: true });
  line('Long-term capital gains', nsit.income.ltcg, sit.income.ltcg, { skipZero: true });
  line('Interest', nsit.income.interest, sit.income.interest, { skipZero: true });
  line('Qualified dividends', nsit.income.qualifiedDividends, sit.income.qualifiedDividends, { skipZero: true });
  line('Non-qualified dividends', nsit.income.nonqualifiedDividends, sit.income.nonqualifiedDividends, { skipZero: true });
  const labels = [...new Set([...nsit.otherOrdinaryItems, ...sit.otherOrdinaryItems].map((x) => x.label))];
  for (const l of labels) { const f = (s) => sum(s.otherOrdinaryItems.filter((x) => x.label === l)); line(relabel(l), f(nsit), f(sit), { skipZero: true }); }
  for (const x of sit.businessLosses) line(relabel(x.label), 0, -x.amount, { blankBefore: true });
  for (const x of sit.capitalLosses) line(relabel(x.label), 0, -x.amount, { blankBefore: true, hint: 'offsets capital gains first' });
  line('Deductible half of self-employment tax', -N.halfSe, -R.halfSe, { skipZero: true });
  line('Adjusted gross income', N.agi, R.agi, { cls: 'sub' });

  head('Deductions');
  line('Charitable deduction', N.charitableDeduction, R.charitableDeduction, { skipZero: true, hint: R.gifts > 0.5 ? `${money(R.gifts)} gift at appraised value, within the AGI limit` : '' });
  line('Standard or itemized deduction', N.deduction, R.deduction, { hint: R.usedStandard ? 'standard deduction' : 'itemized' });
  line('Senior deduction', N.seniorDeduction, R.seniorDeduction, { skipZero: true });
  line('QBI deduction', N.qbiDeduction, R.qbiDeduction, { skipZero: true, hint: QBI_LABEL[a.model.profile.qbiType] });
  line('Taxable income', N.taxableIncome, R.taxableIncome, { cls: 'sub' });

  head('Tax');
  line('Federal tax on ordinary income', N.ordinaryTax, R.ordinaryTax, { good: true });
  line('Federal tax on long-term gains & qualified dividends', N.capitalGainsTax, R.capitalGainsTax, { good: true, skipZero: true });
  line('Credits', -N.creditAllowed, -R.creditAllowed, { good: true, skipZero: true });
  line('Alternative minimum tax', N.totals.amt, R.totals.amt, { good: true, skipZero: true });
  line('Net investment income tax', N.totals.niit, R.totals.niit, { good: true, skipZero: true, hint: '3.8% of investment income over the threshold' });
  line('Self-employment tax', N.seTax, R.seTax, { good: true, skipZero: true });
  line('Additional Medicare tax', N.addlMedicare, R.addlMedicare, { good: true, skipZero: true });
  const fed = (r) => r.totals.total - r.totals.state;
  line('Federal tax', fed(N), fed(R), { cls: 'sub', good: true });
  line('State income tax', N.totals.state, R.totals.state, { good: true, hint: R.state && R.state.taxable > 0 ? `on ${money(R.state.taxable)} of state taxable income` : '' });
  line('Total tax', none.rows.totalTax, res.rows.totalTax, { cls: 'sub', good: true });

  const costs = [];
  if (plan.corpSavings > 0.5) costs.push(['Corporate tax saved (C corp)', -plan.corpSavings, '21% of the deductions the corporation takes']);
  if (plan.sel.payroll) {
    const p = ctx.pay;
    costs.push(['Payroll taxes on children\'s wages', p.employerTax + p.employeeTax, 'employer + employee']);
    costs.push(['Children\'s income tax', p.childTax, '']);
  }
  costs.push(['Strategy contribution & Admin Fee', res.rows.contribution, '']);
  costs.push(['Line-item costs', plan.itemCosts, '']);
  costs.push(['Planning fee', res.rows.fee, '']);
  if (costs.some(([, v]) => Math.abs(v) >= 0.5) || pv) head('Costs');
  for (const [l, v, h] of costs) line(l, 0, v, { good: true, skipZero: true, hint: h, blankBefore: true });
  if (pv) line('Tax on future IRA withdrawals (present value)', pv, 0, { good: true, hint: 'avoided by converting' });
  line('Total tax outlay', none.rows.totalOutlay + pv, plan.liability, { cls: 'sub', good: true, hint: 'tax + costs' });
  return out.join('');
}


/**
 * @param handlers { select(scenarioId, block), save(taxInputs) }
 */
export function renderTaxDetail(root, fdIn, _from = {}, handlers) {
  const saved = { ...(fdIn.__tax || {}) };
  const effective = () => withAutoDb({ ...fdIn, __tax: saved });
  // The page shows the plan as selected in the right-hand column (the same selection as the tax plan page).
  root.innerHTML = `<div class="tx-layout"><div class="txd-main"></div><aside class="tx-aside"><div class="txd-builder"></div><div class="txd-options"></div></aside></div>`;
  const mainEl = root.querySelector('.txd-main');
  const builderEl = root.querySelector('.txd-builder'), optionsEl = root.querySelector('.txd-options');
  let addScope = 'plan';

  const draw = () => {
    const fd = effective();
    const a = analyze(fd);
    syncBuffer(optionsEl, fd);
    if (a.income <= 0) {
      builderEl.innerHTML = '';
      mainEl.innerHTML = '<section class="tx-card tx-empty"><h3>No income entered yet</h3><p>Add the client\'s income in the intake to build the tax plan.</p></section>';
      return;
    }
    const P = planFor(fd);
    builderEl.innerHTML = builderHTML(P, suggestions(fd));
    const { model, comparison: cmp } = a;
    const { ctx, sel, plan, aug, pay } = P;
    addScope = sel.adv[0] || selKeys(sel)[0] || 'plan';
    if (P.mode === 'none') {
      mainEl.innerHTML = `<section class="tx-card tx-empty"><h3>No strategies selected</h3><p>Select strategies in the right-hand column to see the details.</p></section>`;
      return;
    }
    const res = plan.res;
    const none = cmp.blocks.base.scenarios.none;
    const pv = sel.roth ? cmp.roth.pvRmdTax : 0;
    const before = none.rows.totalOutlay + pv;
    const savings = plan.savings;
    const label = planNames(sel).join(' + ');
    const warnings = (sel.adv.length ? res.warnings : []).map(simplifyWarning);
    const extras = [aug, pay].filter((x) => x.applies && sel[x.id]);

    // How it's calculated: the Augusta Rule / Family Payroll figures, then the plan's return.
    const extraHow = extras.map((x) => `<h4>${esc(FOUNDATION[x.id].label)}</h4><table class="tx-how">${x.lines.map(([l, c, v]) => `<tr><th>${esc(l)}</th><td>${esc(c)}</td><td>${v < 0 ? '−' : ''}${money(Math.abs(v))}</td></tr>`).join('')}</table>
      <p class="tx-foot">${esc(extraRequirements(x))}</p>`).join('');
    const sizing = res.ledger.sections.filter((s) => /sizing/i.test(s.title))
      .flatMap((s) => s.lines).filter((l) => l.amount !== null && l.label !== 'Defined benefit plan contribution' && l.label !== 'Roth conversion');
    const sizingHTML = sizing.length ? `<table class="tx-how">${sizing.map((l) => `<tr><th>${esc(relabel(l.label))}</th><td>${esc(l.calc || '')}</td><td>${fmtLine(l)}</td></tr>`).join('')}</table>` : '';
    const costs = res.costs.filter((c) => c.kind !== 'retirement' && Math.abs(c.amount) >= 0.5)
      .map((c) => `<tr><th>${esc(relabel(c.label))}</th><td>${esc(c.calc || '')}</td><td>${money(c.amount)}</td></tr>`).join('');
    const itemLines = plan.items.map((d) => `<tr><th>${esc(d.label || ITEM_KIND_LABEL[d.kind])}</th><td>${esc(ITEM_KIND_LABEL[d.kind].toLowerCase())}</td><td>${d.kind === 'cost' ? '−' : ''}${money(d.amount)}</td></tr>`).join('');
    const how = `${extraHow}
      ${sizingHTML ? `<h4>Sizing</h4>${sizingHTML}` : ''}
      ${costs ? `<h4>Contribution</h4><table class="tx-how">${costs}</table>` : ''}
      ${itemLines ? `<h4>Line items</h4><table class="tx-how">${itemLines}</table>` : ''}
      <h4>Tax · ${esc(FILING_LABEL[model.profile.filingStatus].toLowerCase())}, ${model.year} rates</h4><table class="tx-how">${taxLines(res.return)}</table>
      <details class="tx-full"><summary>Full calculation</summary>${fullLedger(res.ledger)}</details>`;

    const visual = (x) => x.id === 'augusta'
      ? `<div class="tx-xvis">${augustaVisual(x)}<p class="tx-gsub">${x.days} of 14 permitted days at ${money(x.rate)} a day${x.rateEstimated ? ` (estimated at 0.1% of the ${money(x.homeValue)} home)` : ''}.</p></div>`
      : `<div class="tx-xvis">${payrollVisual(x)}</div>
         <div class="tx-table-wrap"><table class="tx-compare"><thead><tr><th>Child</th><th>Wages</th><th>Payroll tax</th><th>Federal income tax</th></tr></thead><tbody>
         ${x.perChild.map((c, i) => `<tr><th scope="row">${c.age !== null ? `Age ${c.age}` : `Child ${i + 1}`}</th><td>${money(x.wage)}</td><td>${money(c.fica * 2 + c.futa)}</td><td>${x.wage <= x.stdSingle ? '$0' : '—'}</td></tr>`).join('')}</tbody></table></div>`;

    mainEl.innerHTML = `
      <section class="tx-hero tx-hero-detail">
        <div><div class="tx-hero-label">${esc(label)}</div>
          <div class="tx-hero-value ${savings < 0 ? 'neg' : ''}">${savings < 0 ? '−' : ''}${money(Math.abs(savings)).replace('−', '')}</div>
          <div class="tx-hero-sub">estimated tax savings · ${esc(a.taxYear.short)}</div></div>
        <div class="tx-hero-side"><div><span>Total tax outlay</span><b>${money(before)} → ${money(plan.liability)}</b></div></div>
      </section>
      ${warnings.length ? `<ul class="tx-warnlist">${warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>` : ''}
      ${extras.map((x) => `<section class="tx-card"><h3>How the ${esc(FOUNDATION[x.id].label)} works</h3><p class="tx-gsub">${esc(CLIENT_BLURB[x.id])}</p>${visual(x)}</section>`).join('')}
      <section class="tx-card"><h3>Without vs. with the plan</h3>
        <div class="tx-viz tx-viz-detail">${beforeAfter(before, plan.liability, 'With the plan')}</div>
        <div class="tx-table-wrap"><table class="tx-compare tx-breakdown"><thead><tr><th></th><th>No planning</th><th>With the plan</th><th>Change</th></tr></thead>
        <tbody>${breakdownRows(ctx, plan, pv)}</tbody></table></div>
        <div class="tx-savings-line"><span>Estimated savings</span><b class="${savings < 0 ? 'down' : 'up'}">${money(savings)}</b></div>
      </section>
      ${estimatesHTML(fd, P)}
      ${growthSectionHTML(P, fd)}
      <section class="tx-card"><h3>How it's calculated</h3>${how}</section>`;
  };
  const drawOptions = () => { const f = effective(); optionsEl.innerHTML = optionsHTML(intakeToModel(f), f.__tax || {}, f, { addScope }); showLineItemNotes(optionsEl, f); };
  draw();
  drawOptions();

  const side = asideEvents(saved, effective, optionsEl, { draw, drawOptions, save: () => { if (handlers.save) handlers.save({ ...saved }); } });
  optionsEl.oninput = side.input;
  root.onchange = (e) => {
    if (side.change(e)) return;
    if (e.target.matches('[data-tx-aml]')) { amlChange(e.target, saved, () => { if (handlers.save) handlers.save({ ...saved }); }); draw(); }
  };
  root.onclick = (e) => {
    // no return value: `return false` would cancel checkbox clicks
    const g = e.target.closest('[data-tx-gtab]');
    if (g) { growthTab = g.dataset.txGtab; draw(); return; }
    side.click(e);
  };
}

// ------------------------------------------------------------------ growth over time
// What this year's tax savings grow to if invested at the chosen return (AML.rate) (one-time amounts
// compounded annually), plus the value if the same savings repeat every year. LEAP also keeps part
// of the contribution in an investment account, shown with the savings.
export const futureValue = (amount, rate, years) => amount * Math.pow(1 + rate, years);
export const futureValueOfAnnual = (amount, rate, years) => (rate ? amount * (Math.pow(1 + rate, years) - 1) / rate : amount * years);

function growthHTML(res, opts = {}) {
  const account = Math.max(0, res.rows.investmentAccount || 0) > 0.5 ? res.rows.investmentAccount : 0;
  const savings = Math.max(0, res.savings) > 0.5 ? res.savings : 0;
  if (!account && !savings) return '';
  if (account && opts.a && res.situation) {
    const g = amlGrowth({ ...leapFacts(res, opts.a), savings });
    return `<section class="tx-card tx-growth-card"><div class="tx-card-head"><h3>${esc(opts.title || 'Growth over time')}</h3></div>${g.html}</section>`;
  }
  return growthCard(opts.title || 'Growth over time', `This year's ${money(savings)} of tax savings, invested once.`, investBlock({ years: 20, groups: [{ label: 'Tax savings', amount: savings }] }));
}

// ------------------------------------------------------------------ LEAP: growth, recapture and breakeven
// The Asset Management LLC account grows at the chosen return less the share taken each year to service
// the DRO (default 4%, adjustable up to 10%); the tax savings (already net of the contribution and fees)
// grow at the chosen return. If the client unwinds, every LEAP K-1 loss taken is recaptured (recaptureTax),
// taxed on top of any other income assumed for that year (none unless entered). The chart centres on when the
// invested tax savings alone repay that recapture tax; the account is a bonus on top.
// LEAP is modeled as a 15-year strategy: the chart and the unwind view run 15 years.
export const AML = { years: 15, rate: 0.07, dro: 0.04, rates: [0.04, 0.05, 0.06, 0.07, 0.08, 0.09, 0.1], dros: [0, 0.02, 0.03, 0.04, 0.05, 0.06, 0.07, 0.08, 0.09, 0.1] };
/** Years the business contributes to the Owner's Benefit Plan (saved with the client; 1 = this year only). */
export const dbYearsOf = (saved = {}) => Math.max(1, Math.round(num((saved || {}).dbYears)) || 1);
/** A growth control changed: the return and DRO servicing are for this session; years contributing is saved. */
function amlChange(el, saved, save) {
  if (el.dataset.txAml === 'dbYears') {
    const n = Math.round(+el.value);
    if (n > 1) saved.dbYears = n; else delete saved.dbYears;
    save();
    return;
  }
  setAml(el);
}
function setAml(el) {
  const v = +el.value;
  if (!Number.isFinite(v)) return;
  if (el.dataset.txAml === 'rate') AML.rate = v; else if (el.dataset.txAml === 'dro') AML.dro = v;
}

/**
 * Tax on unwinding LEAP: each part of the K-1 loss comes back taxed like the income it offset (Jack, 2026-12-20):
 * loss that offset business or other ordinary income → ordinary income (regular rates); loss that offset
 * short-term gains → short-term gain (ordinary rates); loss that offset long-term gains → long-term rates.
 * A plain number is taxed as long-term gain. The client is assumed to have no other income in the unwind year
 * (user, 2026-12-21) unless some is entered under Strategy assumptions; the recapture stacks on top of it, and
 * only the tax it adds is counted.
 */
export function recaptureTax(a, gain) {
  const g = typeof gain === 'number' ? { longTerm: gain } : (gain || {});
  const ordinary = Math.max(0, +g.ordinary || 0), shortTerm = Math.max(0, +g.shortTerm || 0), longTerm = Math.max(0, +g.longTerm || 0);
  if (!(ordinary + shortTerm + longTerm > 0.5)) return 0;
  const { filingStatus, state, stateCustom, age, spouseAge } = a.model.profile;
  const s = situationFor({ year: a.model.year, profile: { filingStatus, state, stateCustom, age, spouseAge }, db: {}, roth: {} }, 'base');
  const tax = () => computeReturn(s, normalizeRules(a.model.rules), { ledger: false }).totals.total;
  s.income.otherOrdinary += a.model.unwindIncome || 0;
  const without = a.model.unwindIncome ? tax() : 0;
  s.income.otherOrdinary += ordinary;   // regular income, as the business income it offset (no SE tax, no QBI)
  s.income.stcg += shortTerm;
  s.income.ltcg += longTerm;
  return Math.max(0, tax() - without);
}

/** LEAP's own figures in a result: K-1 losses, contribution + fees, account kept, and the recapture tax. */
export function leapFacts(res, a) {
  const add = (xs) => xs.reduce((t, x) => t + (+x.amount || 0), 0);
  const sit = res.situation;
  const bizK1 = add(sit.businessLosses.filter((x) => x.id === 'leap')), cgK1 = add(sit.capitalLosses.filter((x) => x.id === 'leap-cg'));
  const k1 = bizK1 + cgK1;
  // What the capital-gain K-1 offset, in the return's netting order: long-term gains (after other capital
  // losses), then short-term gains, then up to the yearly limit of ordinary income. Any loss carried forward
  // offset nothing yet; it is counted with long-term (it was sized against long-term gains).
  const otherCap = add(sit.capitalLosses.filter((x) => x.id !== 'leap-cg'));
  const lim = federalTables(sit.year).capitalLossLimit || 3000;
  let left = cgK1;
  const take = (room) => { const v = Math.min(left, Math.max(0, room)); left -= v; return v; };
  const ltRoom = sit.income.ltcg - otherCap;
  const offset = { longTerm: take(ltRoom), shortTerm: 0, ordinary: 0 };
  offset.shortTerm = take(sit.income.stcg + Math.min(0, ltRoom));
  offset.ordinary = take(lim);
  offset.longTerm += left;
  const leapCosts = res.costs.filter((c) => c.strategy === 'leap');
  return {
    k1,
    contribution: add(leapCosts.filter((c) => c.kind === 'contribution')),
    acct: add(leapCosts.filter((c) => c.kind === 'asset')),
    bizK1, cgK1, offset,
    recapture: recaptureTax(a, { ordinary: bizK1 + offset.ordinary, shortTerm: offset.shortTerm, longTerm: offset.longTerm }),
  };
}

/** Where the client stands after unwinding at year t: invested savings + account − recapture tax. */
export const leapAhead = ({ acct, savings, recapture, rate = AML.rate, dro = AML.dro }, t) => savings * Math.pow(1 + rate, t) + acct * Math.pow(1 + rate - dro, t) - recapture;

/** Years until the invested tax savings alone repay the recapture tax (0 = already, null = not within 40 years). */
export function recaptureRepaid({ savings, recapture, rate = AML.rate }) {
  if (!(recapture > 0.5) || savings >= recapture) return 0;
  if (!(savings > 0.5) || !(rate > 0)) return null;
  const t = Math.log(recapture / savings) / Math.log(1 + rate);
  return t <= 40 ? t : null;
}

const yrsText = (be) => (be < 10 ? be.toFixed(1).replace(/\.0$/, '') : String(Math.round(be)));

/**
 * "If you unwind after 15 years", laid out as Jack wrote it (2026-12-19): today (tax saved − contribution &
 * Admin Fee, before the account = gross cash flow savings; − the part of the contribution put in the account,
 * an outflow today = net cash flow, the only money there is to invest), after 15 years (the savings grow and the
 * account comes back net of the DRO servicing interest = value at 15 years) and at unwind
 * (− recapture = ahead).
 */
export function unwindRows({ acct, savings, recapture, contribution }) {
  const { rate, dro, years: T } = AML;
  const savT = savings * Math.pow(1 + rate, T);
  const acctT = acct * Math.pow(1 + rate - dro, T);
  const value = savT + acctT;
  return {
    T, rate, ahead: value - recapture,
    groups: [
      ['Today', [
        { label: 'Tax saved', v: savings + contribution, kind: 'saved' },
        { label: 'Less contribution + Admin Fee (excl. account)', v: -(contribution - acct), kind: 'cost' },
        { label: 'Gross cash flow savings', v: savings + acct, total: true, kind: 'sub' },
        { label: 'Less Asset Management LLC account', v: -acct, kind: 'cost' },
        { label: 'Net cash flow savings', v: savings, total: true, good: true, kind: 'net' },
      ]],
      [`After ${T} years (${pctOf(rate)} growth)`, [
        { label: 'Tax savings grow', v: savT - savings, reach: savT, kind: 'grow' },
        { label: 'Asset Management LLC Account Value', v: acctT, kind: 'acct' },
        { label: `Value at ${T} years`, v: value, total: true, kind: 'sub' },
      ]],
      ['At unwind', [
        { label: 'Recapture tax', v: -recapture, kind: 'recap' },
      ]],
    ],
  };
}
// Jack's lines, each with a bar: steps float from the running total, subtotals start at zero.
function unwindHTML(f) {
  const u = unwindRows(f);
  let cum = 0;
  const pts = [0];
  const groups = u.groups.map(([title, rows]) => [title, rows.filter((x) => x.total || Math.abs(x.v) > 0.5).map((x) => {
    if (x.total) return { ...x, from: 0, to: x.v };
    const from = cum; cum += x.v; pts.push(cum); return { ...x, from, to: cum };
  })]).filter(([, rows]) => rows.some((x) => Math.abs(x.v) > 0.5));
  pts.push(u.ahead);
  const lo = Math.min(0, ...pts), hi = Math.max(1, ...pts), span = hi - lo;
  const pos = (v) => ((v - lo) / span) * 100;
  const bar = (from, to, cls) => `<i class="${cls}" style="left:${pos(Math.min(from, to)).toFixed(2)}%;width:${Math.max(0.4, Math.abs(to - from) / span * 100).toFixed(2)}%"></i>`;
  const amt = (v, total) => `${v < 0 ? '−' : total ? '' : '+'}${money(Math.abs(v))}`;
  const row = (x) => `<div class="uw-row${x.total ? ' uw-total' : ''}${x.good && x.v > 0 ? ' uw-good' : ''}"><span>${esc(x.label)}</span>
    <div class="uw-track">${bar(x.from, x.to, `uw-${x.kind}`)}</div><b class="${x.v < 0 ? 'down' : ''}">${amt(x.v, x.total)}</b><em>${x.reach !== undefined ? `→ ${money(x.reach)}` : ''}</em></div>`;
  const body = groups.map(([title, rows]) => `<div class="uw-group">${esc(title)}</div>${rows.map(row).join('')}`).join('');
  return `<div class="tx-unwind"><h4>If you unwind after ${u.T} years</h4>
    <div class="tx-uw" role="img" aria-label="After unwinding at ${u.T} years: ${u.ahead < 0 ? 'behind by' : 'ahead by'} ${money(Math.abs(u.ahead))}">${body}
      <div class="uw-row uw-end${u.ahead < 0 ? ' uw-behind' : ''}"><span>${u.ahead < 0 ? 'Behind after unwinding' : 'Ahead after unwinding'}</span><div class="uw-track">${bar(0, u.ahead, u.ahead < 0 ? 'uw-recap' : 'uw-net')}</div><b>${u.ahead < 0 ? '−' : ''}${money(Math.abs(u.ahead))}</b><em></em></div>
    </div></div>`;
}

function amlGrowth({ acct, savings, recapture, contribution }) {
  const { rate, dro } = AML;
  savings = Math.max(0, savings || 0);
  const be = recaptureRepaid({ savings, recapture });
  const years = AML.years;
  const yrs = Array.from({ length: years + 1 }, (_, t) => t);
  const accVals = yrs.map((t) => acct * Math.pow(1 + rate - dro, t));
  const savVals = yrs.map((t) => savings * Math.pow(1 + rate, t));
  const totVals = yrs.map((t) => savVals[t] + accVals[t]);
  // The total is always drawn, including when it is already above the recapture tax today.
  const series = [
    { label: 'Total (tax savings + account)', cls: 'ic-c', vals: totVals, kind: 'total' },
    ...(savings > 0.5 ? [{ label: 'Tax savings invested', cls: 'ic-b', vals: savVals }] : []),
    ...(recapture > 0.5 ? [{ label: 'Recapture tax', vals: yrs.map(() => recapture), kind: 'ref' }] : []),
    { label: 'Asset Management LLC account (bonus)', cls: 'ic-a', vals: accVals },
  ];
  const marker = be && be <= years ? { t: be, v: recapture, label: `Recapture repaid · ${yrsText(be)} yrs` } : null;
  const at = years;
  const row = (label, cls, a, b) => `<tr><th scope="row"><i class="ic-key ${cls}"></i>${esc(label)}</th><td>${money(a)}</td><td><b>${money(b)}</b></td></tr>`;
  const table = `<div class="tx-table-wrap tx-gtable"><table class="tx-compare tx-growth tx-itable"><thead><tr><th></th><th>Today</th><th>${at} yrs</th></tr></thead><tbody>
    ${row('Total (tax savings + account)', 'ic-c', totVals[0], totVals[at])}
    ${savings > 0.5 ? row('Tax savings invested', 'ic-b', savVals[0], savVals[at]) : ''}
    ${recapture > 0.5 ? row('Recapture tax', 'lc-key-ref', recapture, recapture) : ''}
    ${row('Asset Management LLC account (bonus)', 'ic-a', accVals[0], accVals[at])}
  </tbody></table></div>`;
  const legend = `<div class="gc-legend">${series.map((x) => `<span><i class="ic-key ${x.kind === 'ref' ? 'lc-key-ref' : x.cls}"></i>${esc(x.label)}</span>`).join('')}</div>`;
  const beNote = recapture > 0.5 ? `<p class="tx-breakeven">${be === null
    ? `The tax savings don't repay the ${money(recapture)} recapture tax within 40 years at ${pctOf(rate)}.`
    : be > years ? `The invested tax savings repay the ${money(recapture)} recapture tax in about ${yrsText(be)} years at ${pctOf(rate)}, after the ${years}-year term.`
    : be === 0 ? `<b>Recapture covered today</b> by the ${money(savings)} of tax savings, plus the ${money(acct)} account.`
    : `<b>Recapture repaid in about ${yrsText(be)} years</b> by the invested tax savings, with the account (${money(accVals[at])} at ${years} years) on top.`}</p>` : '';
  const unwind = recapture > 0.5 ? unwindHTML({ acct, savings, recapture, contribution }) : '';
  return { sub: '', html: `<div class="tx-gwrap tx-leapg"><div class="tx-gchart">${lineChart({ years, series, marker })}${legend}</div>${table}</div>${beNote}${unwind}` };
}
const growthCard = (title, sub, html) => `<section class="tx-card tx-growth-card"><div class="tx-card-head"><h3>${esc(title)}</h3></div><p class="tx-gsub">${esc(sub)}</p>${html}</section>`;

/** A growth view on a detail page (DB plan, Family Payroll) with that strategy's own savings. */
function detailGrowthHTML(id, a, fd, sel, savings, pay = {}) {
  const v = growthViews({ a, sel: { db: false, payroll: false, roth: false, adv: [], ...sel }, plan: { res: { rows: {} }, savings: 0 }, pay }, fd, () => savings).find((x) => x.id === id);
  return v ? growthCard(v.label, v.sub, (id === 'db' ? v.ctrl : '') + v.html) : '';
}

function fmtLine(l) {
  if (typeof l.amount !== 'number') return '';
  return money(l.amount);
}

function taxLines(R) {
  const out = [];
  const L = R.ledger;
  const find = (sec) => L.sections.find((s) => s.title === sec);
  const fed = find('Federal income tax');
  if (fed) {
    const ord = fed.lines.find((l) => l.label === 'Tax on ordinary income');
    if (ord) out.push(['Federal tax on ordinary income', ord.amount ? ord.calc : 'No taxable ordinary income', ord.amount]);
    const cg = fed.lines.find((l) => /^Tax on long-term/.test(l.label));
    if (cg && cg.amount) out.push(['Federal tax on gains & qualified dividends', fed.lines.filter((l) => /on gains/.test(l.label)).map((l) => l.calc).join(' + '), cg.amount]);
  }
  const st = L.sections.find((s) => / income tax$/.test(s.title) && s.title !== 'Federal income tax');
  if (st) { const l = st.lines.find((x) => / tax$/.test(x.label) && x.kind === 'total'); if (l) out.push([l.label, R.state.taxable > 0 ? `${l.calc || ''} of ${money(R.state.taxable)}` : 'No taxable income', l.amount]); }
  return out.map(([a, b, c]) => `<tr><th>${esc(a)}</th><td>${esc(b || '')}</td><td>${c === null ? '' : money(c)}</td></tr>`).join('');
}

const isRate = (l) => /%|rate/i.test(l.label) && Math.abs(l.amount) < 5;

function fullLedger(ledger) {
  return ledger.sections.map((s) => {
    const lines = s.lines.filter((l) => l.kind === 'warn' || (l.amount !== null && Math.abs(l.amount) >= 0.005) || l.kind === 'total');
    if (!lines.length) return '';
    return `<h4>${esc(s.title)}</h4><table class="tx-how">${lines.map((l) => `<tr class="${l.kind || ''}"><th>${esc(l.label)}</th><td>${esc(l.calc || '')}</td><td>${l.amount === null ? '' : isRate(l) ? pct(l.amount) : money(l.amount)}</td></tr>`).join('')}</table>`;
  }).join('');
}

// ------------------------------------------------------------------ Form 1040 drafts
/**
 * Draft Form 1040s for the tax plan page: no planning, and (when strategies are selected) the selected
 * plan. Returns null without income, else { client, year, drafts: [{ id, label, html, lines }], css }.
 */
export function form1040Drafts(fdIn, clientName = '') {
  const fd = withAutoDb(fdIn);
  const a = analyze(fd);
  if (a.income <= 0) return null;
  const P = planFor(fd);
  const name = [fd.fname, fd.lname].filter(Boolean).join(' ') || clientName;
  const info = { name, spouse: fd.spouse_name || '', filingStatus: a.model.profile.filingStatus, year: a.model.year, stateName: a.stateName,
    basis: a.taxYear.basis === 'prior' ? `based on ${a.taxYear.year} income` : '',
    estimates: a.taxYear.basis === 'current' ? EST_FIELDS.reduce((t, k) => t + Math.max(0, num(fd[k])), 0) : 0,
    quarters: a.taxYear.basis === 'current' ? EST_FIELDS.map((k, i) => ({ q: i + 1, amount: Math.max(0, num(fd[k])) })) : [],
    withheld: a.taxYear.basis === 'current' ? Math.max(0, num(fd[WITHHOLDING_FIELD])) : 0 };
  const none = a.comparison.blocks.base.scenarios.none;
  const draft = (id, label, res, i, extra = {}) => ({ id, label, ...extra, html: form1040HTML(res, { ...info, ...i }), email: form1040HTML(res, { ...info, ...i }, { email: true }) });
  // version / sub: the heading each draft gets in the email, so it's clear which one is which.
  // Every 1040 says plainly whether it is with or without planning (title band, tab, email heading).
  const drafts = [{ ...draft('none', 'Without planning', none, { scenario: 'Draft · without planning', title: 'WITHOUT PLANNING' },
    { version: 'Without planning', sub: 'No tax strategies: standard items only.' }), lines: form1040Lines(none).lines }];
  if (P.mode !== 'none' && (P.plan.savings > 0.5 || (fd.__tax || {}).plan)) {
    const names = planNames(P.sel).join(' + ');
    drafts.push({ ...draft('plan', 'With planning', P.plan.res, { scenario: `Draft · with planning: ${names}`, title: `WITH PLANNING: ${names}` },
      { version: 'With planning', sub: `Selected strategies: ${names}.` }), lines: form1040Lines(P.plan.res).lines });
    drafts.push(draft('compare', 'Side by side', [none, P.plan.res], { scenario: `Draft · without planning vs. with planning (${names})`, title: 'SIDE BY SIDE: WITHOUT vs. WITH PLANNING', columns: ['Without planning', 'With planning'] },
      { tab: 'Side by side', version: 'Side by side: without vs. with planning', sub: `With planning = ${names}. The Change column shows each difference.` }));
  }
  return { client: name, year: a.model.year, drafts, summary: planReportHTML(fd, P, a, name), css: FORM1040_CSS, hasPlan: drafts.length > 1, advisorEmail: String(fd.advisor_email || '').trim() };
}

/**
 * The tax plan as a report page (Jack, 2026-12-19): the inputs, line items and options behind it, the
 * selected strategies, each one side by side with the plan, and the LEAP unwind. Inline styles only, so the
 * same HTML prints and goes in an email; it comes before the draft 1040s in both.
 */
export function planReportHTML(fd, P, a, clientName = '') {
  const F = 'font-family:Arial,Helvetica,sans-serif;';
  const p = a.model.profile;
  const date = new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
  const saved = fd.__tax || {};
  const h = (t) => `<tr><td colspan="9" style="${F}padding:14px 0 4px;font-size:11px;font-weight:bold;letter-spacing:.06em;text-transform:uppercase;color:#0f2535;border-bottom:2px solid #0f2535;">${esc(t)}</td></tr>`;
  const td = (v, x = '') => `<td style="${F}padding:4px 6px;font-size:12px;border-bottom:1px solid #ece8e0;color:#1a1a18;${x}">${v}</td>`;
  const num = (v, x = '') => td(v, `text-align:right;white-space:nowrap;${x}`);
  const amt = (v) => (typeof v === 'number' ? money(v) : esc(v));
  const pairs = (list) => list.map(([k, v]) => `<tr>${td(esc(k))}${num(amt(v))}</tr>`).join('');
  const table = (rows, w = 100) => `<table cellpadding="0" cellspacing="0" style="width:${w}%;border-collapse:collapse;margin:0 0 4px;">${rows}</table>`;
  const has = P.mode !== 'none' && (P.plan.savings > 0.5 || saved.plan);
  const plan = P.plan;
  const none = a.comparison.blocks.base.scenarios.none;
  const baseline = has ? plan.baseline : none.rows.totalOutlay;
  const agi = Math.max(1, a.income);

  // Results
  let out = '';
  const head = `<div style="background:#0f2535;color:#fff;padding:12px 14px;${F}"><div style="font-size:10px;letter-spacing:.1em;text-transform:uppercase;opacity:.6;">Pelican Family Office</div>
    <div style="font-size:20px;font-weight:bold;">Tax plan summary</div>
    <div style="font-size:12px;opacity:.8;">${clientName ? `${esc(clientName)} · ` : ''}${esc(a.taxYear.label)} · ${esc(FILING_LABEL[p.filingStatus])} · ${esc(a.stateName)} · ${esc(date)}</div></div>`;
  let rows = h('Results');
  rows += `<tr>${td('Total tax outlay, no planning')}${num(money(baseline))}</tr>`;
  if (has) {
    rows += `<tr>${td('Total tax outlay with the plan')}${num(money(plan.liability))}</tr>`;
    rows += `<tr>${td(`<b>Tax savings</b> (${esc(planNames(P.sel).join(' + '))})`)}${num(`<b>${money(plan.savings)}</b>`, 'color:#1a7a3c;')}</tr>`;
    rows += `<tr>${td('Effective rate')}${num(`${pctOf(baseline / agi)} → ${pctOf(plan.liability / agi)}`)}</tr>`;
  } else rows += `<tr>${td('No strategies selected.', 'color:#888;')}${td('')}</tr>`;

  // Inputs
  rows += h('Inputs');
  rows += pairs(profileFacts(a).filter(([k]) => !['Filing status', 'State', 'Tax year', 'Line-item income'].includes(k)));
  out += table(rows);

  // Line items
  const items = lineItemsOf(saved).filter((d) => num0(d.amount));
  if (items.length) {
    out += table(h('Line items') + items.map((d) => `<tr>${td(esc(d.label || ITEM_KIND_LABEL[d.kind] || d.kind))}${td(esc(ITEM_KIND_LABEL[d.kind] || d.kind), 'color:#666;')}${td(esc(SCOPE_LABEL[d.scope] || d.scope), 'color:#666;')}${num(money(num0(d.amount)))}</tr>`).join(''));
  }

  // Scenario options that were set
  const m = a.model;
  const opts = [];
  if (m.incomeBuffer > 0) opts.push(['Income buffer', pctOf(m.incomeBuffer)]);
  if (a.stateCode === 'CUSTOM' && a.stateRate) opts.push([`${a.stateName} income tax rate`, pctOf(a.stateRate)]);
  if (P.sel.db || num0(saved.dbContribution)) opts.push(["Owner's benefit plan contribution", m.db.contribution]);
  if (P.sel.roth || num0(saved.rothConversion)) opts.push(['Roth conversion', m.roth.conversion]);
  if (num0(m.profile.planningFee)) opts.push(['Planning fee', m.profile.planningFee]);
  if (P.sel.adv.includes('leap') && m.unwindIncome) opts.push([`LEAP: other income in year ${AML.years}`, m.unwindIncome]);
  if (P.sel.augusta) opts.push(['Augusta Rule', `${P.aug.days} days × ${money(P.aug.rate)}`]);
  if (P.sel.payroll) opts.push(['Family Payroll', `${P.pay.count} × ${money(P.pay.wage)}`]);
  for (const id of P.sel.adv) {
    const st = STRATEGIES[id];
    if (!st) continue;
    for (const q of st.params) {
      if (q.type === 'choice') continue;
      const v = m.params[id][q.key];
      opts.push([`${st.name}: ${q.label}`, q.type === 'pct' ? pctOf(v) : String(v)]);
    }
  }
  for (const [k, label] of CARRY_FIELDS) if (num0((saved.carryforwards || {})[k])) opts.push([`Carryforward: ${label}`, num0(saved.carryforwards[k])]);
  if (opts.length) out += table(h('Scenario options') + pairs(opts));

  if (has) {
    // Selected strategies
    const parts = planParts(P);
    out += table(h('Selected strategies') + parts.map((x) => `<tr>${td(x.combined ? `<i>${esc(x.label)} (together)</i>` : esc(x.label))}${td(x.amount ? `${money(x.amount)}${x.detail ? ` <span style="color:#888;">${esc(x.detail)}</span>` : ''}` : '', 'color:#555;')}${num(x.savings === null ? '' : money(x.savings), 'color:#1a7a3c;font-weight:bold;')}</tr>`).join('')
      + `<tr>${td('<b>Total</b>')}${td('')}${num(`<b>${money(plan.savings)}</b>`, 'color:#1a7a3c;')}</tr>`);

    // Side by side
    const c = strategyComparison(P, { min: 1 });
    if (c) {
      const cell = (v, neg, b) => num(Math.abs(v) < 0.5 ? '—' : `${neg && v > 0 ? '−' : ''}${money(v)}`, b ? 'font-weight:bold;' : '');
      const anyRecap = c.cols.some((x) => x.recapture > 0.5), anyAcct = c.cols.some((x) => x.acct > 0.5), anyPlan = c.cols.some((x) => x.inPlan > 0.5);
      const r = (label, f, neg, b) => `<tr>${td(b ? `<b>${esc(label)}</b>` : esc(label))}${c.cols.map((x) => cell(f(x), neg, b)).join('')}</tr>`;
      out += table(h('Strategy comparison') + `<tr>${td('')}${c.cols.map((x) => num(`<b>${esc(x.label)}</b>`, 'color:#0f2535;')).join('')}</tr>`
        + r('Tax saved', (x) => x.taxSaved) + r(anyAcct ? 'Contribution & fees (excl. account)' : 'Contribution & fees', (x) => x.costs - x.acct, true) + r('Gross cash flow savings', (x) => x.gross, false, true)
        + (anyAcct ? r('Asset Management LLC account', (x) => x.acct, true) + r('Net cash flow savings', (x) => x.net, false, true) : '')
        + (anyPlan ? r("Kept in the owner's benefit plan", (x) => x.inPlan) : '')
        + (anyRecap ? r('Recapture tax on unwinding', (x) => x.recapture, true) : '')
        + r(`After ${c.years} years at ${pctOf(c.rate)}`, (x) => x.later, false, true));
    }

    // LEAP: if you unwind
    if (P.sel.adv.includes('leap')) {
      const lf = leapFacts(plan.res, a);
      const share = (P.shares || []).find((x) => x.key === 'adv');
      const savings = P.sel.adv.length === 1 && share ? share.amount : plan.savings;
      if (lf.recapture > 0.5) {
        const u = unwindRows({ ...lf, savings });
        const line = (x) => `<tr>${td(x.total ? `<b>${esc(x.label)}</b>` : esc(x.label), x.good ? 'color:#1a7a3c;' : '')}${num(`${x.total ? '<b>' : ''}${x.v < 0 ? '−' : x.total ? '' : '+'}${money(Math.abs(x.v))}${x.total ? '</b>' : ''}`, x.good ? 'color:#1a7a3c;' : x.v < 0 ? 'color:#4b525b;' : '')}${num(x.reach !== undefined ? `→ ${money(x.reach)}` : '', 'color:#888;')}</tr>`;
        out += table(h(`LEAP: if you unwind after ${u.T} years`) + u.groups.map(([t, list]) => `<tr>${td(esc(t), 'font-size:10px;text-transform:uppercase;letter-spacing:.06em;color:#888;')}${td('')}${td('')}</tr>${list.filter((x) => x.total || Math.abs(x.v) > 0.5).map(line).join('')}`).join('')
          + `<tr>${td(`<b>${u.ahead < 0 ? 'Behind' : 'Ahead'} after unwinding</b>`)}${num(`<b>${u.ahead < 0 ? '−' : ''}${money(Math.abs(u.ahead))}</b>`, `color:${u.ahead < 0 ? '#4b525b' : '#1a7a3c'};`)}${td('')}</tr>`, 80);
      }
    }
  }
  return `<div style="max-width:720px;margin:0 auto 18px;background:#fff;border:1px solid #ddd;${F}">${head}<div style="padding:4px 14px 12px;">${out}</div></div>`;
}
const num0 = (v) => +v || 0;

/** A complete HTML document with the chosen drafts (for printing / PDF and for email). */
export function form1040Document(D, ids = ['none', 'plan', 'compare'], title = '', { summary = true } = {}) {
  const list = D.drafts.filter((d) => ids.includes(d.id));
  const lead = summary && D.summary ? `<div class="tx-report-page">${D.summary}</div>` : '';
  return `<!DOCTYPE html><html><head><meta charset="UTF-8"/><title>${esc(title || `Draft Form 1040 — ${D.client}`)}</title><style>${D.css}
body{margin:16px;background:#fff;-webkit-print-color-adjust:exact;print-color-adjust:exact}@media print{body{margin:0}.f1040,.tx-report-page{page-break-after:always;break-after:page;margin:0 auto}}</style></head><body>${lead}${list.map((d) => d.html).join('')}</body></html>`;
}

/** The drafts as an email body: tables with inline styles only. */
export function form1040EmailDocument(D, ids = ['none', 'plan'], { summary = true } = {}) {
  const list = D.drafts.filter((d) => ids.includes(d.id));
  const lead = summary && D.summary ? D.summary : '';
  const n = list.length;
  const banner = (d, i) => `<table cellpadding="0" cellspacing="0" style="width:100%;max-width:${d.id === 'compare' ? 820 : 680}px;margin:0 auto;border-collapse:collapse;"><tr>
    <td style="background:#0f2535;color:#fff;padding:10px 12px;font:bold 16px Arial,sans-serif;">${n > 1 ? `Draft ${i + 1} of ${n}: ` : ''}${esc(d.version || d.label)}</td></tr>
    ${d.sub ? `<tr><td style="background:#b08d57;color:#fff;padding:5px 12px;font:12px Arial,sans-serif;">${esc(d.sub)}</td></tr>` : ''}</table>`;
  const contents = n > 1 ? `<p style="max-width:680px;margin:0 auto 14px;font:13px Arial,sans-serif;color:#111;">This email has ${n} draft Form 1040s: ${list.map((d, i) => `<b>${i + 1}. ${esc(d.version || d.label)}</b>`).join(' · ')}.</p>` : '';
  return `<div style="background:#f7f4ef;padding:16px;">${lead}${contents}${list.map((d, i) => banner(d, i) + d.email).join('')}</div>`;
}

let draftTab = 'none', draftEmailOpen = false, draftEmailTo = null;
/** The drafts area of the tax page (tabs, side by side, download, email). */
function draftsHTML(D) {
  if (!D) return '';
  if (!D.drafts.some((d) => d.id === draftTab)) draftTab = 'none';
  const cur = D.drafts.find((d) => d.id === draftTab);
  const tabs = D.drafts.map((d) => `<button type="button" data-tx-draft="${d.id}" aria-selected="${d.id === draftTab}">${esc(d.tab || d.label)}</button>`).join('');
  return `<style>${D.css}</style>
    <div class="tx-draftbar">
      <button type="button" class="btn btn-sm" data-tx-view="plan">← Tax plan</button>
      <div class="tx-seg tx-seg-sm">${tabs}</div>
      <div class="tx-draft-actions"><button type="button" class="btn btn-sm" data-tx-draft-print="one">Download PDF</button>
        ${D.hasPlan ? '<button type="button" class="btn btn-sm" data-tx-draft-print="both">Download all three</button>' : ''}
        <button type="button" class="btn btn-sm btn-primary" data-tx-draft-email>Email drafts</button></div></div>
    ${draftEmailOpen ? `<div class="tx-draft-email"><input type="email" data-tx-draft-to placeholder="Email address" value="${esc(draftEmailTo ?? D.advisorEmail ?? '')}" aria-label="Send to">
      <button type="button" class="btn btn-sm btn-primary" data-tx-draft-send>Send</button><span class="tx-draft-status"></span></div>` : ''}
    ${D.hasPlan ? '' : '<p class="tx-gsub">Select strategies to add a draft with the plan.</p>'}
    <div class="tx-draft-sheet">${cur.html}</div>`;
}

// ------------------------------------------------------------------ plan years: what a year planned
/**
 * The strategies in a plan with what each one involves this year (the amount to implement) and its share
 * of the savings: [{ key, label, amount, detail, savings }]. Keys: ded, db, augusta, payroll, roth, film,
 * charitable, leap. Used for "what was implemented" the next year.
 */
export function planParts(P) {
  const { a, sel, plan, aug, pay, shares } = P;
  const shareOf = (k) => { const s = (shares || []).find((x) => x.key === k); return s ? s.amount : 0; };
  const costs = (plan.res && plan.res.costs) || [];
  const costOf = (id, kind) => costs.filter((c) => c.strategy === id && c.kind === kind).reduce((t, c) => t + c.amount, 0);
  const out = [];
  if (sel.ded) out.push({ key: 'ded', label: FOUNDATION.ded.label, amount: (P.ctx.ded || []).reduce((t, d) => t + (+d.amount || 0), 0), detail: 'line items', savings: shareOf('ded') });
  if (sel.db) out.push({ key: 'db', label: FOUNDATION.db.label, amount: a.model.db.contribution, detail: 'contribution', savings: shareOf('db') });
  if (sel.augusta) out.push({ key: 'augusta', label: FOUNDATION.augusta.label, amount: plan.rent, detail: `${aug.days} days × ${money(aug.rate)}`, savings: shareOf('augusta') });
  if (sel.payroll) out.push({ key: 'payroll', label: FOUNDATION.payroll.label, amount: pay.count * pay.wage, detail: `${pay.count} × ${money(pay.wage)}`, savings: shareOf('payroll') });
  const advShare = shareOf('adv');
  for (const id of sel.adv) {
    const part = { key: id, label: ADV_LABEL[id], amount: costOf(id, 'contribution'), detail: 'contribution', savings: sel.adv.length === 1 ? advShare : null };
    if (id === 'leap') {
      part.account = costOf('leap', 'asset');
      const sit = (plan.res && plan.res.situation) || {};
      part.k1 = (sit.businessLosses || []).filter((x) => x.id === 'leap').reduce((t, x) => t + x.amount, 0)
        + (sit.capitalLosses || []).filter((x) => x.id === 'leap-cg').reduce((t, x) => t + x.amount, 0);
    }
    out.push(part);
  }
  if (sel.adv.length > 1) out.push({ key: 'adv', label: labelOfScenario(scenarioFor(sel.adv)), amount: null, savings: advShare, combined: true });
  if (sel.roth) out.push({ key: 'roth', label: FOUNDATION.roth.label, amount: a.model.roth.conversion, detail: 'converted', savings: shareOf('roth') });
  return out;
}

/**
 * A plan year's figures as they stand: plain data (plus the draft 1040s' HTML unless drafts: false). Used for
 * last year's plan beside this one, the Plan years card, and the selection carried into the next year.
 */
export function yearSnapshot(fdIn, clientName = '', { drafts: withDrafts = true } = {}) {
  const fd = withAutoDb(fdIn);
  const a = analyze(fd);
  if (a.income <= 0) return { income: 0, taxYear: a.taxYear, modelYear: a.model.year };
  const P = planFor(fd);
  const D = withDrafts ? form1040Drafts(fdIn, clientName) : null;
  const useRec = P.mode === 'none';
  const pick = useRec ? P.recPlan : P.plan;
  return {
    income: a.income,
    taxYear: a.taxYear, modelYear: a.model.year, estimatedTables: !!a.estimatedTables,
    filingStatus: a.model.profile.filingStatus, stateName: a.stateName,
    mode: P.mode,
    liability: P.plan.baseline,
    plan: useRec ? null : { names: planNames(P.sel), sel: JSON.parse(JSON.stringify(P.sel)), dbYears: dbYearsOf(fd.__tax), savings: P.plan.savings, liability: P.plan.liability, baseline: P.plan.baseline,
      parts: planParts(P), carryforwards: { ...((P.plan.res && P.plan.res.return && P.plan.res.return.carryforwards) || {}) } },
    recommended: { names: planNames(P.rec), savings: P.recPlan.savings },
    shown: { savings: pick.savings, baseline: pick.baseline },
    lineItems: lineItemsOf(fd.__tax || {}).map((d) => ({ kind: d.kind, label: d.label, amount: d.amount, scope: d.scope })),
    leap: P.sel.adv.includes('leap') && P.plan.res ? (({ k1, bizK1, cgK1, contribution, acct, recapture }) => ({ k1, bizK1, cgK1, contribution, acct, recapture }))(leapFacts(P.plan.res, a)) : null,
    // The 1040 drafts: without planning, with planning and the side by side.
    drafts: D ? D.drafts.map((d) => ({ id: d.id, label: d.label, tab: d.tab || '', html: d.html })) : [],
  };
}

/**
 * Strategies carried from earlier plan years (confirmed as implemented on the tax page): LEAP tranches with their Asset
 * Management LLC account today and the K-1 losses taken (what an unwind would recapture), and what was
 * implemented each year. Empty for a client's first year.
 */
export function earlierYearsHTML(fd) {
  const t = fd.__tax || {}, year = planYearOf(fd);
  const tr = (Array.isArray(t.leapTranches) ? t.leapTranches : []).filter((x) => x && x.year < year);
  const hist = (Array.isArray(t.history) ? t.history : []).filter((x) => x && x.year < year);
  if (!tr.length && !hist.length) return '';
  let html = '';
  if (tr.length) {
    const rows = tr.map((x) => `<div class="tx-sum tx-static"><b class="tx-sum-name">${esc(String(x.year))} tranche</b>
        <span class="tx-sum-desc">${money(x.contribution)} contributed${x.k1 ? ` · ${money(x.k1)} K-1 losses` : ''}</span>
        <b class="tx-sum-amt tx-neutral">${money(trancheValue(x, year, AML.rate, AML.dro))}</b><span></span></div>`).join('');
    const acct = tr.reduce((s2, x) => s2 + trancheValue(x, year, AML.rate, AML.dro), 0), k1 = tr.reduce((s2, x) => s2 + (+x.k1 || 0), 0);
    html += section('LEAP from earlier years', `<div class="tx-sumlist">
        <div class="tx-sum tx-sum-head"><span>Tranche</span><span></span><span class="tx-sum-h">Account today</span><span></span></div>${rows}
        ${tr.length > 1 ? `<div class="tx-sum tx-sum-total"><b class="tx-sum-name">Total</b><span class="tx-sum-desc">${k1 ? `${money(k1)} K-1 losses` : ''}</span><b class="tx-sum-amt tx-neutral">${money(acct)}</b><span></span></div>` : ''}</div>`);
  }
  if (hist.length) {
    const years = [...new Set(hist.map((h) => h.year))].sort((a, b) => b - a);
    html += section('Implemented in earlier years', `<div class="tx-sumlist"><div class="tx-sum tx-sum-head"><span>Year</span><span>Strategy</span><span class="tx-sum-h">Amount implemented</span><span></span></div>${years.map((y) => hist.filter((h) => h.year === y).map((h, i) => `<div class="tx-sum tx-static">
        <b class="tx-sum-name">${i ? '' : esc(String(y))}</b><span class="tx-sum-desc">${esc(h.label)}</span><b class="tx-sum-amt tx-neutral">${money(h.amount)}</b><span></span></div>`).join('')).join('')}</div>`);
  }
  return html;
}

/**
 * Every plan year of a client side by side: the tax liability without planning, the planned savings
 * (as calculated now), and the running total.
 * rows: [{ year, liability, savings, names }] (savings null = no plan selected). Shown only
 * when a client has more than one year.
 */
export function planYearsHTML(rows, current) {
  if (!Array.isArray(rows) || rows.length < 2) return '';
  let total = 0;
  const body = rows.map((r) => {
    if (r.savings !== null && r.savings !== undefined) total += r.savings;
    return `<div class="tx-sum tx-static${r.year === current ? ' tx-yr-cur' : ''}"><b class="tx-sum-name">${esc(String(r.year))}</b>
      <span class="tx-sum-desc">${r.liability ? `${money(r.liability)} liability` : 'No income entered'}${r.names && r.names.length ? ` · ${esc(r.names.join(' + '))}` : r.liability ? ' · no strategies selected' : ''}</span>
      <b class="tx-sum-amt">${r.savings === null || r.savings === undefined ? '—' : money(r.savings)}</b><span></span></div>`;
  }).join('');
  return section('Plan years', `<div class="tx-sumlist">
      <div class="tx-sum tx-sum-head"><span>Year</span><span></span><span class="tx-sum-h">Planned savings</span><span></span></div>${body}
      <div class="tx-sum tx-sum-total"><b class="tx-sum-name">Total</b><span class="tx-sum-desc"></span><b class="tx-sum-amt">${money(total)}</b><span></span></div></div>`);
}
