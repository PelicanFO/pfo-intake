// Draft Form 1040s: the calculator's return laid out on the lines of Form 1040 and its schedules, so an
// advisor can see where each figure lands. One draft with no planning and one with the selected
// strategies. Every figure comes from the engine's return (taxReturn.js); this file only places them.
// These are illustrations, clearly marked as drafts — never for filing.

const r0 = (n) => Math.round(+n || 0);
const fmt = (n) => { const v = r0(n); return v < 0 ? `(${Math.abs(v).toLocaleString('en-US')})` : v.toLocaleString('en-US'); };
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sum = (xs) => xs.reduce((t, x) => t + (+x.amount || 0), 0);
const FS = { single: 'Single', mfj: 'Married filing jointly', mfs: 'Married filing separately', hoh: 'Head of household' };

/**
 * Form 1040 lines from one engine result. Returns { lines: { '1a': n, … }, schedules: { s1, s2, s3, a, d, se, qbi, s1a }, state }.
 * Line numbers follow Form 1040; Schedule 1-A (line 13b) carries the 2025–2028 senior deduction.
 */
export function form1040Lines(res) {
  const sit = res.situation, R = res.return, inc = sit.income;
  const roth = sum(sit.otherOrdinaryItems.filter((x) => x.label === 'Roth conversion'));
  const personal = sit.otherOrdinaryItems.filter((x) => x.label !== 'Roth conversion' && x.amount < 0);
  const otherInc = sit.otherOrdinaryItems.filter((x) => x.label !== 'Roth conversion' && x.amount >= 0);
  const schC = sit.businessType === 'scheduleC';
  // Schedule 1 — additional income and adjustments.
  const s1 = {
    '3': schC ? inc.business : 0,
    k1: schC ? 0 : inc.business,                 // S corp / partnership K-1 income (Schedule E, part II)
    other: sum(otherInc),                          // rental, royalties, etc. (Schedule E)
    losses: sit.businessLosses.map((x) => ({ label: x.label, amount: -x.amount })), // strategy K-1 losses (Schedule E, part II)
    lossAllowed: -(R.allowedLoss || 0),
    '15': R.halfSe || 0,
    adj: personal.map((x) => ({ label: x.label.replace(/^Less /, ''), amount: -x.amount })),
  };
  s1['5'] = s1.k1 + s1.other + s1.lossAllowed;
  s1['10'] = s1['3'] + s1['5'];
  s1['24z'] = sum(s1.adj);
  s1['26'] = s1['15'] + s1['24z'];
  // Schedule D — capital gains (strategy capital losses are long-term K-1 losses).
  const capLoss = sum(sit.capitalLosses);
  const d = { '7': inc.stcg, '12': -capLoss, ltcg: inc.ltcg, '15': inc.ltcg - capLoss };
  d['16'] = d['7'] + d['15'];
  d['21'] = d['16'] < 0 ? -(R.capLossDeduction || 0) : 0;
  d.carry = R.capLossCarry || 0;
  const line7 = d['16'] < 0 ? d['21'] : (R.netST || 0) + Math.max(0, R.netLT || 0);

  const L = {};
  L['1a'] = inc.w2; L['1z'] = inc.w2;
  L['2b'] = inc.interest;
  L['3a'] = inc.qualifiedDividends; L['3b'] = inc.qualifiedDividends + inc.nonqualifiedDividends;
  L['4a'] = roth; L['4b'] = roth;
  L['7'] = line7;
  L['8'] = s1['10'];
  L['9'] = L['1z'] + L['2b'] + L['3b'] + L['4b'] + L['7'] + L['8'];
  L['10'] = s1['26'];
  L['11'] = L['9'] - L['10'];
  L['12'] = R.deduction;
  L['13a'] = R.qbiDeduction;
  L['13b'] = R.seniorDeduction;
  L['14'] = L['12'] + L['13a'] + L['13b'];
  L['15'] = Math.max(0, L['11'] - L['14']);
  L['16'] = R.regularTax;
  const s2 = { '2': R.amt || 0, '4': R.seTax || 0, '11': R.addlMedicare || 0, '12': R.niit || 0 };
  s2['3'] = s2['2'];
  s2['21'] = s2['4'] + s2['11'] + s2['12'];
  L['17'] = s2['3'];
  L['18'] = L['16'] + L['17'];
  L['19'] = 0;
  const s3 = { '6a': R.creditAllowed || 0 };
  s3['8'] = s3['6a'];
  L['20'] = s3['8'];
  L['21'] = L['19'] + L['20'];
  L['22'] = Math.max(0, L['18'] - L['21']);
  L['23'] = s2['21'];
  L['24'] = L['22'] + L['23'];
  // Schedule A — only when itemizing.
  const a = R.usedStandard ? null : { '5e': R.saltAllowed || 0, '12': R.charitableDeduction || 0, carry: R.charitableCarry || 0, '16': sit.otherItemized || 0, limit: R.limitReduction || 0 };
  if (a) { a['7'] = a['5e']; a['17'] = a['7'] + a['12'] + a['16'] - a.limit; }
  const se = R.seTax ? { '6': R.netEarnings || 0, '12': R.seTax, '13': R.halfSe } : null;
  const qbi = R.qbiDeduction ? { '15': R.qbiDeduction } : null;
  return { lines: L, schedules: { s1, s2, s3, a, d, se, qbi, s1a: R.seniorDeduction || 0 }, state: R.state, usedStandard: R.usedStandard, sit, R };
}

