// The combined tax plan (src/site/plan.js): strategies computed together.
import { suite } from './harness.js';
import { analyze, planFor, withAutoDb, optimalBuffer, aheadAtBuffer, foundationResult, taxSummary, recaptureRepaid, leapAhead, leapFacts, recaptureTax, detailSel, taxYearOf, intakeToModel , AML, form1040Drafts, form1040Document, form1040EmailDocument } from '../src/site/tax-step.js';
import { rollForward } from '../src/site/years.js';
import { form1040Lines } from '../src/site/form1040.js';
import { computePlan, normalize, planSteps, attribution, prune, marginal, scenarioFor, ADV_ORDER } from '../src/site/plan.js';

const client = (extra = {}) => withAutoDb({
  filing_status: 'Married filing jointly', state: 'Louisiana', age: '52', w2_income: '150000', business_income: '850000', lt_cap_gains: '120000',
  has_business: 'Yes', business_entity: 'S-Corp', business_employees: '12', nw_view: 'simple', nw_real_estate: '1500000',
  children: 'Yes', children_count: '3', children_ages: '9, 14, 17', nw_tax_deferred: '900000', retirement_target_age: '62', ...extra,
});
const none = { db: false, augusta: false, payroll: false, roth: false, adv: [] };

suite('Plan: one strategy equals the strategy on its own', (t) => {
  const fd = client();
  const P = planFor(fd);
  t.close(computePlan(P.ctx, { ...none, augusta: true }).savings, P.aug.savings, 0.01, 'Augusta Rule alone');
  t.close(computePlan(P.ctx, { ...none, payroll: true }).savings, P.pay.savings, 0.01, 'Family Payroll alone');
  const db = foundationResult(analyze(fd).comparison, analyze(fd).model, 'db');
  t.close(computePlan(P.ctx, { ...none, db: true }).savings, db.savings, 0.01, 'DB plan alone');
  const leap = P.rows.find((r) => r.id === 'leap');
  t.close(computePlan(P.ctx, { ...none, adv: ['leap'] }).savings, leap.savings, 0.01, 'LEAP alone');
  t.close(computePlan(P.ctx, none).savings, 0, 0.01, 'empty plan saves nothing');
});

suite('Plan: strategies computed together', (t) => {
  const P = planFor(client());
  const all = { db: true, augusta: true, payroll: true, roth: false, adv: ['leap'] };
  const p = computePlan(P.ctx, all);
  const parts = [{ ...none, db: true }, { ...none, augusta: true }, { ...none, payroll: true }, { ...none, adv: ['leap'] }].map((s) => computePlan(P.ctx, s).savings);
  t.ok(p.savings > Math.max(...parts), `together (${Math.round(p.savings)}) beats any one (${Math.round(Math.max(...parts))})`);
  t.ok(p.savings < parts.reduce((s, x) => s + x, 0), 'together is less than the simple sum (no double counting)');
  const steps = planSteps(P.ctx, all, (id) => id);
  t.close(steps.reduce((s, x) => s + x.amount, 0), p.savings, 0.01, 'waterfall steps add up to the plan savings');
  t.equal(steps.map((s) => s.key).join(','), 'db,augusta,payroll,adv', 'steps in plan order');
  t.close(p.businessIncomeLeft, 850000 - p.rent - p.payDeduction, 0.01, 'rent and wages come out of business income first');
  t.ok(P.recPlan.savings >= p.savings - 0.01, 'recommended plan saves at least as much as the full manual mix');
});

suite('Plan: permitted combinations', (t) => {
  const P = planFor(client());
  t.equal(normalize(P.ctx, { roth: true, adv: [] }).roth, false, 'a Roth conversion needs an advanced strategy');
  t.equal(normalize(P.ctx, { adv: ['film', 'leap'] }).adv.length, 0, 'Film & LEAP is not a permitted pair');
  const open = { ...P.ctx, advAvail: ADV_ORDER, setOk: (adv) => scenarioFor(adv) !== null }; // every strategy available
  t.equal(normalize(open, { adv: ['charitable', 'leap'] }).adv.join(','), 'leap,charitable', 'LEAP & Charitable is permitted');
  const c = planFor(client({ business_entity: 'C-Corp', biz_net_profit: '850000' }));
  const aug = computePlan(c.ctx, { ...none, augusta: true });
  t.close(aug.savings, aug.rent * 0.21, 0.01, 'C corp: Augusta rent deducted at 21% by the corporation');
  const noKids = planFor(client({ children: 'No', children_count: '', children_ages: '' }));
  t.equal(noKids.ctx.avail.payroll, false, 'no children: Family Payroll not offered');
  t.equal(noKids.sel.payroll, false, 'and not in the plan');
  const custom = planFor(client({ __tax: { ...client().__tax, plan: { db: true, augusta: false, payroll: true, adv: ['film'] } } }));
  t.ok(custom.custom && !custom.sel.augusta && custom.sel.adv[0] === 'film' || !custom.ctx.advAvail.includes('film'), 'a saved custom selection is used');
});

