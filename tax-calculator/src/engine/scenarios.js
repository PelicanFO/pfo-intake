// Scenarios (columns of the comparison) and blocks (No DB / with DB plan / with Roth conversion),
// and the code that runs one scenario: build the client's situation, let each strategy in the
// scenario change it, then compute the return and the cash outlay.

import { computeReturn, emptySituation } from './taxReturn.js';
import { Ledger, money, pct } from './ledger.js';
import { normalizeRules } from './rules.js';
import { bracketTop } from './brackets.js';
import { federalTables } from '../tables/federal.js';
import { STRATEGIES } from '../strategies/index.js';

/** Columns of the comparison. Steps run in order; later strategies see the earlier ones' effects. */
export const SCENARIOS = [
  { id: 'none', label: 'No Planning', steps: [] },
  { id: 'film', label: 'Film', steps: [{ strategy: 'film' }] },
  { id: 'solar', label: 'Solar', steps: [{ strategy: 'solar' }] },
  { id: 'charitable', label: 'Charitable', steps: [{ strategy: 'charitable' }] },
  // As in the workbook: the gift only brings ordinary income down to the top of the 24% bracket,
  // then Solar is sized against what is left.
  { id: 'solarCharitable', label: 'Solar & Charitable', steps: [{ strategy: 'charitable', options: { capToBracket: 0.24 } }, { strategy: 'solar', options: { excelVariant: 'afterCharitable' } }] },
  { id: 'leap', label: 'LEAP', steps: [{ strategy: 'leap' }] },
  { id: 'leapCharitable', label: 'LEAP & Charitable', steps: [{ strategy: 'leap' }, { strategy: 'charitable' }] },
];

export const BLOCKS = [
  { id: 'base', label: 'Strategies', short: 'No DB', description: 'Each strategy on its own, compared with doing nothing.' },
  { id: 'db', label: 'With DB plan', short: 'DB', description: 'Same strategies after a defined benefit plan contribution. The contribution stays the client\'s money, so it is not a cost.' },
  { id: 'roth', label: 'With Roth conversion', short: 'Roth', description: 'Same strategies in a year with a Roth conversion, compared with not converting and paying tax on IRA withdrawals later.' },
  // Not in the workbook: both at once. The DB contribution lowers this year's income, so the conversion is taxed lower.
  { id: 'dbRoth', label: 'With DB plan + Roth conversion', short: 'DB + Roth', description: 'Same strategies with a defined benefit plan contribution and a Roth conversion in the same year, compared with neither (and paying tax on IRA withdrawals later).' },
];

// Form 1040 line items (v1.22.0): facts from the client's return, each placed on its own 1040 line.
// type: income (ordinary income), ssa (Social Security, taxable part worked out below), adjust (Schedule 1
// adjustment, lowers ordinary income), itemized (Schedule A), charity (cash gift, 60%-of-AGI limit),
// credit (line 19 / Schedule 3; childCredit phases out above $400k MFJ / $200k otherwise).
export const RETURN_KINDS = {
  ira: { name: 'IRA distribution (taxable)', type: 'income', line: '4b' },
  pension: { name: 'Pension / annuity (taxable)', type: 'income', line: '5b' },
  ssa: { name: 'Social Security benefits', type: 'ssa', line: '6b' },
  stateRefund: { name: 'Taxable state tax refund', type: 'income', line: 's1-1' },
  alimony: { name: 'Alimony received (pre-2019 divorce)', type: 'income', line: 's1-2a' },
  unemployment: { name: 'Unemployment compensation', type: 'income', line: 's1-7' },
  gambling: { name: 'Gambling winnings', type: 'income', line: 's1-8b' },
  educator: { name: 'Educator expenses', type: 'adjust', line: 's1-11', cap: 300 },
  hsa: { name: 'HSA deduction', type: 'adjust', line: 's1-13' },
  sep: { name: 'SEP / SIMPLE / solo 401(k) contribution', type: 'adjust', line: 's1-16' },
  seHealth: { name: 'Self-employed health insurance', type: 'adjust', line: 's1-17' },
  alimonyPaid: { name: 'Alimony paid (pre-2019 divorce)', type: 'adjust', line: 's1-19a' },
  iraDed: { name: 'Traditional IRA deduction', type: 'adjust', line: 's1-20' },
  studentLoan: { name: 'Student loan interest', type: 'adjust', line: 's1-21', cap: 2500 },
  mortgage: { name: 'Mortgage interest', type: 'itemized', line: 'a-8a' },
  charityCash: { name: 'Charitable gifts (cash)', type: 'charity', line: 'a-11' },
  childCredit: { name: 'Child tax credit', type: 'credit', line: '19', phaseout: true },
  foreignCredit: { name: 'Foreign tax credit', type: 'credit', line: 's3-1' },
  energyCredit: { name: 'Residential clean energy credit', type: 'credit', line: 's3-5a' },
};
const RETURN_NAMES = Object.fromEntries(Object.entries(RETURN_KINDS).map(([k, v]) => [k, v.name]));