export const FORM1040_CSS = `
.f1040{font-family:Arial,Helvetica,sans-serif;color:#111;background:#fff;max-width:820px;margin:0 auto 28px;border:1px solid #111;position:relative;overflow:hidden;font-size:12px;line-height:1.35}
.f1040 *{box-sizing:border-box}
.f1040 .fw{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;pointer-events:none;z-index:0}
.f1040 .fw span{transform:rotate(-30deg);font-size:120px;font-weight:700;color:rgba(184,0,8,.08);letter-spacing:.08em;white-space:nowrap}
.f1040 .fb{position:relative;z-index:1}
.f1040 .fdraft{background:#b80008;color:#fff;font-weight:700;text-align:center;padding:6px 10px;font-size:12px;letter-spacing:.02em}
.f1040 .fhead{display:grid;grid-template-columns:120px 1fr 120px;border-bottom:2px solid #111}
.f1040 .fhead>div{padding:6px 8px}
.f1040 .fform{border-right:1px solid #111;font-size:10px}.f1040 .fform b{display:block;font-size:26px;line-height:1}
.f1040 .ftitle{text-align:center}.f1040 .ftitle b{display:block;font-size:17px}.f1040 .ftitle small{font-size:10px}
.f1040 .fyear{border-left:1px solid #111;text-align:center;font-size:26px;font-weight:700}
.f1040 .fid{display:grid;grid-template-columns:1fr 1fr 170px;border-bottom:1px solid #111}
.f1040 .fid>div{padding:4px 8px;border-right:1px solid #111;min-height:34px}.f1040 .fid>div:last-child{border-right:0}
.f1040 .fid small,.f1040 .fstat small{display:block;font-size:9px;color:#333}
.f1040 .fstat{padding:5px 8px;border-bottom:1px solid #111}
.f1040 .fstat span{display:inline-block;margin-right:14px}
.f1040 .fsec{display:grid;grid-template-columns:86px 1fr;border-bottom:1px solid #111}
.f1040 .fsec>.fsl{border-right:1px solid #111;padding:6px;font-weight:700;font-size:13px;background:#f3f3f3}
.f1040 table{width:100%;border-collapse:collapse}
.f1040 td{padding:3px 6px;border-bottom:1px solid #ccc;vertical-align:top}
.f1040 td.n{width:38px;font-weight:700;text-align:right;padding-right:8px}
.f1040 td.v{width:130px;text-align:right;border-left:1px solid #111;font-family:"Courier New",monospace;font-size:12.5px;background:#fbfbf4}
.f1040 tr.t td{font-weight:700}.f1040 tr.t td.v{background:#f1f1e2}
.f1040 td.d small{color:#444}
.f1040 .fsched{border-top:2px solid #111;padding:6px 8px 2px;font-weight:700;font-size:13px;background:#f3f3f3}
.f1040 .ffoot{padding:6px 8px;font-size:10px;color:#333;border-top:1px solid #111}
`;

const sign = (n) => n !== 0;
const row = (n, d, v, opts = {}) => (opts.skip && !sign(r0(v)) ? '' : `<tr class="${opts.t ? 't' : ''}"><td class="n">${esc(n)}</td><td class="d">${d}</td><td class="v">${v === null ? '' : fmt(v)}</td></tr>`);

/**
 * The HTML for one draft (self-contained: FORM1040_CSS is included by the caller).
 * info: { name, spouse, filingStatus, year, stateName, scenario (label), basis (text) }
 */
