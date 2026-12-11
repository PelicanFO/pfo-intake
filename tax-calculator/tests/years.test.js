// Plan years: rolling a client into the next year, and tax tables by year.
import { suite } from './harness.js';
import { rollForward, blankYear, carriedPlan, carryPriorities, nextPlanYear, bumpAgeList, applyOutcomes, suggestedCarryforwards, actualAmount, trancheValue } from '../src/site/years.js';
import { analyze, taxYearOf, planYearOf, ownSelection } from '../src/site/tax-step.js';
import { computeReturn, emptySituation } from '../src/engine/taxReturn.js';
import { ALL_ON } from '../src/engine/rules.js';
import { federalTables, hasOfficialTables } from '../src/tables/federal.js';
import { stateTables } from '../src/tables/states/index.js';

const PREV = {
  fname: 'A', state: 'Louisiana', filing_status: 'Married filing jointly', age: '52', spouse_age: '50', children_ages: '8, 14',
  w2_income: '200,000', business_income: '700,000', federal_tax_liability: '250,000', income_notes: 'Big bonus', projected_income: '1,000,000',
  cy_w2_income: '250,000', cy_business_income: '900,000', cy_lt_cap_gains: '', cy_federal_tax_liability: '300,000', cy_total_income_display: '1150000',
  financial_goals: 'Retire at 60',
  __tax: { selectMode: true, taxYear: 'current', plan: { db: true, adv: ['leap'] }, dbContribution: 200000, rothConversion: 100000,
    incomeBuffer: 0.1, planningFee: 5000, params: { leap: { incomeMultiple: 8 } }, augustaDays: 14, deductions: [{ kind: 'business', label: 'Software', amount: 10000, scope: 'plan' }] },
};

suite('Plan years: roll forward to the next year', (t) => {
  const { answers: a, notes } = rollForward(PREV, { fromYear: 2026, toYear: 2027 });
  t.equal(a.w2_income, '250,000', 'last year\'s current-year W-2 becomes this year\'s prior-year W-2');
  t.equal(a.business_income, '900,000', 'business income shifts');
  t.equal(a.federal_tax_liability, '300,000', 'estimated tax liability shifts');
  t.equal(a.total_income_display, '1150000', 'calculated total shifts');
  t.equal(a.lt_cap_gains, undefined, 'a blank current-year field leaves the prior-year field blank (no stale value)');
  t.ok(!Object.keys(a).some((k) => k.startsWith('cy_')), 'current-year fields start empty');
  t.equal(a.income_notes, undefined, 'single-year notes start empty');
  t.equal(a.projected_income, undefined, 'legacy projected income dropped');
  t.equal(a.age, '53', 'age + 1');
  t.equal(a.spouse_age, '51', 'spouse age + 1');
  t.equal(a.children_ages, '9, 15', 'children\'s ages + 1');
  t.equal(a.financial_goals, 'Retire at 60', 'goals carried');
  t.ok(notes.incomeCarried, 'notes: income carried');
  t.equal(notes.ages.join(), 'age,spouse_age,children_ages', 'notes: ages bumped');
  const x = a.__tax;
  t.equal(x.plan, undefined, 'selection starts fresh');
  t.equal(x.dbContribution, undefined, 'amounts start fresh');
  t.equal(x.selectMode, true, 'new year: advisor selects');
  t.equal(x.taxYear, 'current', 'new year planned on its current-year income');
  t.equal(x.planningFee, 5000, 'fee carried');
  t.equal(x.augustaDays, 14, 'Augusta settings carried');
  t.equal(x.params.leap.incomeMultiple, 8, 'strategy assumptions carried');
  t.equal(x.deductions[0].carried, 2026, 'line items carried and marked with their year');
  t.equal(PREV.__tax.deductions[0].carried, undefined, 'the previous year is not modified');
  t.equal(PREV.age, '52', 'previous answers untouched');
});

