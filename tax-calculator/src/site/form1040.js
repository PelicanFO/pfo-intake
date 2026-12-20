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
  const untagged = sit.otherOrdinaryItems.filter((x) => x.label !== 'Roth conversion' && !x.line);
  const personal = untagged.filter((x) => x.amount < 0);
  const otherInc = untagged.filter((x) => x.amount >= 0);
  // Form 1040 line items (v1.22.0) carry the line they belong on.
  const on = (line) => sum(sit.otherOrdinaryItems.filter((x) => x.line === line));
  const adjOn = (line) => -on(line);
  const ssaItem = sit.otherOrdinaryItems.filter((x) => x.line === '6b');
  const credit = (line) => (R.creditByLine || {})[line] || 0;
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
    '1': on('s1-1'), '2a': on('s1-2a'), '7': on('s1-7'), '8b': on('s1-8b'),
    '11': adjOn('s1-11'), '13': adjOn('s1-13'), '16': adjOn('s1-16'), '17': adjOn('s1-17'), '19a': adjOn('s1-19a'), '20': adjOn('s1-20'), '21': adjOn('s1-21'),
  };
  s1['5'] = s1.k1 + s1.other + s1.lossAllowed;
  s1['9'] = s1['8b'];
  s1['10'] = s1['1'] + s1['2a'] + s1['3'] + s1['5'] + s1['7'] + s1['9'];
  s1['24z'] = sum(s1.adj);
  s1['26'] = s1['11'] + s1['13'] + s1['15'] + s1['16'] + s1['17'] + s1['19a'] + s1['20'] + s1['21'] + s1['24z'];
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
  L['4a'] = roth + on('4b'); L['4b'] = L['4a'];
  L['5a'] = on('5b'); L['5b'] = L['5a'];
  L['6a'] = ssaItem.reduce((t, x) => t + (x.gross || 0), 0); L['6b'] = on('6b');
  L['7'] = line7;
  L['8'] = s1['10'];
  L['9'] = L['1z'] + L['2b'] + L['3b'] + L['4b'] + L['5b'] + L['6b'] + L['7'] + L['8'];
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
  L['19'] = credit('19');
  const s3 = { '1': credit('s3-1'), '5a': credit('s3-5a'), '6a': credit('s3-6a') };
  s3['8'] = s3['1'] + s3['5a'] + s3['6a'];
  L['20'] = s3['8'];
  L['21'] = L['19'] + L['20'];
  L['22'] = Math.max(0, L['18'] - L['21']);
  L['23'] = s2['21'];
  L['24'] = L['22'] + L['23'];
  // Schedule A — only when itemizing.
  const mortgage = sum((sit.itemizedItems || []).filter((x) => x.line === 'a-8a'));
  const gifts = sum(sit.charitable), cash = sum(sit.charitable.filter((x) => x.cash));
  const cashShare = gifts ? cash / gifts : 0;
  const a = R.usedStandard ? null : { '5e': R.saltAllowed || 0, '8a': mortgage, '11': (R.charitableDeduction || 0) * cashShare, '12': (R.charitableDeduction || 0) * (1 - cashShare), carry: R.charitableCarry || 0, '16': (sit.otherItemized || 0) - mortgage, limit: R.limitReduction || 0 };
  if (a) { a['7'] = a['5e']; a['17'] = a['7'] + a['8a'] + a['11'] + a['12'] + a['16'] - a.limit; }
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
.f1040 .fplan{background:#0f2535;color:#fff;font-weight:700;text-align:center;padding:7px 10px;font-size:15px;letter-spacing:.02em}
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
.f1040.f2{max-width:1000px}
.f1040.f2 td.v{width:112px}
.f1040 tr.h td{font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.03em;background:#fff;border-bottom:1px solid #111;font-family:Arial,sans-serif;text-align:right}
.f1040 td.v.c{background:#fff;color:#555}.f1040 td.v.c.dn{color:#1a7a3c}.f1040 td.v.c.up{color:#b80008}
.f1040 .fsched small{font-weight:400;font-size:10px}
`;

// ------------------------------------------------------------------ rendering (one draft, or side by side)
// A row: [line, description, F => value, { t: total row, skip: hide when every column is 0 }].
const v0 = (x) => x !== null && Math.abs(r0(x)) > 0;
// Email version: one lean table (email clients drop <style> blocks and CSS grid; the email service caps
// the size, so cells use attributes and the table's own font rather than per-cell styles).
const E = { sec: 'background:#eee;border-top:2px solid #111;font-weight:bold;font-size:13px;' };

const byLabel = (Fs, pick) => [...new Set(Fs.flatMap((F) => pick(F).map((x) => x.label)))]
  .map((label) => ({ label, get: (F) => pick(F).filter((x) => x.label === label).reduce((t, x) => t + x.amount, 0) }));

function rowsHTML(Fs, rows, email = false) {
  const two = Fs.length > 1;
  if (email) {
    return rows.filter(Boolean).map(([n, d, get, o = {}]) => {
      const vals = get === null ? Fs.map(() => null) : Fs.map(get);
      if (o.skip && vals.every((x) => !v0(x))) return '';
      const B = (x) => (o.t ? `<b>${x}</b>` : x);
      const diff = two && vals[0] !== null && vals[1] !== null ? r0(vals[1]) - r0(vals[0]) : null;
      const chg = diff ? `<font color="${(diff < 0) !== !!o.up ? '#1a7a3c' : '#b80008'}">${diff > 0 ? '+' : '−'}${Math.abs(diff).toLocaleString('en-US')}</font>` : '';
      return `<tr><td align="right"><b>${esc(n)}</b></td><td>${B(d)}</td>${vals.map((x) => `<td align="right">${x === null ? '' : B(fmt(x))}</td>`).join('')}${two ? `<td align="right">${chg}</td>` : ''}</tr>`;
    }).join('');
  }
  return rows.filter(Boolean).map(([n, d, get, o = {}]) => {
    const vals = get === null ? Fs.map(() => null) : Fs.map(get);
    if (o.skip && vals.every((x) => x === null || !v0(x))) return '';
    const cells = vals.map((x) => `<td class="v">${x === null ? '' : fmt(x)}</td>`).join('');
    const diff = two && vals[0] !== null && vals[1] !== null ? r0(vals[1]) - r0(vals[0]) : null;
    const good = o.up ? diff > 0 : diff < 0;
    const chg = two ? `<td class="v c${diff && good ? ' dn' : diff ? ' up' : ''}">${diff ? (diff > 0 ? '+' : '−') + Math.abs(diff).toLocaleString('en-US') : ''}</td>` : '';
    return `<tr class="${o.t ? 't' : ''}"><td class="n">${esc(n)}</td><td class="d">${d}</td>${cells}${chg}</tr>`;
  }).join('');
}

/**
 * The HTML for a draft (one result) or a side-by-side comparison (two results: no planning, plan).
 * info: { name, spouse, filingStatus, year, stateName, scenario, basis, columns: [label, label] }
 */
export function form1040HTML(resIn, info, { email = false } = {}) {
  const list = Array.isArray(resIn) ? resIn : [resIn];
  const Fs = list.map(form1040Lines);
  const two = Fs.length > 1;
  const L = (k) => (F) => F.lines[k];
  const S = (sch, k) => (F) => (F.schedules[sch] ? F.schedules[sch][k] || 0 : null);
  const draft = 'DRAFT — FOR ILLUSTRATION ONLY. NOT A TAX RETURN. DO NOT FILE OR USE FOR ANY TAX PURPOSE.';
  const fsBox = Object.entries(FS).map(([k, v]) => `<span>${k === info.filingStatus ? '☒' : '☐'} ${esc(v)}</span>`).join('');
  const head = two ? `<tr class="h"><td></td><td></td>${(info.columns || ['Without planning', 'With planning']).map((c) => `<td class="v">${esc(c)}</td>`).join('')}<td class="v c">Change</td></tr>` : '';
  const cols = 2 + Fs.length + (two ? 1 : 0);
  const eHead = two ? `<tr><td></td><td></td>${[...(info.columns || ['Without planning', 'With planning']), 'Change'].map((c) => `<td align="right"><b>${esc(c)}</b></td>`).join('')}</tr>` : '';
  const table = (rows) => (email ? `${eHead}${rowsHTML(Fs, rows, true)}` : `<table>${head}${rowsHTML(Fs, rows)}</table>`);
  const sec = (label, rows) => (email ? `<tr><td colspan="${cols}" style="${E.sec}">${label}</td></tr>${table(rows)}` : `<div class="fsec"><div class="fsl">${label}</div>${table(rows)}</div>`);
  const schedHead = (t) => (email ? `<tr><td colspan="${cols}" style="${E.sec}">${t}</td></tr>` : `<div class="fsched">${t}</div>`);
  const income = [
    ['1a', 'Total amount from Form(s) W-2, box 1', L('1a')],
    ['1z', 'Add lines 1a through 1h', L('1z'), { t: true }],
    ['2b', 'Taxable interest', L('2b')],
    ['3a', 'Qualified dividends', L('3a')],
    ['3b', 'Ordinary dividends', L('3b')],
    ['4a', 'IRA distributions', L('4a')],
    ['4b', 'Taxable amount', L('4b')],
    ['5a', 'Pensions and annuities', L('5a')],
    ['5b', 'Taxable amount', L('5b')],
    ['6a', 'Social security benefits', L('6a')],
    ['6b', 'Taxable amount', L('6b')],
    ['7', 'Capital gain or (loss). Attach Schedule D', L('7')],
    ['8', 'Additional income from Schedule 1, line 10', L('8')],
    ['9', 'Total income. Add lines 1z, 2b, 3b, 4b, 5b, 6b, 7 and 8', L('9'), { t: true }],
    ['10', 'Adjustments to income from Schedule 1, line 26', L('10')],
    ['11', 'Adjusted gross income. Subtract line 10 from line 9', L('11'), { t: true }],
  ];
  const deductions = [
    ['12', two ? 'Standard deduction or itemized deductions (Schedule A)' : Fs[0].usedStandard ? 'Standard deduction' : 'Itemized deductions (Schedule A)', L('12')],
    ['13a', 'Qualified business income deduction (Form 8995 or 8995-A)', L('13a')],
    ['13b', 'Additional deductions from Schedule 1-A <small>(senior deduction)</small>', L('13b')],
    ['14', 'Add lines 12, 13a and 13b', L('14')],
    ['15', 'Taxable income. Subtract line 14 from line 11. If zero or less, enter -0-', L('15'), { t: true }],
  ];
  const tax = [
    ['16', 'Tax', L('16')],
    ['17', 'Amount from Schedule 2, line 3', L('17')],
    ['18', 'Add lines 16 and 17', L('18')],
    ['19', 'Child tax credit or credit for other dependents', L('19')],
    ['20', 'Amount from Schedule 3, line 8', L('20')],
    ['21', 'Add lines 19 and 20', L('21')],
    ['22', 'Subtract line 21 from line 18', L('22')],
    ['23', 'Other taxes, including self-employment tax, from Schedule 2, line 21', L('23')],
    ['24', 'Total tax. Add lines 22 and 23', L('24'), { t: true }],
    ...(info.estimates > 0 || info.withheld > 0 ? [
      ['25d', 'Federal income tax withheld', () => info.withheld || 0],
      ['26', `Estimated tax payments${(info.quarters || []).some((x) => x.amount) ? ` <small>(${info.quarters.map((x) => `Q${x.q} ${fmt(x.amount)}`).join(' · ')})</small>` : ''}`, () => info.estimates || 0],
      ['33', 'Total payments', () => (info.withheld || 0) + (info.estimates || 0), { t: true }],
      ['34', 'Amount overpaid (refund)', (F) => Math.max(0, (info.withheld || 0) + (info.estimates || 0) - F.lines['24']), { up: true }],
      ['37', 'Amount you owe', (F) => Math.max(0, F.lines['24'] - (info.withheld || 0) - (info.estimates || 0)), { t: true }],
    ] : [['25–33', 'Payments and withholding <small>(not in the intake)</small>', null]]),
  ];
  const any = (get) => Fs.some((F) => v0(get(F)));
  const sched = [];
  const losses = byLabel(Fs, (F) => F.schedules.s1.losses);
  const adj = byLabel(Fs, (F) => F.schedules.s1.adj);
  if (any(S('s1', '10')) || any(S('s1', '26')) || losses.length) sched.push(`${schedHead(`Schedule 1 — Additional Income and Adjustments to Income`)}${table([
    ['1', 'Taxable refunds of state and local income taxes', S('s1', '1'), { skip: true }],
    ['2a', 'Alimony received', S('s1', '2a'), { skip: true }],
    ['3', 'Business income or (loss). Attach Schedule C', S('s1', '3'), { skip: true }],
    ['5', 'Rental real estate, royalties, partnerships, S corporations (Schedule E)', S('s1', '5')],
    ['', '<small>S corporation / partnership income (K-1)</small>', S('s1', 'k1'), { skip: true }],
    ['', '<small>Rental, royalties and other income</small>', S('s1', 'other'), { skip: true }],
    ...losses.map((x) => ['', `<small>${esc(x.label)}</small>`, x.get]),
    ['7', 'Unemployment compensation', S('s1', '7'), { skip: true }],
    ['8b', 'Gambling winnings', S('s1', '8b'), { skip: true }],
    ['10', 'Additional income. Combine lines 1 through 9', S('s1', '10'), { t: true }],
    ['11', 'Educator expenses', S('s1', '11'), { skip: true }],
    ['13', 'Health savings account deduction (Form 8889)', S('s1', '13'), { skip: true }],
    ['15', 'Deductible part of self-employment tax (Schedule SE)', S('s1', '15'), { skip: true }],
    ['16', 'Self-employed SEP, SIMPLE and qualified plans', S('s1', '16'), { skip: true }],
    ['17', 'Self-employed health insurance deduction', S('s1', '17'), { skip: true }],
    ['19a', 'Alimony paid', S('s1', '19a'), { skip: true }],
    ['20', 'IRA deduction', S('s1', '20'), { skip: true }],
    ['21', 'Student loan interest deduction', S('s1', '21'), { skip: true }],
    ...adj.map((x) => ['24z', `Other adjustments: ${esc(x.label || 'deduction')}`, x.get]),
    ['26', 'Adjustments to income. Add lines 11 through 25', S('s1', '26'), { t: true }],
  ])}`);
  if (any(S('s2', '3')) || any(S('s2', '21'))) sched.push(`${schedHead(`Schedule 2 — Additional Taxes`)}${table([
    ['2', 'Alternative minimum tax (Form 6251)', S('s2', '2'), { skip: true }],
    ['3', 'Add lines 1z and 2', S('s2', '3'), { t: true }],
    ['4', 'Self-employment tax (Schedule SE)', S('s2', '4'), { skip: true }],
    ['11', 'Additional Medicare Tax (Form 8959)', S('s2', '11'), { skip: true }],
    ['12', 'Net investment income tax (Form 8960)', S('s2', '12'), { skip: true }],
    ['21', 'Total other taxes', S('s2', '21'), { t: true }],
  ])}`);
  if (any(S('s3', '8'))) sched.push(`${schedHead(`Schedule 3 — Additional Credits and Payments`)}${table([
    ['1', 'Foreign tax credit', S('s3', '1'), { skip: true }],
    ['5a', 'Residential clean energy credit (Form 5695)', S('s3', '5a'), { skip: true }],
    ['6a', 'General business and other credits', S('s3', '6a'), { skip: true }], ['8', 'Total nonrefundable credits', S('s3', '8'), { t: true }]])}`);
  if (Fs.some((F) => F.schedules.a)) sched.push(`${schedHead(`Schedule A — Itemized Deductions${two ? ' <small>(blank where the standard deduction is taken)</small>' : ''}`)}${table([
    ['5e', 'State and local taxes (limited)', S('a', '5e')],
    ['7', 'Total taxes you paid', S('a', '7')],
    ['8a', 'Home mortgage interest', S('a', '8a'), { skip: true }],
    ['11', 'Gifts by cash or check <small>(after AGI limits and the 0.5% floor)</small>', S('a', '11'), { skip: true }],
    ['12', 'Gifts by other than cash or check <small>(after AGI limits and the 0.5% floor)</small>', S('a', '12'), { skip: true }],
    ['', '<small>Charitable carryforward to future years</small>', S('a', 'carry'), { skip: true }],
    ['16', 'Other itemized deductions', S('a', '16'), { skip: true }],
    ['', '<small>Limitation on itemized deductions (37% bracket)</small>', (F) => { const v = S('a', 'limit')(F); return v === null ? null : -v; }, { skip: true }],
    ['17', 'Total itemized deductions', S('a', '17'), { t: true }],
  ])}`);
  if (any(S('d', '7')) || any(S('d', '15')) || any(S('d', '12'))) sched.push(`${schedHead(`Schedule D — Capital Gains and Losses`)}${table([
    ['7', 'Net short-term capital gain or (loss)', S('d', '7')],
    ['8b', 'Long-term capital gains', S('d', 'ltcg'), { skip: true }],
    ['12', 'Long-term losses (K-1 and other)', S('d', '12'), { skip: true }],
    ['15', 'Net long-term capital gain or (loss)', S('d', '15')],
    ['16', 'Combine lines 7 and 15', S('d', '16'), { t: true }],
    ['21', 'Loss allowed this year (limited to $3,000)', S('d', '21'), { skip: true }],
    ['', '<small>Capital loss carryover to future years</small>', S('d', 'carry'), { skip: true }],
  ])}`);
  if (any((F) => F.schedules.s1a)) sched.push(`${schedHead(`Schedule 1-A — Additional Deductions`)}${table([['', 'Enhanced deduction for seniors (age 65+)', (F) => F.schedules.s1a, { t: true }]])}`);
  if (any(S('qbi', '15'))) sched.push(`${schedHead(`Form 8995 / 8995-A — Qualified Business Income Deduction`)}${table([['15', 'Qualified business income deduction', S('qbi', '15'), { t: true }]])}`);
  if (any(S('se', '12'))) sched.push(`${schedHead(`Schedule SE — Self-Employment Tax`)}${table([
    ['6', 'Net earnings from self-employment', S('se', '6')], ['12', 'Self-employment tax', S('se', '12'), { t: true }], ['13', 'Deduction for one-half of self-employment tax', S('se', '13')]])}`);
  if (info.stateName) sched.push(`${schedHead(`${esc(info.stateName)} — State Return (summary)`)}${table([
    ['', 'State taxable income', (F) => (F.state ? F.state.taxable || 0 : 0)], ['', 'State income tax', (F) => (F.state ? F.state.tax || 0 : 0), { t: true }]])}`);

  if (email) {
    return `<table cellpadding="3" cellspacing="0" style="width:100%;max-width:${two ? 820 : 680}px;border:1px solid #111;border-collapse:collapse;margin:0 auto 24px;background:#fff;font:12px Arial,sans-serif;color:#111;">
      <tr><td colspan="${cols}" style="background:#b80008;color:#fff;font:bold 12px Arial,sans-serif;text-align:center;padding:7px;">${draft}</td></tr>
      ${info.title ? `<tr><td colspan="${cols}" style="background:#0f2535;color:#fff;font:bold 15px Arial,sans-serif;text-align:center;padding:8px;">${esc(info.title)}</td></tr>` : ''}
      <tr><td colspan="${cols}" style="padding:8px;font:12px Arial,sans-serif;color:#111;border-bottom:2px solid #111;"><b style="font-size:20px;">Form 1040 · ${esc(info.year)}</b> &nbsp;U.S. Individual Income Tax Return<br>${esc(info.scenario)}${info.basis ? ` · ${esc(info.basis)}` : ''}<br>${esc(info.name || '')} · ${esc(FS[info.filingStatus] || '')} · SSN XXX-XX-XXXX</td></tr>
      ${sec('Income', income)}${sec('Deductions', deductions)}${sec('Tax and Credits', tax)}${sched.join('')}
      <tr><td colspan="${cols}" style="padding:7px;font:10px Arial,sans-serif;color:#333;border-top:1px solid #111;">${draft}</td></tr></table>`;
  }
  return `<div class="f1040${two ? ' f2' : ''}"><div class="fw"><span>DRAFT</span></div><div class="fb">
    <div class="fdraft">${draft}</div>
    ${info.title ? `<div class="fplan">${esc(info.title)}</div>` : ''}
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