export function form1040HTML(res, info) {
  const F = form1040Lines(res);
  const L = F.lines, S = F.schedules;
  const draft = 'DRAFT — FOR ILLUSTRATION ONLY. NOT A TAX RETURN. DO NOT FILE OR USE FOR ANY TAX PURPOSE.';
  const fsBox = Object.entries(FS).map(([k, v]) => `<span>${k === info.filingStatus ? '☒' : '☐'} ${esc(v)}</span>`).join('');
  const sec = (label, rows) => `<div class="fsec"><div class="fsl">${label}</div><table>${rows}</table></div>`;
  const income = [
    row('1a', 'Total amount from Form(s) W-2, box 1', L['1a']),
    row('1z', 'Add lines 1a through 1h', L['1z'], { t: true }),
    row('2b', 'Taxable interest', L['2b']),
    row('3a', 'Qualified dividends', L['3a']),
    row('3b', 'Ordinary dividends', L['3b']),
    row('4a', 'IRA distributions', L['4a']),
    row('4b', 'Taxable amount <small>(Roth conversion)</small>', L['4b']),
    row('7', 'Capital gain or (loss). Attach Schedule D', L['7']),
    row('8', 'Additional income from Schedule 1, line 10', L['8']),
    row('9', 'Total income. Add lines 1z, 2b, 3b, 4b, 5b, 6b, 7 and 8', L['9'], { t: true }),
    row('10', 'Adjustments to income from Schedule 1, line 26', L['10']),
    row('11', 'Adjusted gross income. Subtract line 10 from line 9', L['11'], { t: true }),
  ].join('');
  const deductions = [
    row('12', F.usedStandard ? 'Standard deduction' : 'Itemized deductions (Schedule A)', L['12']),
    row('13a', 'Qualified business income deduction (Form 8995 or 8995-A)', L['13a']),
    row('13b', 'Additional deductions from Schedule 1-A <small>(senior deduction)</small>', L['13b']),
    row('14', 'Add lines 12, 13a and 13b', L['14']),
    row('15', 'Taxable income. Subtract line 14 from line 11. If zero or less, enter -0-', L['15'], { t: true }),
  ].join('');
  const tax = [
    row('16', 'Tax', L['16']),
    row('17', 'Amount from Schedule 2, line 3', L['17']),
    row('18', 'Add lines 16 and 17', L['18']),
    row('19', 'Child tax credit or credit for other dependents <small>(not modeled)</small>', L['19']),
    row('20', 'Amount from Schedule 3, line 8', L['20']),
    row('21', 'Add lines 19 and 20', L['21']),
    row('22', 'Subtract line 21 from line 18', L['22']),
    row('23', 'Other taxes, including self-employment tax, from Schedule 2, line 21', L['23']),
    row('24', 'Total tax. Add lines 22 and 23', L['24'], { t: true }),
    row('25–33', 'Payments and withholding <small>(not in the intake)</small>', null),
  ].join('');

  // Schedules (only those with entries).
  const s1 = S.s1;
  const sched = [];
  const s1rows = [
    row('3', 'Business income or (loss). Attach Schedule C', s1['3'], { skip: true }),
    row('5', 'Rental real estate, royalties, partnerships, S corporations (Schedule E)', s1['5']),
    s1.k1 ? row('', '<small>S corporation / partnership income (K-1)</small>', s1.k1) : '',
    s1.other ? row('', '<small>Rental, royalties and other income</small>', s1.other) : '',
    ...s1.losses.map((x) => row('', `<small>${esc(x.label)}</small>`, x.amount)),
    s1.losses.length && Math.abs(s1.lossAllowed - sum(s1.losses)) > 0.5 ? row('', '<small>Loss allowed this year</small>', s1.lossAllowed) : '',
    row('10', 'Additional income. Combine lines 1 through 9', s1['10'], { t: true }),
    row('15', 'Deductible part of self-employment tax (Schedule SE)', s1['15'], { skip: true }),
    ...s1.adj.map((x) => row('24z', `Other adjustments: ${esc(x.label || 'deduction')}`, x.amount)),
    row('26', 'Adjustments to income. Add lines 11 through 25', s1['26'], { t: true }),
  ].join('');
  if (s1['10'] || s1['26'] || s1.losses.length) sched.push(`<div class="fsched">Schedule 1 — Additional Income and Adjustments to Income</div><table>${s1rows}</table>`);
  const s2 = S.s2;
  if (s2['3'] || s2['21']) sched.push(`<div class="fsched">Schedule 2 — Additional Taxes</div><table>${[
    row('2', 'Alternative minimum tax (Form 6251)', s2['2'], { skip: true }),
    row('3', 'Add lines 1z and 2', s2['3'], { t: true }),
    row('4', 'Self-employment tax (Schedule SE)', s2['4'], { skip: true }),
    row('11', 'Additional Medicare Tax (Form 8959)', s2['11'], { skip: true }),
    row('12', 'Net investment income tax (Form 8960)', s2['12'], { skip: true }),
    row('21', 'Total other taxes', s2['21'], { t: true }),
  ].join('')}</table>`);
  if (S.s3['8']) sched.push(`<div class="fsched">Schedule 3 — Additional Credits and Payments</div><table>${row('6a', 'General business credit (Form 3800)', S.s3['6a'])}${row('8', 'Total nonrefundable credits', S.s3['8'], { t: true })}</table>`);
  if (S.a) sched.push(`<div class="fsched">Schedule A — Itemized Deductions</div><table>${[
    row('5e', 'State and local taxes (limited)', S.a['5e']),
    row('7', 'Total taxes you paid', S.a['7']),
    row('12', 'Gifts by other than cash or check <small>(after AGI limits and the 0.5% floor)</small>', S.a['12'], { skip: true }),
    S.a.carry > 0.5 ? row('', '<small>Charitable carryforward to future years</small>', S.a.carry) : '',
    row('16', 'Other itemized deductions', S.a['16'], { skip: true }),
    S.a.limit > 0.5 ? row('', '<small>Limitation on itemized deductions (37% bracket)</small>', -S.a.limit) : '',
    row('17', 'Total itemized deductions', S.a['17'], { t: true }),
  ].join('')}</table>`);
  const d = S.d;
  if (d['7'] || d['15'] || d['12']) sched.push(`<div class="fsched">Schedule D — Capital Gains and Losses</div><table>${[
    row('7', 'Net short-term capital gain or (loss)', d['7']),
    row('8b', 'Long-term capital gains', d.ltcg, { skip: true }),
    row('12', 'Long-term loss from partnerships, S corporations (K-1)', d['12'], { skip: true }),
    row('15', 'Net long-term capital gain or (loss)', d['15']),
    row('16', 'Combine lines 7 and 15', d['16'], { t: true }),
    d['21'] ? row('21', 'Loss allowed this year (limited to $3,000)', d['21']) : '',
    d.carry > 0.5 ? row('', '<small>Capital loss carryover to future years</small>', d.carry) : '',
  ].join('')}</table>`);
  if (S.s1a) sched.push(`<div class="fsched">Schedule 1-A — Additional Deductions</div><table>${row('', 'Enhanced deduction for seniors (age 65+)', S.s1a, { t: true })}</table>`);
  if (S.qbi) sched.push(`<div class="fsched">Form 8995 / 8995-A — Qualified Business Income Deduction</div><table>${row('15', 'Qualified business income deduction', S.qbi['15'], { t: true })}</table>`);
  if (S.se) sched.push(`<div class="fsched">Schedule SE — Self-Employment Tax</div><table>${row('6', 'Net earnings from self-employment', S.se['6'])}${row('12', 'Self-employment tax', S.se['12'], { t: true })}${row('13', 'Deduction for one-half of self-employment tax', S.se['13'])}</table>`);
  if (F.state && info.stateName) {
    sched.push(`<div class="fsched">${esc(info.stateName)} — State Return (summary)</div><table>${row('', 'State taxable income', F.state.taxable || 0)}${row('', 'State income tax', F.state.tax || 0, { t: true })}</table>`);
  }

  return `<div class="f1040"><div class="fw"><span>DRAFT</span></div><div class="fb">
    <div class="fdraft">${draft}</div>
    <div class="fhead"><div class="fform">Form<b>1040</b>Department of the Treasury—Internal Revenue Service</div>
      <div class="ftitle"><b>U.S. Individual Income Tax Return</b><small>${esc(info.scenario)}${info.basis ? ` · ${esc(info.basis)}` : ''}</small></div>
      <div class="fyear">${esc(info.year)}</div></div>
    <div class="fid"><div><small>Your first name and last name</small>${esc(info.name || '')}</div>
      <div><small>If joint return, spouse's first name and last name</small>${esc(info.filingStatus === 'mfj' ? info.spouse || '' : '')}</div>
      <div><small>Your social security number</small>XXX-XX-XXXX</div></div>
    <div class="fstat"><small>Filing Status</small>${fsBox}</div>
    ${sec('Income', income)}${sec('Deductions', deductions)}${sec('Tax and Credits', tax)}
    ${sched.join('')}
    <div class="ffoot">${draft} Prepared by Pelican Family Office from planning estimates.</div>
  </div></div>`;
}