const ITEM_KIND_NAME = { ...RETURN_NAMES, w2: 'W-2 income', options: 'Stock option income', bizIncome: 'Business income', stcg: 'Short-term capital gain', ltcg: 'Long-term capital gain', interest: 'Interest', qdiv: 'Qualified dividends', odiv: 'Non-qualified dividends', other: 'Other income', itemized: 'Itemized deduction', capitalLoss: 'Capital loss', credit: 'Tax credit' };

export function scenarioById(id, custom = []) {
  return SCENARIOS.find((s) => s.id === id) || custom.find((s) => s.id === id);
}

/** The client's starting situation for a block, before any strategy. */
export function situationFor(model, blockId) {
  const p = model.profile;
  const s = emptySituation();
  s.year = model.year;
  s.filingStatus = p.filingStatus;
  s.state = p.state;
  s.stateCustom = p.stateCustom || null; // { rate, name } for CUSTOM / NONE
  s.ages = { taxpayer: p.age ?? null, spouse: p.spouseAge ?? null };
  s.income = {
    w2: +p.w2 || 0, business: +p.businessIncome || 0, stcg: +p.stcg || 0, ltcg: +p.ltcg || 0, interest: +p.interest || 0,
    qualifiedDividends: +p.qualifiedDividends || 0, nonqualifiedDividends: +p.nonqualifiedDividends || 0, otherOrdinary: 0,
  };
  if (+p.otherIncome) {
    s.income.otherOrdinary += +p.otherIncome;
    s.otherOrdinaryItems.push({ label: 'Other income (rental, royalties, etc.)', amount: +p.otherIncome });
  }
  // Line items the advisor adds (site: profile.extraItems; extraDeductions before v1.17.2). Income
  // kinds add to the client's income; business deductions are ordinary business expenses (they lower
  // business income, QBI and self-employment earnings); personal deductions lower ordinary income;
  // itemized deductions join Schedule A; capital losses and credits go where the strategies' do.
  const extra = [...(p.extraItems || []), ...(p.extraDeductions || [])];
  const itemized = [];
  let ssa = 0;
  for (const d of extra) {
    const amt = +d.amount || 0;
    if (!(amt > 0)) continue;
    const label = d.label || ITEM_KIND_NAME[d.kind] || 'Line item';
    switch (d.kind) {
      case 'w2': case 'options': s.income.w2 += amt; break;
      case 'bizIncome': s.income.business += amt; break;
      case 'stcg': s.income.stcg += amt; break;
      case 'ltcg': s.income.ltcg += amt; break;
      case 'interest': s.income.interest += amt; break;
      case 'qdiv': s.income.qualifiedDividends += amt; break;
      case 'odiv': s.income.nonqualifiedDividends += amt; break;
      case 'other': s.income.otherOrdinary += amt; s.otherOrdinaryItems.push({ label, amount: amt, calc: 'line item' }); break;
      case 'itemized': itemized.push(amt); break;
      case 'capitalLoss': s.capitalLosses.push({ id: 'item', label, amount: amt, calc: 'line item' }); break;
      case 'credit': s.credits.push({ id: 'item', label, amount: amt, calc: 'line item' }); break;
      case 'business':
        s.income.business -= amt;
        s.businessIncomeAdjustments.push({ label: `Less ${d.label || 'business deduction'}`, amount: amt, calc: 'additional business deduction', expense: true });
        break;
      case 'personal':
        s.income.otherOrdinary -= amt;
        s.otherOrdinaryItems.push({ label: `Less ${d.label || 'personal deduction'}`, amount: -amt, calc: 'additional deduction' });
        break;
      default: {
        const rk = RETURN_KINDS[d.kind];
        if (!rk) break; // costs are paid out, not on the return
        const a = rk.cap ? Math.min(amt, rk.cap) : amt;
        if (rk.type === 'income') { s.income.otherOrdinary += a; s.otherOrdinaryItems.push({ label, amount: a, calc: 'line item', line: rk.line }); }
        else if (rk.type === 'ssa') ssa += a;
        else if (rk.type === 'adjust') { s.income.otherOrdinary -= a; s.otherOrdinaryItems.push({ label: `Less ${label}`, amount: -a, calc: a < amt ? `limited to ${money(rk.cap)}` : 'line item', line: rk.line }); }
        else if (rk.type === 'itemized') { itemized.push(a); s.itemizedItems.push({ label, amount: a, line: rk.line }); }
        else if (rk.type === 'charity') s.charitable.push({ id: 'item', cash: true, label, amount: a, limitPct: 0.6, calc: 'line item (cash gift)', source: 'IRC §170(b)(1)(G)' });
        else if (rk.type === 'credit') s.credits.push({ id: 'item', label, amount: a, calc: 'line item', line: rk.line, phaseout: !!rk.phaseout });
        break;
      }
    }
  }
  // Social Security: up to 85% is taxable, by provisional income (IRC §86). Worked out from the client's
  // income before planning; for clients at these income levels it is 85% either way.
  if (ssa > 0) {
    const inc = s.income;
    const other = inc.w2 + inc.business + inc.stcg + inc.ltcg + inc.interest + inc.qualifiedDividends + inc.nonqualifiedDividends + inc.otherOrdinary;
    const [b1, b2] = p.filingStatus === 'mfj' ? [32000, 44000] : p.filingStatus === 'mfs' ? [0, 0] : [25000, 34000];
    const prov = other + ssa / 2;
    const taxable = prov <= b1 ? 0 : prov <= b2 ? Math.min(ssa / 2, (prov - b1) / 2) : Math.min(0.85 * ssa, 0.85 * (prov - b2) + Math.min(ssa / 2, (b2 - b1) / 2));
    s.income.otherOrdinary += taxable;
    s.otherOrdinaryItems.push({ label: 'Social Security benefits (taxable part)', amount: taxable, gross: ssa, line: '6b', calc: `of ${money(ssa)} received`, source: 'IRC §86' });
    s.stateExempt += taxable; // states here don't tax Social Security
  }
  // Carryforwards from last year's return (plan years): each reduces this year's tax the way the item that
  // created it did. A charitable carryforward joins the gifts after this year's (same 50% limit as the site's
  // gift, within the 60% overall room); a capital-loss carryover nets against gains, then $3,000 of ordinary
  // income; a business-credit carryforward joins the credits (same limit); a net operating loss is deducted
  // up to 80% of taxable income (estimated here as income less the standard deduction).
  const cf = p.carryforwards || {};
  const cfFrom = cf.from ? ` from ${cf.from}` : '';
  if (+cf.charitable > 0) s.charitable.push({ id: 'carry', carry: true, label: `Charitable carryforward${cfFrom}`, amount: +cf.charitable, limitPct: 0.5, calc: 'carried forward', source: 'IRC §170(d)' });
  if (+cf.capitalLoss > 0) s.capitalLosses.push({ id: 'carry', label: `Capital loss carryover${cfFrom}`, amount: +cf.capitalLoss, calc: 'carried forward', source: 'IRC §1212(b)' });
  if (+cf.credit > 0) s.credits.push({ id: 'carry', label: `Business credit carryforward${cfFrom}`, amount: +cf.credit, calc: 'carried forward' });
  if (+cf.nol > 0) {
    const T = federalTables(model.year);
    const inc = s.income;
    const gross = inc.w2 + inc.business + inc.stcg + inc.ltcg + inc.interest + inc.qualifiedDividends + inc.nonqualifiedDividends + inc.otherOrdinary;
    const cap = Math.max(0, 0.8 * (gross - T.standardDeduction[s.filingStatus]));
    const used = Math.min(+cf.nol, cap);
    s.nolUnused = +cf.nol - used;   // carried on to next year
    if (used > 0) {
      s.income.otherOrdinary -= used;
      s.otherOrdinaryItems.push({ label: `Less net operating loss carryforward${cfFrom}`, amount: -used, calc: used < +cf.nol ? `limited to 80% of taxable income (of ${Math.round(+cf.nol).toLocaleString('en-US')} available)` : 'carried forward' });
    }
  }
  s.propertyTax = +p.propertyTax || 0;
  s.otherItemized = (+p.otherItemized || 0) + itemized.reduce((t, x) => t + x, 0);
  s.businessType = p.businessType || 'passthrough';
  s.qbiType = p.qbiType || 'sstb';
  s.qbiWages = p.qbiWages ?? null;
  s.qbiUbia = +p.qbiUbia || 0;
  if (blockId === 'db' || blockId === 'dbRoth') {
    const c = +model.db.contribution || 0;
    s.income.business -= c;
    s.businessIncomeAdjustments.push({ label: 'Less defined benefit plan contribution', amount: c, calc: 'reduces business income (spreadsheet: DB comparison!C2)' });
  }
  if (blockId === 'roth' || blockId === 'dbRoth') {
    const c = +model.roth.conversion || 0;
    s.income.otherOrdinary += c;
    s.otherOrdinaryItems.push({ label: 'Roth conversion', amount: c });
  }
  return s;
}