suite('Plan years: roll forward edge cases', (t) => {
  const { answers: a, notes } = rollForward({ w2_income: '100', age: 'about 50', children_ages: 'twins, 5', __tax: {} }, { fromYear: 2026, toYear: 2027 });
  t.equal(a.w2_income, undefined, 'no current-year income: prior-year income starts empty (never last year\'s prior year)');
  t.ok(!notes.incomeCarried, 'notes: nothing carried');
  t.equal(a.age, 'about 50', 'non-numeric age left alone');
  t.equal(a.children_ages, 'twins, 5', 'text ages left alone');
  t.equal(notes.kept.join(), 'age,children_ages', 'notes: left for review');
  t.equal(a.__tax.incomeBuffer, 0.1, 'new plans get the 10% buffer when none was set');
  t.equal(rollForward({ __tax: { incomeBuffer: 0 } }, { fromYear: 2026, toYear: 2027 }).answers.__tax.incomeBuffer, 0, 'an explicit buffer carries');
  t.equal(bumpAgeList('3 and 7'), '4 and 8', 'ages with "and"');
  t.equal(bumpAgeList('2.5'), '2.5', 'fractional ages kept');
  t.equal(nextPlanYear([2026], 2026), 2027, 'next year can be started in December');
  t.equal(nextPlanYear([2026, 2027], 2026), null, 'not two years ahead');
  t.equal(nextPlanYear([2025], 2027), 2026, 'one year at a time');
});

suite('Plan years: priorities and action plan carried with new ids', (t) => {
  let n = 0;
  const uid = () => `u${++n}`;
  const row = { items: [{ id: 'p1', text: 'Retire', status: 'critical', notes: 'n' }], ai_items: [{ title: 'Retire' }],
    form_data: { __plan_data: { goals: [{ id: 'g1', text: 'G' }], friction: [], actions: [{ id: 'a1', text: 'A', owner: 'PFO' }], accomplished: [] } } };
  row.items.push({ id: 'p2', text: 'Unmarked', status: null });
  const c = carryPriorities(row, { uid, fromYear: 2026 });
  t.equal(c.items.length, 1, 'unmarked priorities are not carried');
  t.equal(c.items[0].from, 2026, 'carried priority tagged with its year');
  t.equal(c.items[0].since, 2026, 'first on the list in 2026');
  const again = carryPriorities({ items: c.items }, { uid, fromYear: 2027 });
  t.equal(again.items[0].since, 2026, 'starting year kept when carried again');
  t.equal(again.items[0].from, 2027, 'came from 2027');
  t.equal(c.items[0].text, 'Retire', 'item text');
  t.equal(c.items[0].status, 'critical', 'item priority kept');
  t.ok(c.items[0].id !== 'p1' && c.items[0].id.startsWith('p'), 'item gets a new id');
  t.equal(c.plan.actions[0].owner, 'PFO', 'action owner kept');
  t.ok(c.plan.goals[0].id !== 'g1', 'plan item gets a new id');
  t.equal(row.items[0].id, 'p1', 'source row untouched');
  const none = carryPriorities(row, { uid, items: false, plan: false });
  t.equal(none.items.length, 0, 'priorities not carried when unticked');
  t.equal(none.plan, undefined, 'plan not carried when unticked');
});

suite('Tax tables by year: 2027 (Rev. Proc. 2026-35) and estimates', (t) => {
  const T = federalTables(2027);
  t.ok(hasOfficialTables(2027) && !T.estimated, '2027 tables are official');
  t.equal(T.standardDeduction.mfj, 33200, '2027 standard deduction (joint)');
  t.equal(T.ordinaryBrackets.mfj[6][0], 793650, '2027 37% bracket (joint)');
  // Hand calculation, joint, $400,000 wages, 2027: taxable 400,000 − 33,200 = 366,800.
  // 10% × 25,600 = 2,560; 12% × 78,450 = 9,414; 22% × 114,200 = 25,124; 24% × 148,550 = 35,652 → 72,750.
  const s = emptySituation();
  Object.assign(s, { year: 2027, filingStatus: 'mfj', state: 'TX', ages: { taxpayer: 50, spouse: 50 } });
  s.income.w2 = 400000;
  const r = computeReturn(s, ALL_ON, { ledger: false });
  t.close(r.taxableIncome, 366800, 0.01, '2027 taxable income');
  t.close(r.ordinaryTax, 72750, 0.01, '2027 tax on ordinary income');
  const E = federalTables(2028);
  t.ok(E.estimated && !hasOfficialTables(2028), '2028 is an estimate');
  t.equal(E.standardDeduction.mfj, Math.round(33200 * 1.025 / 50) * 50, '2028 estimate indexes the 2027 amount');
  t.equal(E.niit.threshold.mfj, 250000, 'NIIT threshold is not indexed');
  t.equal(E.capitalLossLimit, 3000, 'capital loss limit is not indexed');
  t.equal(federalTables(2029).seniorDeduction.perPerson, 0, 'senior deduction ends after 2028');
  t.equal(federalTables(2030).salt.cap.mfj, 10000, 'SALT cap returns to $10,000 in 2030');
  const la = stateTables('LA', 2027);
  t.ok(la.estimated && la.standardDeduction.mfj > 25750, 'Louisiana 2027 standard deduction estimated');
  t.ok(!stateTables('TX', 2027).estimated, 'no-tax state not flagged as estimated');
});