suite('Plan: fair shares and nothing that hurts', (t) => {
  const P = planFor(client());
  const all = { db: true, augusta: true, payroll: true, roth: false, adv: ['leap'] };
  const sh = attribution(P.ctx, all);
  t.close(sh.reduce((s, x) => s + x.amount, 0), computePlan(P.ctx, all).savings, 0.01, 'shares add up to the plan savings');
  t.ok(sh.every((x, i) => i === 0 || sh[i - 1].amount >= x.amount), 'largest share first');
  const leap = sh.find((x) => x.key === 'adv').amount;
  const seq = planSteps(P.ctx, all, (id) => id).find((x) => x.key === 'adv').amount;
  t.ok(leap > seq, `LEAP's share (${Math.round(leap)}) isn't penalized for coming last (${Math.round(seq)})`);
  const R = planFor(client({ __tax: { ...client().__tax, plan: P.rec } }));
  t.ok(R.shares.length > 0 && R.shares.every((x) => x.amount > 0), 'every strategy in the recommended plan has a positive share');
  const rp = planFor(client({ __tax: { ...client().__tax, rothConversion: 900000, plan: { db: true, augusta: true, payroll: true, roth: true, adv: ['leap'] } } }));
  t.ok(rp.shares.every((x) => x.amount > 0), `with a Roth conversion every share is positive (${rp.shares.map((x) => x.key + ' ' + Math.round(x.amount)).join(', ')})`);
  const withRoth = client({ __tax: { ...client().__tax, rothConversion: 900000, plan: { db: true, roth: true, adv: [] } } });
  const wr = planFor(withRoth);
  t.ok(wr.sel.roth && wr.sel.db, 'a selected Roth conversion (and owner\'s benefit plan) stays in the plan, even on its own');
  t.ok(wr.shares.some((x) => x.key === 'roth'), `the Roth conversion shows with its real effect (${Math.round((wr.shares.find((x) => x.key === 'roth') || {}).amount || 0)})`);
  t.ok(!(wr.rec.roth && !wr.rec.adv.length), 'the recommendation never has a Roth conversion without an advanced strategy');
  t.ok(wr.choices.find((c) => c.key === 'roth').ok && wr.choices.find((c) => c.key === 'roth').keep, 'Roth conversion is selectable like the owner\'s benefit plan');
  const p2 = prune(P.ctx, all);
  t.ok(['db', 'augusta', 'payroll', 'adv'].every((k) => !(k === 'adv' ? p2.adv.length : p2[k]) || marginal(P.ctx, p2, k) > 0.5), 'pruned plan: every part lowers the liability');
});

suite('Plan: family payroll wages count toward the QBI wage limit', (t) => {
  // Wage limit binding: $850k S corp income, $100k business W-2 wages entered.
  const fd = client({ biz_w2_wages: '100000' });
  const P = planFor(fd);
  const pay = computePlan(P.ctx, { ...none, payroll: true });
  const without = analyze(fd).comparison.blocks.base.scenarios.none.return.qbiDeduction;
  t.ok(pay.res.return.qbiDeduction > without, `children's wages raise the wage limit (${Math.round(without)} → ${Math.round(pay.res.return.qbiDeduction)})`);
  t.close(pay.savings, P.pay.savings, 0.01, 'Family Payroll in the plan equals Family Payroll on its own');
});