export class ScenarioContext {
  constructor(sit, rules, log) {
    this.sit = sit;
    this.rules = rules;
    this.log = log;
    this.costs = [];
    this.warnings = [];
    this.lastSizing = '';
    this.T = federalTables(sit.year);
  }
  evaluate() { return computeReturn(this.sit, this.rules, { ledger: false }); }
  evaluateWith(mutate) {
    const s = JSON.parse(JSON.stringify(this.sit));
    mutate(s);
    return computeReturn(s, this.rules, { ledger: false });
  }
  /** Federal income tax that a general business credit could offset in this return. */
  creditCapacity(r) {
    const income = r.regularTax + r.amt;
    if (!this.rules.creditLimit) return income;
    const g = this.T.generalBusinessCredit;
    return Math.max(0, income - g.pct * Math.max(0, r.regularTax - g.floor));
  }
  bracketTop(rate) { return bracketTop(this.T.ordinaryBrackets[this.sit.filingStatus], rate); }
  warn(msg) { this.warnings.push(msg); this.log.note(msg, 'warn'); }
  clamp(v, what) {
    if (v < 0 && this.rules.clampNegative) {
      this.warn(`${what} came out negative (${money(v)}); set to $0 because the strategy does not apply.`);
      return 0;
    }
    if (v < 0) this.log.note(`${what} is negative (${money(v)}), which increases taxable income (spreadsheet behavior).`, 'warn');
    return v;
  }
  /**
   * Resolve a sizing input: a number (manual), { fillToBracket: rate } (bring taxable income down to
   * the top of that bracket), or null (the strategy's default rule).
   */
  size(spec, { what, auto, current, noFill, cap = null }) {
    let amount, how;
    if (typeof spec === 'number') { amount = spec; how = 'manual input'; }
    else if (spec && spec.fillToBracket && !noFill) {
      const top = this.bracketTop(spec.fillToBracket);
      amount = current.taxableIncome - top;
      how = `taxable income ${money(current.taxableIncome)} − ${money(top)} (top of the ${pct(spec.fillToBracket, 0)} bracket)`;
    } else [amount, how] = auto();
    // Income buffer: a share of the income is left un-offset, in case the client's actual income comes
    // in lower (manual amounts are used as entered).
    if (typeof spec !== 'number' && this.buffer > 0 && amount > 0) {
      amount *= 1 - this.buffer;
      how = `${how}, less the ${pct(this.buffer, 0)} income buffer`;
    }
    if (typeof spec !== 'number' && cap !== null && amount > cap) {
      amount = cap;
      how = `${money(cap)} most usable this year (business loss limit)`;
    }
    amount = this.clamp(amount, what);
    this.lastSizing = how;
    this.log.line(what, amount, { calc: how, kind: 'input' });
    return amount;
  }
  /** The most strategy loss usable this year under the excess business loss limit (null when the limit is off). */
  usableLoss() {
    if (!this.rules.excessBusinessLoss) return null;
    const biz = this.sit.income.business, used = this.sit.businessLosses.reduce((s, x) => s + x.amount, 0);
    return Math.max(0, biz + this.T.excessBusinessLoss[this.sit.filingStatus] - used);
  }
  addBusinessLoss(x) { this.sit.businessLosses.push(x); }
  addCapitalLoss(x) { this.sit.capitalLosses.push(x); }
  addCharitable(x) { this.sit.charitable.push(x); }
  addCredit(x) { this.sit.credits.push(x); }
  addCost(c) { this.costs.push(c); }
}