suite('Plan years: tax plan year', (t) => {
  const base = { filing_status: 'Married filing jointly', state: 'Texas', w2_income: '400,000', cy_w2_income: '450,000', __tax: { taxYear: 'current' } };
  t.equal(analyze(base).model.year, 2026, 'no plan year: 2026 as before');
  t.equal(analyze({ ...base, __planYear: 2025 }).model.year, 2026, 'a first year from 2025 keeps 2026');
  const a = analyze({ ...base, __planYear: 2027 });
  t.equal(a.model.year, 2027, 'a 2027 plan year uses 2027 tables');
  t.equal(a.taxYear.label, '2027 tax year (current year)', '2027 label');
  t.ok(!a.estimatedTables, '2027 federal + Texas: not estimated');
  t.ok(analyze({ ...base, state: 'Louisiana', __planYear: 2027 }).estimatedTables, 'Louisiana 2027: estimated state deduction flagged');
  t.equal(taxYearOf({ ...base, cy_w2_income: '', __planYear: 2027 }).label, 'Prior tax year (2026 income)', 'fallback label uses the plan year');
  t.equal(planYearOf({ __planYear: '2027' }), 2027, 'plan year from a string');
});

suite('Plan years: carryforwards from last year reduce this year\'s tax', (t) => {
  const base = { filing_status: 'Married filing jointly', state: 'Texas', cy_w2_income: '500,000', cy_lt_cap_gains: '20,000', __planYear: 2027, __tax: { taxYear: 'current' } };
  const liab = (cf) => analyze({ ...base, __tax: { ...base.__tax, carryforwards: cf } }).comparison.blocks.base.baseline;
  const none = liab(undefined);
  t.close(liab({ charitable: 0, capitalLoss: 0 }), none, 0.01, 'zero carryforwards change nothing');
  const cap = liab({ capitalLoss: 50000, from: 2026 });
  // $20,000 of gains offset (15% + 3.8% NIIT) and $3,000 against ordinary income at 32%.
  t.close(none - cap, 20000 * 0.188 + 3000 * 0.32, 1, 'capital loss carryover: gains, then $3,000 ordinary');
  const ch = liab({ charitable: 40000 });
  // Itemized: 40,000 − 0.5% × 520,000 AGI floor = 37,400, which beats the 33,200 standard deduction by 4,200 (32%).
  t.close(none - ch, (40000 - 0.005 * 520000 - 33200) * 0.32, 1, 'charitable carryforward: itemized over the standard deduction');
  const nol = analyze({ ...base, __tax: { ...base.__tax, carryforwards: { nol: 1000000 } } });
  const used = -nol.comparison.blocks.base.scenarios.none.situation.otherOrdinaryItems.find((x) => /net operating loss/.test(x.label)).amount;
  t.close(used, 0.8 * (520000 - 33200), 0.01, 'NOL limited to 80% of income less the standard deduction');
  t.ok(liab({ credit: 10000 }) < none, 'credit carryforward lowers tax');
});

