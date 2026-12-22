// v1.22.0: Form 1040 line items, the intake's "Calculate tax" and the strategy comparison.
import { suite } from './harness.js';
import { form1040Lines } from '../src/site/form1040.js';
import { analyze, intakeTaxEstimate, planFor, strategyComparison, form1040Drafts, form1040Document, form1040EmailDocument, unwindRows, leapAhead } from '../src/site/tax-step.js';
import { federalTables } from '../src/tables/federal.js';

const LA = { filing_status: 'Married filing jointly', state: 'Louisiana', age: '50', spouse_age: '50' };
const base = (fd) => analyze(fd).comparison.blocks.base;
const none = (fd) => base(fd).scenarios.none;
const withItems = (items, extra = {}) => ({ ...LA, w2_income: '500000', ...extra, __tax: { deductions: items.map((d) => ({ scope: 'plan', label: '', ...d })) } });

suite('Line items: 1040 income lands on its line and is taxed', (t) => {
  const b0 = base({ ...LA, w2_income: '500000' }).baseline;
  const fd = withItems([{ kind: 'ira', amount: 100000 }, { kind: 'pension', amount: 20000 }]);
  const L = form1040Lines(none(fd)).lines;
  t.equal(L['4a'], 100000, 'IRA distribution on line 4a');
  t.equal(L['4b'], 100000, 'and its taxable amount on 4b');
  t.equal(L['5b'], 20000, 'pension on line 5b');
  t.equal(L['9'], 620000, 'total income includes them');
  t.ok(base(fd).baseline > b0 + 120000 * 0.3, 'tax goes up (no-planning baseline)');
  t.equal(planFor(fd).ctx.ded.length, 0, '1040 items are not a planning part (no "Additional deductions" savings)');
});

suite('Line items: Social Security is 85% taxable at these incomes and not taxed by Louisiana', (t) => {
  const fd = withItems([{ kind: 'ssa', amount: 40000 }]);
  const res = none(fd), L = form1040Lines(res).lines;
  t.equal(L['6a'], 40000, 'benefits on 6a');
  t.close(L['6b'], 34000, 0.01, '85% taxable on 6b');
  const st0 = none({ ...LA, w2_income: '500000' }).return.state.tax;
  t.close(res.return.state.tax, st0, 0.01, 'Louisiana tax unchanged');
  const low = withItems([{ kind: 'ssa', amount: 30000 }], { w2_income: '10000' });
  t.close(form1040Lines(none(low)).lines['6b'], 0, 0.01, 'low income: none taxable');
  t.close(form1040Lines(none(withItems([{ kind: 'ssa', amount: 30000 }], { w2_income: '20000' }))).lines['6b'], 1500, 0.01, 'provisional $35k: half of the excess over $32k');
});

suite('Line items: adjustments, Schedule A and credits', (t) => {
  const fd = withItems([{ kind: 'hsa', amount: 8550 }, { kind: 'sep', amount: 70000 }, { kind: 'studentLoan', amount: 9000 }]);
  const F = form1040Lines(none(fd));
  t.equal(F.schedules.s1['13'], 8550, 'HSA on Schedule 1 line 13');
  t.equal(F.schedules.s1['16'], 70000, 'SEP on line 16');
  t.equal(F.schedules.s1['21'], 2500, 'student loan interest capped at $2,500');
  t.close(F.lines['10'], 81050, 0.01, 'line 10 adds them');
  const it = withItems([{ kind: 'mortgage', amount: 60000 }, { kind: 'charityCash', amount: 20000 }]);
  const A = form1040Lines(none(it)).schedules.a;
  t.ok(A && A['8a'] === 60000, 'mortgage interest on Schedule A 8a');
  t.ok(A['11'] > 15000 && A['12'] === 0, 'cash gifts on line 11 (after the 0.5% floor)');
  const kid = withItems([{ kind: 'childCredit', amount: 4400 }], { w2_income: '300000' });
  t.close(form1040Lines(none(kid)).lines['19'], 4400, 0.01, 'child tax credit on line 19 under $400k');
  const rich = withItems([{ kind: 'childCredit', amount: 4400 }], { w2_income: '600000' });
  t.close(form1040Lines(none(rich)).lines['19'], 0, 0.01, 'phased out at $600k');
  const en = withItems([{ kind: 'energyCredit', amount: 9000 }]);
  t.close(form1040Lines(none(en)).schedules.s3['5a'], 9000, 0.01, 'clean energy credit on Schedule 3 line 5a');
});