suite('Plan: the advisor selects the strategies', (t) => {
  const old = planFor(client());
  t.equal(old.mode, 'recommended', 'existing clients (no selectMode) keep showing the recommended plan');
  t.ok(old.shares.length > 0 && old.plan.savings > 0.5, 'and its savings, as before');
  const fresh = (x = {}) => client({ __tax: { ...client().__tax, selectMode: true, ...x } });
  const P = planFor(fresh());
  t.equal(P.mode, 'none', 'new clients: nothing is selected until the advisor picks');
  t.ok(P.recPlan.savings > 0.5, `the recommended plan is still computed (${Math.round(P.recPlan.savings)})`);
  const offered = P.choices.filter((c) => c.ok && c.amount > 0.5);
  t.ok(offered.length >= 3, `every available strategy shows what it would save (${offered.map((c) => c.key + ' ' + Math.round(c.amount)).join(', ')})`);
  const db = P.choices.find((c) => c.key === 'db');
  t.close(db.amount, computePlan(P.ctx, { ...none, db: true }).savings, 0.01, 'with nothing selected, a strategy shows its savings on its own');
  const one = planFor(fresh({ plan: { ...none, db: true } }));
  const aug = one.choices.find((c) => c.key === 'augusta');
  t.close(aug.amount, computePlan(one.ctx, { ...none, db: true, augusta: true }).savings - one.plan.savings, 0.01, 'with the DB plan selected, Augusta shows what it adds on top');
  t.equal(one.mode, 'custom', 'a hand-picked plan is custom');
  t.equal(planFor(fresh({ plan: P.rec })).mode, 'recommended', 'picking the recommended plan shows as recommended');
  const sum = taxSummary(fresh());
  t.ok(sum.plan && sum.plan.savings > 0.5 && !sum.plan.custom, 'with nothing selected, the summary reports the recommended plan (never "no plan")');
});

suite('LEAP: invested tax savings repay the recapture tax', (t) => {
  // Gross cash flow savings of $92,919 invested at 7% against a $259,960 recapture tax.
  const be = recaptureRepaid({ savings: 92919, recapture: 259960, rate: 0.07 });
  t.close(92919 * Math.pow(1.07, be), 259960, 0.5, `repaid in ${be.toFixed(1)} years`);
  t.ok(recaptureRepaid({ savings: 92919, recapture: 259960, rate: 0.1 }) < be, 'a higher return repays sooner');
  t.equal(recaptureRepaid({ savings: 300000, recapture: 259960 }), 0, 'already covered');
  t.equal(recaptureRepaid({ savings: 1000, recapture: 259960, rate: 0.06 }), null, 'not within 40 years');
  t.close(leapAhead({ acct: 63750, savings: 118074, recapture: 250000, rate: 0.07, dro: 0.04 }, 0), 63750 + 118074 - 250000, 0.01, 'standing after unwinding today (waterfall)');

  const fd = client();
  const P = planFor({ ...fd, __tax: { ...(fd.__tax || {}), plan: { ...none, adv: ['leap'] } } });
  const lf = leapFacts(P.plan.res, P.a);
  t.ok(lf.k1 > 0 && lf.contribution > 0 && lf.acct > 0, 'LEAP K-1, contribution and account found in the result');
  const o = lf.offset;
  t.close(o.longTerm + o.shortTerm + o.ordinary, lf.cgK1, 0.01, 'the capital-gain K-1 is split by what it offset');
  t.close(lf.recapture, recaptureTax(P.a, { ordinary: lf.bizK1 + o.ordinary, shortTerm: o.shortTerm, longTerm: o.longTerm }), 0.01, 'recapture: business K-1 as ordinary income, capital K-1 by the gains it offset');
  const ord = recaptureTax(P.a, { ordinary: 100000 }), st = recaptureTax(P.a, { shortTerm: 100000 }), lt = recaptureTax(P.a, 100000);
  // The unwind year assumes no other income: brackets fill from the bottom, after the standard deduction.
  t.ok(ord > 0 && ord < 100000 * 0.15 && st >= ord && lt < ord, `ordinary ${(ord / 1000).toFixed(1)}%, short-term ${(st / 1000).toFixed(1)}%, long-term ${(lt / 1000).toFixed(1)}%`);
  const Phi = planFor(client({ w2_income: '900000', __tax: { ...(fd.__tax || {}), deductions: [{ kind: 'mortgage', label: 'Mortgage', amount: 60000, scope: 'plan' }] } }));
  t.close(recaptureTax(Phi.a, { ordinary: 500000 }), recaptureTax(P.a, { ordinary: 500000 }), 0.01, "recapture tax doesn't depend on this year's income or deductions");
  t.ok(recaptureTax(P.a, { ordinary: 1000000 }) > 2 * recaptureTax(P.a, { ordinary: 500000 }), 'a larger recapture climbs the brackets');
  // The planning fee is part of the total tax outlay, so outlay before − after = savings.
  const Pf = planFor({ ...fd, __tax: { ...(fd.__tax || {}), planningFee: 5000, plan: { ...none, adv: ['leap'] } } });
  t.close(Pf.plan.baseline - Pf.plan.liability, Pf.plan.savings, 0.01, 'total tax outlay includes the planning fee');
  t.close(Pf.plan.liability - P.plan.liability, 5000, 0.01, 'a $5,000 fee raises the outlay by $5,000');
  // A loss that offset short-term gains comes back short-term.
  const fd2 = { ...fd, __tax: { ...(fd.__tax || {}), plan: { ...none, adv: ['leap'] } } };
  const P2 = planFor(fd2), sit2 = P2.plan.res.situation;
  const o2 = leapFacts(P2.plan.res, P2.a).offset;
  t.ok(o2.longTerm <= Math.max(0, sit2.income.ltcg) + 0.01, 'long-term part is no more than the long-term gains');
});