suite('Plan years: what was implemented last year shapes the new year', (t) => {
  const parts = [
    { key: 'db', label: "Owner's Benefit Plan", amount: 200000 },
    { key: 'augusta', label: 'Augusta Rule', amount: 40000 },
    { key: 'leap', label: 'LEAP', amount: 100000, account: 60000, k1: 800000 },
    { key: 'roth', label: 'Roth Conversion', amount: 150000 },
  ];
  t.equal(actualAmount(parts[0], undefined), null, 'not answered: nothing assumed');
  const out = { db: { status: 'changed', amount: 180000 }, augusta: { status: 'not' }, leap: { status: 'done' }, roth: { status: 'done' } };
  const tax = applyOutcomes({ selectMode: true }, parts, out, 2026);
  t.ok(!(tax.plan && tax.plan.db), 'OBP implemented but not carried: not selected just for that');
  t.equal(tax.dbContribution, undefined, 'OBP not carried: no contribution set');
  // Carried (Years contributing > 1 last year): "Different amount" sets this year's contribution.
  const carriedTax = applyOutcomes(carriedPlan({ sel: { db: true }, parts, dbYears: 3 }), parts, out, 2026, 'db');
  t.equal(carriedTax.plan.db, true, 'OBP carried: stays selected');
  t.equal(carriedTax.dbContribution, 180000, 'OBP carried: contribution = the actual amount');
  t.equal(tax.plan, undefined, 'answers never select strategies (the advisor picks them)');
  t.equal(tax.leapTranches.length, 1, 'LEAP tranche recorded');
  t.equal(tax.leapTranches[0].account, 60000, 'tranche account');
  t.equal(tax.history.length, 3, 'history lists the implemented strategies only');
  const again = applyOutcomes(tax, parts, { ...out, leap: { status: 'changed', amount: 50000 } }, 2026);
  t.equal(again.leapTranches.length, 1, 're-answering replaces the tranche (no duplicates)');
  t.equal(again.leapTranches[0].account, 30000, 'tranche scaled to the actual contribution');
  t.equal(again.history.filter((h) => h.key === 'leap').length, 1, 'history not duplicated');
  const none = applyOutcomes({ selectMode: true }, parts, {}, 2026);
  t.equal(none.plan, undefined, 'no answers: selection untouched');
  t.equal(suggestedCarryforwards(parts, out, { charitable: 5000 }), null, 'carryforwards suggested only when everything was done as planned');
  const allDone = Object.fromEntries(parts.map((p) => [p.key, { status: 'done' }]));
  t.equal(suggestedCarryforwards(parts, allDone, { charitable: 5000.4, nol: 0 }).charitable, 5000, 'computed carryforward suggested');
  t.close(trancheValue({ year: 2026, account: 100000 }, 2028), 100000 * 1.03 * 1.03, 0.01, 'account grows at 7% less 4% DRO');
  const rolled = rollForward({ __tax: { leapTranches: [{ year: 2026, account: 1 }], history: [{ year: 2026, key: 'db' }] } }, { fromYear: 2027, toYear: 2028 }).answers.__tax;
  t.equal(rolled.leapTranches.length, 1, 'tranches carry into later years');
  t.equal(rolled.history.length, 1, 'history carries into later years');
});

suite('Plan years: answers never override the advisor\'s own choices', (t) => {
  const parts = [{ key: 'db', label: 'OBP', amount: 200000 }, { key: 'augusta', label: 'Augusta', amount: 40000 }, { key: 'leap', label: 'LEAP', amount: 100000, account: 60000, k1: 800000 }];
  // "Different amount" picked but no amount typed yet: nothing is selected or recorded.
  const blank = applyOutcomes({}, parts, { db: { status: 'changed' } }, 2026, 'db');
  t.equal(blank.plan, undefined, 'no amount yet: selection untouched (OBP not selected)');
  t.equal(blank.dbContribution, undefined, 'no amount yet: no $0 contribution');
  t.equal(blank.history, undefined, 'no amount yet: no history row');
  // Advisor already chose Augusta for this year; answering "not implemented" for last year leaves it on.
  const own = applyOutcomes({ plan: { db: false, augusta: true, adv: [] } }, parts, { augusta: { status: 'not' } }, 2026, 'augusta');
  t.equal(own.plan.augusta, true, 'advisor\'s own selection kept');
  // OBP carried from last year, then the advisor types a new contribution; answering LEAP leaves it.
  let tx = applyOutcomes(carriedPlan({ sel: { db: true }, parts, dbYears: 2 }), parts, { db: { status: 'done' } }, 2026, 'db');
  tx = { ...tx, dbContribution: 250000 };
  tx = applyOutcomes(tx, parts, { db: { status: 'done' }, leap: { status: 'done' } }, 2026, 'leap');
  t.equal(tx.dbContribution, 250000, 'a later row\'s answer keeps the advisor\'s contribution');
  t.equal(tx.leapTranches.length, 1, 'LEAP recorded');
  // "Not implemented" removes a carried OBP and the amount carried with it.
  const off = applyOutcomes(carriedPlan({ sel: { db: true }, parts, dbYears: 2 }), parts, { db: { status: 'not' } }, 2026, 'db');
  t.equal(off.plan.db, false, 'not implemented: carried selection removed');
  t.equal(off.dbContribution, undefined, 'not implemented: the carried amount removed');
  const back = applyOutcomes(off, parts, { db: { status: 'changed', amount: 150000 } }, 2026, 'db');
  t.equal(back.plan.db, true, 'changed back to a different amount: carried OBP selected again');
  t.equal(back.dbContribution, 150000, 'changed back: the actual amount');
  // The advisor's own OBP (nothing carried): answers never change or remove its amount.
  const mine = { plan: { db: true, augusta: false, adv: [] }, dbContribution: 80000 };
  const imp = applyOutcomes(mine, parts, { db: { status: 'done' } }, 2026, 'db');
  t.equal(imp.dbContribution, 80000, 'implemented: the advisor\'s own amount kept');
  const not = applyOutcomes(imp, parts, { db: { status: 'not' } }, 2026, 'db');
  t.equal(not.dbContribution, 80000, 'not implemented: the advisor\'s own amount kept');
  t.equal(not.plan.db, true, 'not implemented: the advisor\'s own selection kept');
  // A carried strategy the advisor re-picks is theirs: "Not implemented" leaves it.
  const re = carriedPlan({ sel: { db: true }, parts, dbYears: 3 });
  ownSelection(re, 'db');
  t.equal(applyOutcomes(re, parts, { db: { status: 'not' } }, 2026, 'db').plan.db, true, 're-picked by the advisor: kept');
});