suite('Intake: Calculate tax for the prior and current year', (t) => {
  t.ok(!federalTables(2025).estimated && federalTables(2025).standardDeduction.mfj === 31500, '2025 tables loaded (OBBBA standard deduction)');
  const fd = { ...LA, __planYear: 2026, w2_income: '400000', cy_w2_income: '450000' };
  const py = intakeTaxEstimate(fd, 'prior'), cy = intakeTaxEstimate(fd, 'current');
  t.equal(py.year, 2025, 'prior year uses 2025');
  t.equal(cy.year, 2026, 'current year uses 2026');
  t.close(py.state, (400000 - 25000) * 0.03, 1, 'Louisiana 2025: 3% after the $25,000 deduction');
  t.ok(cy.federal > py.federal, 'more income in 2026 → more federal tax');
  t.equal(intakeTaxEstimate({ ...LA, __planYear: 2026, w2_income: '400000' }, 'current'), null, 'no current-year income → null');
  t.equal(intakeTaxEstimate({ ...LA, state: 'Ohio', __planYear: 2026, w2_income: '400000', state_tax_liability: '12000' }, 'prior').state, null, 'unlisted state with no rate: state left alone');
});

suite('Tax plan: strategy comparison, one column per selected strategy', (t) => {
  const fd = { ...LA, business_income: '1500000', lt_cap_gains: '1500000', business_entity: 'S Corporation', __tax: { dbContribution: 200000, plan: { db: true, adv: ['leap', 'charitable'] } } };
  const P = planFor(fd);
  const c = strategyComparison(P);
  t.ok(c && c.cols.length === P.sel.adv.length + (P.sel.db ? 1 : 0) + 1, 'a column per strategy plus the plan');
  const last = c.cols[c.cols.length - 1];
  t.close(last.net, P.plan.savings, 0.01, 'plan column = plan savings');
  for (const x of c.cols) t.close(x.taxSaved - x.costs, x.net, 0.01, `${x.label}: tax saved − contribution & fees = net`);
});

// v1.23.0: the tax plan report before the draft 1040s, and the LEAP unwind in Jack's layout.
suite('Report: plan summary with inputs, line items, comparison and LEAP unwind', (t) => {
  const fd = { ...LA, business_income: '1500000', lt_cap_gains: '1500000', business_entity: 'S Corporation',
    __tax: { dbContribution: 200000, plan: { db: true, adv: ['leap'] }, deductions: [{ kind: 'ira', label: 'Rollover IRA', amount: 90000, scope: 'plan' }] } };
  const D = form1040Drafts(fd, 'Test Client');
  const S = D.summary;
  for (const w of ['Tax plan summary', 'Inputs', 'Business income', 'Line items', 'Rollover IRA', 'Selected strategies', 'Strategy comparison', 'LEAP: if you unwind'])
    t.ok(S.includes(w), `summary shows ${w}`);
  t.ok(/(Ahead|Behind) after unwinding/.test(S), 'summary shows where the client stands after unwinding');
  const doc = form1040Document(D, ['none', 'plan']);
  t.ok(doc.indexOf('Tax plan summary') < doc.indexOf('DO NOT FILE'), 'PDF: summary first, then the drafts');
  const em = form1040EmailDocument(D, ['none', 'plan', 'compare']);
  t.ok(em.startsWith('<div') && em.indexOf('Tax plan summary') < em.indexOf('Draft 1 of 3'), 'email: summary first');
  t.ok(!form1040EmailDocument(D, ['plan'], { summary: false }).includes('Tax plan summary'), 'email part without the summary');
  const f = { acct: 67046, savings: 202656, recapture: 359367, contribution: 201139 };
  const u = unwindRows(f);
  t.close(u.ahead, leapAhead(f, u.T), 0.01, 'unwind statement ahead = leapAhead');
  const today = u.groups[0][1];
  t.close(today[2].v, 202656 + 67046, 0.01, 'gross cash flow savings = before the account');
  t.ok(today[3].v === -67046, 'the account is an outflow today');
  t.close(today[4].v, 202656, 0.01, 'net cash flow = gross − account = the savings there are to invest');
  const steps = u.groups.flatMap(([, rows]) => rows).filter((x) => !x.total).reduce((sum, x) => sum + x.v, 0);
  t.close(steps, u.ahead, 0.01, 'every step adds up to the final figure (the account is counted once)');
  t.ok(!/b80008/.test(S), 'no red in the summary');
});