suite('Plan: additional deductions (e.g. cost segregation)', (t) => {
  const fd = client();
  const tax = (deductions, plan) => ({ ...fd, __tax: { ...(fd.__tax || {}), deductions, ...(plan ? { plan } : {}) } });
  const biz = [{ kind: 'business', label: 'Cost segregation', amount: 200000 }];
  const per = [{ kind: 'personal', label: 'Rental cost seg', amount: 200000 }];
  const Pb = planFor(tax(biz, { ...none, ded: true }));
  const Pp = planFor(tax(per, { ...none, ded: true }));
  t.ok(Pb.plan.savings > 40000 && Pb.plan.savings < 200000 * 0.45, `$200k business deduction saves ${Math.round(Pb.plan.savings)}`);
  t.ok(Pp.plan.savings > 40000, `$200k personal deduction saves ${Math.round(Pp.plan.savings)}`);
  t.ok(Pb.plan.savings < Pp.plan.savings, 'a business deduction also lowers the QBI deduction, so it saves a little less');
  t.ok(Pb.choices.some((c) => c.key === 'ded' && c.on), 'shows in the builder, selected');
  t.ok(planFor(tax(biz)).rec.ded, 'part of the recommended plan once entered');
  t.equal(planFor(fd).ctx.avail.ded, false, 'nothing entered: not offered');
  const P2 = planFor(tax(biz, { ...none, ded: true, adv: ['leap'] }));
  const sum = P2.shares.reduce((x, y) => x + y.amount, 0);
  t.close(sum, P2.plan.savings, 0.5, 'shares still add up to the plan');
  t.ok(planFor(tax([{ kind: 'business', label: '', amount: 0 }], { ...none, ded: true })).sel.ded === false, 'a blank row does nothing');
});

suite('Detail pages: each strategy through the plan engine', (t) => {
  const fd = client();
  const P = planFor(fd);
  const cmp = P.a.comparison;
  for (const id of ['film', 'charitable', 'leap', 'leapCharitable']) {
    t.close(computePlan(P.ctx, detailSel(id, 'base')).savings, cmp.blocks.base.scenarios[id].savings, 0.01, `${id} on its own matches the engine`);
    t.close(computePlan(P.ctx, detailSel(id, 'db')).savings, cmp.blocks.db.scenarios[id].savings, 0.01, `${id} with the owner's benefit plan matches the engine`);
  }
  t.close(computePlan(P.ctx, detailSel('none', 'db')).savings, cmp.blocks.db.scenarios.none.savings, 0.01, 'owner\'s benefit plan on its own');
  t.close(computePlan(P.ctx, detailSel('augusta')).savings, P.aug.savings, 0.01, 'Augusta Rule page');
  t.close(computePlan(P.ctx, detailSel('payroll')).savings, P.pay.savings, 0.01, 'Family Payroll page');
  t.ok(!P.ctx.advAvail.includes('solar') && !P.choices.some((c) => /solar/i.test(c.key)), 'Solar is not offered');
  t.ok(!P.choices.some((c) => c.key === 'adv:leapCharitable'), 'LEAP & Charitable is not a choice of its own');
  t.equal(AML.years, 15, 'LEAP is shown over 15 years');
});