suite('Plan years: tax plan selections carry into the next year', (t) => {
  const parts = [{ key: 'db', amount: 120000 }, { key: 'augusta', amount: 30000 }, { key: 'leap', amount: 90000 }];
  const prev = { age: '50', __tax: { selectMode: true, plan: { db: true, augusta: true, payroll: false, roth: true, adv: ['leap'] }, dbYears: 3, incomeBuffer: 0.1 } };
  const plan = { sel: prev.__tax.plan, parts, dbYears: 3 };
  const tax = rollForward(prev, { fromYear: 2026, toYear: 2027, plan }).answers.__tax;
  t.equal(tax.plan.db, true, 'OBP with years left: selected');
  t.equal(tax.dbContribution, 120000, 'OBP: last year\'s contribution');
  t.equal(tax.dbYears, 2, 'OBP: one year fewer left');
  t.equal(tax.plan.augusta, false, 'Augusta Rule: the advisor picks it each year');
  t.equal(tax.plan.roth, false, 'Roth conversion picked again each year');
  t.equal(tax.plan.adv.length, 0, 'LEAP not carried (new optional tranche)');
  t.equal(tax.outcomeSel.db, true, 'the carried OBP can be turned off by "Not implemented"');
  const last = rollForward(prev, { fromYear: 2026, toYear: 2027, plan: { ...plan, dbYears: 2 } }).answers.__tax;
  t.equal(last.plan.db, true, 'OBP in its last year: selected');
  t.equal(last.dbYears, undefined, 'OBP last year: no years left after it');
  const once = rollForward(prev, { fromYear: 2026, toYear: 2027, plan: { ...plan, dbYears: 1 } }).answers.__tax;
  t.equal(once.plan, undefined, 'OBP for one year only: nothing selected');
  t.equal(once.dbContribution, undefined, 'OBP for one year only: no amount carried');
  const nothing = rollForward(prev, { fromYear: 2026, toYear: 2027, plan: null }).answers.__tax;
  t.equal(nothing.plan, undefined, 'no plan last year: nothing selected');
  t.equal(rollForward({ __tax: { carryforwards: { nol: 5 }, incomeBuffer: 0.1 } }, { fromYear: 2026, toYear: 2027 }).answers.__tax.carryforwards, undefined, 'last year\'s opening carryforwards are not copied (may be used up)');
});

suite('Plan years: a year started blank', (t) => {
  const b = blankYear({ fname: 'A', age: '50', w2_income: '1', nw_real_estate: '5', __tax: { plan: { db: true }, leapTranches: [{ year: 2026 }], selectMode: true } }, { fromYear: 2026, toYear: 2027 }).answers;
  t.equal(b.fname, 'A', 'identity kept');
  t.equal(b.age, '51', 'age moves up');
  t.equal(b.nw_real_estate, undefined, 'other answers blank');
  t.equal(b.__tax.plan, undefined, 'no strategies selected');
  t.equal(b.__tax.leapTranches.length, 1, 'earlier LEAP tranches kept');
  const legacy = blankYear({ fname: 'B', __tax: {} }, { fromYear: 2026, toYear: 2027 }).answers;
  t.equal(legacy.__tax.selectMode, true, 'older client started blank: nothing auto-selected');
});

suite('Plan years: an NOL not used this year carries on', (t) => {
  const a = analyze({ filing_status: 'Married filing jointly', state: 'Texas', cy_w2_income: '200,000', __planYear: 2027, __tax: { taxYear: 'current', carryforwards: { nol: 1000000 } } });
  const used = 0.8 * (200000 - 33200);
  t.close(a.comparison.blocks.base.scenarios.none.return.carryforwards.nol, 1000000 - used, 0.01, 'unused NOL passed to next year');
});