/** Run one scenario in one block. Returns the return, the costs and the audit ledger. */
export function runScenario(model, blockId, scenario) {
  const rules = normalizeRules(model.rules);
  const sit = situationFor(model, blockId);
  const log = new Ledger(`${scenario.label} — ${BLOCKS.find((b) => b.id === blockId)?.label || blockId}`);
  const ctx = new ScenarioContext(sit, rules, log);
  ctx.buffer = Math.min(0.9, Math.max(0, +model.incomeBuffer || 0));
  log.section('Strategy sizing', scenario.steps.length ? scenario.steps.map((s) => STRATEGIES[s.strategy].name).join(' → ') : 'No strategies');
  if (blockId === 'db' || blockId === 'dbRoth') log.line('Defined benefit plan contribution', +model.db.contribution || 0, { kind: 'input', excel: 'DB comparison!C2' });
  if (blockId === 'roth' || blockId === 'dbRoth') log.line('Roth conversion', +model.roth.conversion || 0, { kind: 'input', excel: 'Roth comparison!C2' });
  for (const step of scenario.steps) {
    const strat = STRATEGIES[step.strategy];
    const params = { ...Object.fromEntries(strat.params.map((p) => [p.key, p.default])), ...(model.params?.[strat.id] || {}) };
    const sizing = model.sizing?.[blockId]?.[scenario.id]?.[strat.id] || {};
    strat.apply(ctx, params, sizing, step.options || {});
  }
  // The planning fee applies to every planned scenario (the spreadsheet charges it in the DB and
  // Roth "no planning" columns too, but not in the base No Planning column).
  const fee = +model.profile.planningFee || 0;
  if (fee && !(blockId === 'base' && scenario.id === 'none')) ctx.addCost({ kind: 'fee', label: 'Planning fee', amount: fee, excel: 'Strategy comparison!C12' });
  if (blockId === 'db' && +model.db.contribution) ctx.addCost({ kind: 'retirement', label: 'DB plan contribution (stays in the plan)', amount: +model.db.contribution });

  const r = computeReturn(sit, rules, { ledger: true });
  const cf = r.carryforwards;
  if (cf.credit > 1) ctx.warnings.push(`${money(cf.credit)} of credit is more than this year's tax can absorb. It carries back 1 year / forward 20 and is not counted in these savings.`);
  if (cf.nol > 1) ctx.warnings.push(`${money(cf.nol)} of strategy losses exceed the excess business loss limit. It becomes a net operating loss carryforward and is not counted in these savings.`);
  if (cf.charitable > 1) ctx.warnings.push(`${money(cf.charitable)} of the donation is over the AGI limit. It carries forward up to 5 years and is not counted in these savings.`);
  if (cf.capitalLoss > 1) ctx.warnings.push(`${money(cf.capitalLoss)} of capital loss carries forward to future years and is not counted in these savings.`);
  const costOf = (k) => ctx.costs.filter((c) => c.kind === k).reduce((s, c) => s + c.amount, 0);
  const rows = {
    fedOrdinary: r.totals.fedOrdinary,
    fedLtcg: r.totals.fedLtcg,
    amt: r.totals.amt,
    niit: r.totals.niit,
    payroll: r.totals.payroll,
    state: r.totals.state,
    totalTax: r.totals.total,
    contribution: costOf('contribution'),
    fee: costOf('fee'),
    investmentAccount: costOf('asset'),
    retirementContribution: costOf('retirement'),
    creditCarryforward: r.carryforwards.credit,
    nolCarryforward: r.carryforwards.nol,
    charitableCarryforward: r.carryforwards.charitable,
  };
  rows.totalOutlay = rows.totalTax + rows.contribution + rows.fee;

  const costLedger = new Ledger();
  costLedger.section('Cash outlay');
  costLedger.line('Total tax', rows.totalTax);
  for (const c of ctx.costs) {
    costLedger.line(c.label, c.amount, { calc: c.calc, excel: c.excel, kind: c.kind === 'asset' || c.kind === 'retirement' ? 'info' : 'calc' });
  }
  costLedger.line('Total cash outlay (tax + contributions + fees)', rows.totalOutlay, { kind: 'total', calc: 'investment-account and plan balances stay with the client and are not counted' });

  const ledger = new Ledger(log.title);
  ledger.append(log);
  ledger.append(r.ledger);
  ledger.append(costLedger);
  return { blockId, scenarioId: scenario.id, label: scenario.label, return: r, costs: ctx.costs, warnings: ctx.warnings, rows, ledger, situation: sit };
}