suite('Line items on a strategy', (t) => {
  const fd = client();
  const withItems = (items, plan) => ({ ...fd, __tax: { ...(fd.__tax || {}), items, ...(plan ? { plan } : {}) } });
  const base = planFor(fd);
  const film = computePlan(base.ctx, detailSel('film')).savings;
  const biz = { film: [{ kind: 'business', label: 'Extra film expense', amount: 100000 }] };
  const Pb = planFor(withItems(biz));
  const filmB = computePlan(Pb.ctx, detailSel('film'));
  // Same as entering the deduction as an additional deduction alongside Film.
  const Pd = planFor({ ...fd, __tax: { ...(fd.__tax || {}), deductions: biz.film } });
  t.close(filmB.savings, computePlan(Pd.ctx, { ...none, ded: true, adv: ['film'] }).savings, 0.01, 'a business line item = the same deduction alongside the strategy');
  t.ok(filmB.items.length === 1 && filmB.items[0].key === 'film', 'the item is applied');
  const cost = planFor(withItems({ film: [{ kind: 'cost', label: 'Legal', amount: 5000 }] }));
  t.close(computePlan(cost.ctx, detailSel('film')).savings, film - 5000, 0.01, 'a cost lowers the savings dollar for dollar');
  t.close(computePlan(cost.ctx, detailSel('leap')).savings, computePlan(base.ctx, detailSel('leap')).savings, 0.01, 'another strategy\'s items do not count');
  const sel = { ...none, ded: false, adv: ['film'], db: true };
  const Pp = planFor(withItems(biz, sel));
  t.close(Pp.plan.savings, computePlan(Pp.ctx, sel).savings, 0.01, 'items count in the plan when the strategy is selected');
  t.close(Pp.shares.reduce((x, y) => x + y.amount, 0), Pp.plan.savings, 0.5, 'shares still add up');
  const per = planFor(withItems({ augusta: [{ kind: 'personal', label: 'Home office', amount: 20000 }] }));
  t.ok(computePlan(per.ctx, detailSel('augusta')).savings > per.aug.savings + 1000, 'a personal deduction on Augusta adds savings');
  const cc = { ...fd, business_entity: 'C-Corp', biz_net_profit: '850000' };
  const Pc = planFor({ ...cc, __tax: { ...(cc.__tax || {}), items: { augusta: [{ kind: 'business', label: 'x', amount: 10000 }] } } });
  const Pc0 = planFor(cc);
  t.close(computePlan(Pc.ctx, detailSel('augusta')).savings - computePlan(Pc0.ctx, detailSel('augusta')).savings, 2100, 0.01, 'C corp: business item saves 21%');
  t.close(taxSummary(withItems({ film: [{ kind: 'cost', label: 'Legal', amount: 5000 }] })).strategies.find((r) => r.label === 'Film').savings, film - 5000, 0.01, 'the email summary counts line items');
});

suite('Tax year: current year for new clients, prior year kept for existing', (t) => {
  const prior = { filing_status: 'Married filing jointly', state: 'Texas', age: '50', w2_income: '300000' };
  const cy = { ...prior, cy_w2_income: '500000', cy_lt_cap_gains: '100000' };
  t.equal(taxYearOf(cy).basis, 'prior', 'existing client (no flag): prior year');
  t.equal(intakeToModel(cy).model.profile.w2, 300000, 'existing client keeps prior-year income');
  const cur = { ...cy, __tax: { taxYear: 'current' } };
  t.equal(taxYearOf(cur).basis, 'current', 'new client: current year');
  const m = intakeToModel(cur);
  t.ok(m.model.profile.w2 === 500000 && m.model.profile.ltcg === 100000 && m.income === 600000, 'uses current-year income');
  t.ok(/2026 tax year/.test(m.taxYear.label), m.taxYear.label);
  const fb = intakeToModel({ ...prior, __tax: { taxYear: 'current' } });
  t.ok(fb.taxYear.basis === 'prior' && fb.notes.some((n) => /Current-year income not entered/.test(n.text)), 'no current-year figures yet: prior year, with a note');
  t.ok(/Prior tax year \(2025/.test(taxYearOf(prior).label), taxYearOf(prior).label);
});

suite('Form 1040 drafts reconcile with the calculation', (t) => {
  const check = (name, res) => {
    const L = form1040Lines(res).lines, R = res.return;
    t.close(L['11'], R.agi, 0.5, `${name}: line 11 = AGI (${Math.round(R.agi)})`);
    t.close(L['15'], R.taxableIncome, 0.5, `${name}: line 15 = taxable income`);
    t.close(L['24'], R.totals.total - R.totals.state, 0.5, `${name}: line 24 = federal tax`);
  };
  const fd = client();
  const P = planFor(fd);
  const cmp = P.a.comparison;
  check('no planning', cmp.blocks.base.scenarios.none);
  for (const id of ['film', 'charitable', 'leap', 'leapCharitable']) check(id, cmp.blocks.base.scenarios[id]);
  check('owner\'s benefit plan + Roth + LEAP', cmp.blocks.dbRoth ? cmp.blocks.dbRoth.scenarios.leap : cmp.blocks.db.scenarios.leap);
  check('full plan', computePlan(P.ctx, { ...none, db: true, augusta: true, payroll: true, adv: ['leap', 'charitable'] }).res);
  const sole = planFor(client({ business_entity: 'Sole proprietorship', st_cap_gains: '20000' }));
  check('sole proprietor (SE tax)', sole.a.comparison.blocks.base.scenarios.none);
  check('sole proprietor + LEAP', sole.a.comparison.blocks.base.scenarios.leap);
  const items = { ...fd, __tax: { ...(fd.__tax || {}), deductions: [{ kind: 'personal', label: 'Rental cost seg', amount: 80000, scope: 'film' }] } };
  const Pi = planFor(items);
  check('personal line item', computePlan(Pi.ctx, { ...none, adv: ['film'] }).res);
  const roth = planFor(client({ __tax: { rothConversion: 300000 } }));
  check('Roth conversion', roth.a.comparison.blocks.roth.scenarios.leap);
  t.equal(form1040Lines(roth.a.comparison.blocks.roth.scenarios.leap).lines['4b'], 300000, 'Roth conversion on line 4b');
  const D0 = form1040Drafts({ ...fd, __tax: { ...(fd.__tax || {}), selectMode: true } });
  t.equal(D0.drafts.map((d) => d.id).join(','), 'none', 'nothing selected: only the no-planning draft');
  const D = form1040Drafts({ ...fd, __tax: { ...(fd.__tax || {}), plan: { ...none, db: true, adv: ['leap'] } } });
  t.equal(D.drafts.map((d) => d.id).join(','), 'none,plan,compare', 'with a plan: both drafts and the side-by-side');
  t.ok(/Without planning/.test(D.drafts[2].html) && /With planning/.test(D.drafts[2].html) && /Change/.test(D.drafts[2].html), 'side-by-side has both columns and the change');
  t.ok(/WITHOUT PLANNING/.test(D.drafts[0].html) && /WITH PLANNING: /.test(D.drafts[1].html) && /SIDE BY SIDE: WITHOUT vs. WITH PLANNING/.test(D.drafts[2].html), 'each 1040 titled with or without planning');
  t.ok(/DRAFT — FOR ILLUSTRATION ONLY/.test(D.drafts[1].html) && /DO NOT FILE/.test(D.drafts[1].html), 'marked as a draft not to be filed');
  const bytes = (x) => encodeURIComponent(x).replace(/%[0-9A-F]{2}/g, '_').length;
  const em = form1040EmailDocument(D, ['none', 'plan', 'compare']);
  t.ok(!/<style|display:grid|class=/.test(em) && /DO NOT FILE/.test(em), 'email version: inline styles only, still marked as a draft');
  t.ok(/Draft 1 of 3: Without planning/.test(em) && /Draft 2 of 3: With planning/.test(em) && /Draft 3 of 3: Side by side/.test(em), 'email: each draft headed with its version');
  t.ok(/Selected strategies: [^<]*LEAP/.test(em), 'email: the planning version names its strategies');
  t.ok(!/Draft 1 of/.test(form1040EmailDocument(D, ['plan'])) && /With planning/.test(form1040EmailDocument(D, ['plan'])), 'email with one draft: headed without a count');
  t.ok(bytes(em) < 45000 || D.drafts.every((d) => bytes(form1040EmailDocument(D, [d.id])) < 45000), 'fits the email size limit (one or two emails)');
});

suite('Line items: one list for Scenario options and detail pages', (t) => {
  const fd = client();
  const legacy = planFor({ ...fd, __tax: { ...(fd.__tax || {}), items: { film: [{ kind: 'cost', label: 'Legal', amount: 5000 }] } } });
  const unified = planFor({ ...fd, __tax: { ...(fd.__tax || {}), deductions: [{ kind: 'cost', label: 'Legal', amount: 5000, scope: 'film' }] } });
  t.close(computePlan(unified.ctx, { ...none, adv: ['film'] }).savings, computePlan(legacy.ctx, { ...none, adv: ['film'] }).savings, 0.01, 'v1.17.0 items read the same as the shared list');
  const old = planFor({ ...fd, __tax: { ...(fd.__tax || {}), deductions: [{ kind: 'business', label: 'Cost seg', amount: 100000 }], plan: { ...none, ded: true } } });
  t.ok(old.ctx.ded.length === 1 && old.ctx.ded[0].scope === 'plan', 'deductions saved before (no scope) stay plan-wide Additional Deductions');
  const cost = planFor({ ...fd, __tax: { ...(fd.__tax || {}), deductions: [{ kind: 'cost', label: 'Fee', amount: 4000, scope: 'plan' }], plan: { ...none, ded: true, db: true } } });
  t.close(cost.plan.savings, computePlan(cost.ctx, { ...none, db: true }).savings - 4000, 0.01, 'a plan-wide cost lowers the plan\'s savings');
});

suite('Income buffer', (t) => {
  const fd = client();
  const at = (b) => analyze({ ...fd, __tax: { ...(fd.__tax || {}), incomeBuffer: b } });
  const a0 = at(undefined), a10 = at(0.1), a25 = at(0.25);
  const k1 = (a) => a.comparison.blocks.base.scenarios.leap.situation.businessLosses[0].amount;
  t.close(k1(a10), k1(a0) * 0.9, 0.01, 'LEAP K-1 sized on 90% of business income at a 10% buffer');
  t.close(k1(a25), k1(a0) * 0.75, 0.01, 'buffer can be changed (25%)');
  const gift = (a) => a.comparison.blocks.base.scenarios.charitable.situation.charitable[0].amount;
  t.close(gift(a10), gift(a0) * 0.9, 0.01, 'charitable gift buffered too');
  const film = (a) => a.comparison.blocks.base.scenarios.film.situation.businessLosses[0].amount;
  t.close(film(a10), film(a0) * 0.9, 0.01, 'film buffered too');
  t.equal(a0.model.incomeBuffer, 0, 'no buffer saved (clients before v1.17.2): none applied');
  t.ok(a10.comparison.blocks.base.scenarios.leap.savings < a0.comparison.blocks.base.scenarios.leap.savings, 'a buffer means smaller savings');
  const manual = analyze({ ...fd, __tax: { ...(fd.__tax || {}), incomeBuffer: 0.1 } });
  t.ok(manual.comparison.blocks.base.scenarios.leap.ledger.sections.some((s) => s.lines.some((l) => /income buffer/.test(l.calc || ''))), 'shown in the sizing calculation');
});

suite('Suggested income buffer', (t) => {
  const none = { ded: false, db: false, augusta: false, payroll: false, roth: false, adv: [] };
  const fd = (tax = {}) => ({ filing_status: 'Married filing jointly', state: 'Louisiana', age: '52', business_income: '1500000', __tax: { selectMode: true, dbContribution: 0, incomeBuffer: 0.1, ...tax } });
  const leap = { ...none, adv: ['leap'] };
  const auto = fd({ bufferAuto: true, plan: leap }), f = withAutoDb(auto), best = f.__tax.incomeBuffer;
  let top = null;
  for (let n = 5; n <= 50; n++) { const v = aheadAtBuffer(auto, n / 100); if (v !== null && (top === null || v > top.v + 0.5)) top = { n, v }; }
  t.close(best * 100, top.n, 0.001, `the same buffer as trying every 1% (${top.n}%)`);
  const P = planFor(f), lf = leapFacts(P.plan.res, P.a);
  t.close(leapAhead({ ...lf, savings: P.plan.savings, rate: 0.07, dro: 0.04 }, 15), top.v, 0.01, 'measured as savings + account − recapture after 15 years');
  t.ok(top.v > aheadAtBuffer(auto, 0) && top.v > aheadAtBuffer(auto, 0.1), 'further ahead than no buffer and 10%');
  const high = { ...auto, w2_income: '500000' };
  t.ok(aheadAtBuffer(high, 0) > aheadAtBuffer(high, 0.05) && optimalBuffer(high) === 0.05, 'never below 5%, even where 0% would do better');
  const mid = { ...auto, business_income: '850000' };
  t.ok(aheadAtBuffer(mid, 0.6) > aheadAtBuffer(mid, 0.5) && optimalBuffer(mid) <= 0.5, 'never above 50%, even where more would do better');
  t.ok(JSON.stringify(withAutoDb(f)) === JSON.stringify(f), 'resolving twice changes nothing');
  const rate = AML.rate; AML.rate = 0.04;
  t.equal(optimalBuffer(auto), best, 'the growth controls on the page do not move it'); AML.rate = rate;
  t.ok(withAutoDb(fd({ bufferAuto: true, plan: { ...none, adv: ['film'] } })).__tax.incomeBuffer !== best, 'follows the selected strategies');
  t.equal(withAutoDb(fd({ bufferAuto: true, plan: none })).__tax.incomeBuffer, best, 'nothing selected: what LEAP would use');
  t.equal(withAutoDb(fd({ plan: leap })).__tax.incomeBuffer, 0.1, 'a buffer that was entered is kept');
  t.equal(withAutoDb({ ...fd({ plan: leap }), __tax: {dbContribution: 0} }).__tax.incomeBuffer, undefined, 'existing clients without one are unchanged');
  t.equal(withAutoDb({ __tax: { bufferAuto: true } }).__tax.incomeBuffer, 0.1, 'no income yet: 10%');
  const rolled = (tax) => rollForward({ __tax: tax }, { fromYear: 2026, toYear: 2027 }).answers.__tax;
  t.ok(rolled({}).bufferAuto && rolled({ incomeBuffer: 0.1, bufferAuto: true }).bufferAuto && !rolled({ incomeBuffer: 0.2 }).bufferAuto, 'next year: optimal carries, an entered buffer stays entered');
});

suite('LEAP: other income in year 15', (t) => {
  const fd = (tax = {}) => ({ filing_status: 'Married filing jointly', state: 'Louisiana', age: '52', business_income: '1500000', __tax: { selectMode: true, dbContribution: 0, incomeBuffer: 0.1, plan: { adv: ['leap'] }, ...tax } });
  const at = (v) => { const P = planFor(fd(v ? { unwindIncome: v } : {})); return { P, lf: leapFacts(P.plan.res, P.a) }; };
  const none = at(0), some = at(300000);
  t.ok(some.lf.recapture > none.lf.recapture + 10000, 'other income puts the recapture in higher brackets');
  t.close(some.P.plan.savings, none.P.plan.savings, 0.01, "this year's savings don't change");
  // $1.35M K-1 on top of $300k: the tax on $1.65M less the tax on $300k.
  const all = recaptureTax(none.P.a, { ordinary: some.lf.bizK1 + 300000 }), base = recaptureTax(none.P.a, { ordinary: 300000 });
  t.close(some.lf.recapture, all - base, 0.01, 'only the tax the recapture adds is counted');
  t.equal(rollForward(fd({ unwindIncome: 300000 }), { fromYear: 2026, toYear: 2027 }).answers.__tax.unwindIncome, 300000, 'carries to the next year');
});

suite('Existing clients keep their strategies under the business loss limit', (t) => {
  const fd = { filing_status: 'Single', state: 'Louisiana', w2_income: '1000000', lt_cap_gains: '500000', __tax: {} };
  const P = planFor(fd), N = planFor({ ...fd, __tax: { selectMode: true } });
  t.equal(P.sel.adv.join(), 'film', 'no saved selection: still Film, as before the limit');
  t.close(P.plan.res.situation.businessLosses[0].amount, 256000, 0.01, 'with the figures under the limit');
  t.ok(N.rec.adv.join() !== 'film' && N.sel.adv.length === 0, 'new clients: recommended under the limit, nothing selected');
});

suite('Line items: income, itemized, capital loss, credit', (t) => {
  const fd = client();
  const w = (items) => ({ ...fd, __tax: { ...(fd.__tax || {}), deductions: items } });
  const base = analyze(fd), opt = analyze(w([{ kind: 'options', label: 'NSO exercise', amount: 200000, scope: 'plan' }]));
  t.equal(opt.income, base.income + 200000, 'plan-wide income is the client\'s income');
  t.equal(opt.comparison.blocks.base.scenarios.none.situation.income.w2, 150000 + 200000, 'stock option income is W-2 compensation');
  t.ok(opt.comparison.blocks.base.baseline > base.comparison.blocks.base.baseline + 50000, 'baseline tax includes it');
  const P = planFor(w([{ kind: 'options', label: 'NSO', amount: 200000, scope: 'plan' }]));
  t.ok(!P.ctx.avail.ded, 'income is not a plan part (no Additional Deductions entry for it)');
  const check = (name, res) => {
    const L = form1040Lines(res).lines, R = res.return;
    t.close(L['11'], R.agi, 0.5, `${name}: line 11 = AGI`);
    t.close(L['15'], R.taxableIncome, 0.5, `${name}: line 15 = taxable income`);
    t.close(L['24'], R.totals.total - R.totals.state, 0.5, `${name}: line 24 = federal tax`);
  };
  const all = w([
    { kind: 'options', label: 'NSO', amount: 100000, scope: 'plan' }, { kind: 'stcg', label: 'Trade', amount: 30000, scope: 'plan' },
    { kind: 'qdiv', label: 'Div', amount: 10000, scope: 'plan' }, { kind: 'other', label: 'Royalties', amount: 15000, scope: 'plan' },
    { kind: 'itemized', label: 'Mortgage interest', amount: 60000, scope: 'film' }, { kind: 'capitalLoss', label: 'Harvested loss', amount: 40000, scope: 'film' },
    { kind: 'credit', label: 'R&D credit', amount: 8000, scope: 'film' }, { kind: 'bizIncome', label: 'Side business', amount: 50000, scope: 'film' },
  ]);
  const Pa = planFor(all);
  const r = computePlan(Pa.ctx, { ...none, adv: ['film'] }).res;
  check('every kind', r);
  check('every kind, baseline', Pa.a.comparison.blocks.base.scenarios.none);
  t.ok(r.return.creditAllowed >= 8000 - 0.5, 'credit applied');
  t.ok(r.situation.capitalLosses.some((x) => x.label === 'Harvested loss'), 'capital loss on Schedule D');
  t.ok(!r.return.usedStandard, 'itemized deduction makes itemizing worthwhile');
});
