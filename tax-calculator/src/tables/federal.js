// Federal tax parameters by tax year. To add a year: copy the latest block, update every number
// from that year's IRS Revenue Procedure, and add a test case in tests/tax-law.test.js.
//
// Brackets are [threshold, rate] pairs: the rate applies to taxable income above the threshold.

export const FEDERAL = {
  // 2025 (v1.22.0): for the intake's prior-year "Calculate tax" (2025 income). OBBBA changes that start in
  // 2026 (0.5% charitable floor, 2/37 itemized limit, $400 minimum QBI deduction, wider QBI phase-in,
  // AMT 50% phase-out) are not in 2025's tables.
  2025: {
    year: 2025,
    revProc: 'Rev. Proc. 2024-40',
    sources: [
      'Rev. Proc. 2024-40 (2025 inflation adjustments)',
      'IRC as amended by P.L. 119-21 (OBBBA): 2025 standard deduction, SALT cap $40,000, senior deduction',
      'SSA: 2025 contribution and benefit base $176,100',
    ],
    ordinaryBrackets: {
      mfj: [[0, 0.10], [23850, 0.12], [96950, 0.22], [206700, 0.24], [394600, 0.32], [501050, 0.35], [751600, 0.37]],
      single: [[0, 0.10], [11925, 0.12], [48475, 0.22], [103350, 0.24], [197300, 0.32], [250525, 0.35], [626350, 0.37]],
      hoh: [[0, 0.10], [17000, 0.12], [64850, 0.22], [103350, 0.24], [197300, 0.32], [250500, 0.35], [626350, 0.37]],
      mfs: [[0, 0.10], [11925, 0.12], [48475, 0.22], [103350, 0.24], [197300, 0.32], [250525, 0.35], [375800, 0.37]],
    },
    capitalGains: {
      mfj: { zeroMax: 96700, fifteenMax: 600050 },
      single: { zeroMax: 48350, fifteenMax: 533400 },
      hoh: { zeroMax: 64750, fifteenMax: 566700 },
      mfs: { zeroMax: 48350, fifteenMax: 300000 },
    },
    standardDeduction: { mfj: 31500, single: 15750, hoh: 23625, mfs: 15750 },
    agedDeduction: { married: 1600, unmarried: 2000 },
    seniorDeduction: { perPerson: 6000, threshold: { mfj: 150000, single: 75000, hoh: 75000, mfs: null }, rate: 0.06 },
    salt: {
      cap: { mfj: 40000, single: 40000, hoh: 40000, mfs: 20000 },
      threshold: { mfj: 500000, single: 500000, hoh: 500000, mfs: 250000 },
      floor: { mfj: 10000, single: 10000, hoh: 10000, mfs: 5000 },
      rate: 0.30,
    },
    charitable: { agiFloorPct: 0, cashLimitPct: 0.60, propertyLimitPct: 0.30, carryforwardYears: 5 },
    itemizedLimitFraction: 0,
    niit: { rate: 0.038, threshold: { mfj: 250000, single: 200000, hoh: 200000, mfs: 125000 } },
    additionalMedicare: { rate: 0.009, threshold: { mfj: 250000, single: 200000, hoh: 200000, mfs: 125000 } },
    selfEmployment: { wageBase: 176100, ssRate: 0.124, medicareRate: 0.029, netEarningsFactor: 0.9235 },
    amt: {
      exemption: { mfj: 137000, single: 88100, hoh: 88100, mfs: 68500 },
      phaseoutStart: { mfj: 1252700, single: 626350, hoh: 626350, mfs: 626350 },
      phaseoutRate: 0.25,
      rate28Threshold: { mfj: 239100, single: 239100, hoh: 239100, mfs: 119550 },
    },
    qbi: {
      rate: 0.20,
      threshold: { mfj: 394600, single: 197300, hoh: 197300, mfs: 197300 },
      phaseInRange: { mfj: 100000, single: 50000, hoh: 50000, mfs: 50000 },
      minimumDeduction: 0, minimumQbi: Infinity,
    },
    excessBusinessLoss: { mfj: 626000, single: 313000, hoh: 313000, mfs: 313000 },
    capitalLossLimit: 3000,
    generalBusinessCredit: { floor: 25000, pct: 0.25 },
  },
  2026: {
    year: 2026,
    sources: [
      'Rev. Proc. 2025-32 (2026 inflation adjustments)',
      'IRC as amended by P.L. 119-21 ("One Big Beautiful Bill Act", OBBBA)',
    ],
    ordinaryBrackets: {
      mfj: [[0, 0.10], [24800, 0.12], [100800, 0.22], [211400, 0.24], [403550, 0.32], [512450, 0.35], [768700, 0.37]],
      single: [[0, 0.10], [12400, 0.12], [50400, 0.22], [105700, 0.24], [201775, 0.32], [256225, 0.35], [640600, 0.37]],
      hoh: [[0, 0.10], [17700, 0.12], [67450, 0.22], [105700, 0.24], [201750, 0.32], [256200, 0.35], [640600, 0.37]],
      mfs: [[0, 0.10], [12400, 0.12], [50400, 0.22], [105700, 0.24], [201775, 0.32], [256225, 0.35], [384350, 0.37]],
    },
    // Top of the 0% and 15% capital-gain rate brackets (Rev. Proc. 2025-32 §3.03).
    capitalGains: {
      mfj: { zeroMax: 98900, fifteenMax: 613700 },
      single: { zeroMax: 49450, fifteenMax: 545500 },
      hoh: { zeroMax: 66200, fifteenMax: 579600 },
      mfs: { zeroMax: 49450, fifteenMax: 306850 },
    },
    standardDeduction: { mfj: 32200, single: 16100, hoh: 24150, mfs: 16100 },
    // Additional standard deduction per person 65 or older (§63(f)).
    agedDeduction: { married: 1650, unmarried: 2050 },
    // OBBBA §70103 deduction for seniors (2025–2028): $6,000 per person 65+, reduced by 6% of
    // MAGI over the threshold. Available whether or not the taxpayer itemizes; not for married filing separately.
    seniorDeduction: { perPerson: 6000, threshold: { mfj: 150000, single: 75000, hoh: 75000, mfs: null }, rate: 0.06 },
    // State and local tax deduction cap (§164(b)(7) as amended by OBBBA): $40,400 for 2026,
    // reduced by 30% of MAGI over $505,000, but not below $10,000 (half of each for married filing separately).
    salt: {
      cap: { mfj: 40400, single: 40400, hoh: 40400, mfs: 20200 },
      threshold: { mfj: 505000, single: 505000, hoh: 505000, mfs: 252500 },
      floor: { mfj: 10000, single: 10000, hoh: 10000, mfs: 5000 },
      rate: 0.30,
    },
    charitable: {
      agiFloorPct: 0.005,         // §170(b)(1)(I): only donations above 0.5% of AGI are deductible (2026+)
      cashLimitPct: 0.60,         // §170(b)(1)(G): cash to public charities
      propertyLimitPct: 0.30,     // §170(b)(1)(C): appreciated capital-gain property
      carryforwardYears: 5,
    },
    // §68 as amended by OBBBA: itemized deductions reduced by 2/37 of the lesser of itemized deductions
    // or taxable income (plus itemized deductions) above the start of the 37% bracket.
    itemizedLimitFraction: 2 / 37,
    niit: { rate: 0.038, threshold: { mfj: 250000, single: 200000, hoh: 200000, mfs: 125000 } },
    additionalMedicare: { rate: 0.009, threshold: { mfj: 250000, single: 200000, hoh: 200000, mfs: 125000 } },
    selfEmployment: { wageBase: 184500, ssRate: 0.124, medicareRate: 0.029, netEarningsFactor: 0.9235 },
    amt: {
      exemption: { mfj: 140200, single: 90100, hoh: 90100, mfs: 70100 },
      phaseoutStart: { mfj: 1000000, single: 500000, hoh: 500000, mfs: 500000 },
      phaseoutRate: 0.50,          // OBBBA: 50% for 2026 onward
      rate28Threshold: { mfj: 244500, single: 244500, hoh: 244500, mfs: 122250 }, // excess AMTI taxed at 28% above this
    },
    qbi: {
      rate: 0.20,
      threshold: { mfj: 403500, single: 201750, hoh: 201750, mfs: 201775 },
      phaseInRange: { mfj: 150000, single: 75000, hoh: 75000, mfs: 75000 },
      minimumDeduction: 400, minimumQbi: 1000,   // OBBBA §70105, 2026+
    },
    excessBusinessLoss: { mfj: 512000, single: 256000, hoh: 256000, mfs: 256000 },   // Rev. Proc. 2025-32 §3.31
    capitalLossLimit: 3000,
    // General business credit limitation (§38(c)(1)): credits can't reduce tax below 25% of
    // net regular tax over $25,000. The energy credit is a "specified credit", so the tentative
    // minimum tax prong is treated as zero (§38(c)(4)).
    generalBusinessCredit: { floor: 25000, pct: 0.25 },
  },
  2027: {
    year: 2027,
    revProc: 'Rev. Proc. 2026-35',
    sources: [
      'Rev. Proc. 2026-35 (2027 inflation adjustments; IRS release IR-2026-133, Nov. 5, 2026)',
      'IRC as amended by P.L. 119-21 (OBBBA): SALT cap and threshold 101% of 2026 (§164(b)(7))',
      'SSA: 2027 contribution and benefit base $192,300',
    ],
    ordinaryBrackets: {
      mfj: [[0, 0.10], [25600, 0.12], [104050, 0.22], [218250, 0.24], [416650, 0.32], [529100, 0.35], [793650, 0.37]],
      single: [[0, 0.10], [12800, 0.12], [52025, 0.22], [109125, 0.24], [208325, 0.32], [264550, 0.35], [661375, 0.37]],
      hoh: [[0, 0.10], [18250, 0.12], [69650, 0.22], [109100, 0.24], [208300, 0.32], [264550, 0.35], [661350, 0.37]],
      mfs: [[0, 0.10], [12800, 0.12], [52025, 0.22], [109125, 0.24], [208325, 0.32], [264550, 0.35], [396825, 0.37]],
    },
    capitalGains: {
      mfj: { zeroMax: 102100, fifteenMax: 633600 },
      single: { zeroMax: 51050, fifteenMax: 563200 },
      hoh: { zeroMax: 68350, fifteenMax: 598400 },
      mfs: { zeroMax: 51050, fifteenMax: 316800 },
    },
    standardDeduction: { mfj: 33200, single: 16600, hoh: 24925, mfs: 16600 },
    agedDeduction: { married: 1700, unmarried: 2100 },
    seniorDeduction: { perPerson: 6000, threshold: { mfj: 150000, single: 75000, hoh: 75000, mfs: null }, rate: 0.06 },
    salt: {
      cap: { mfj: 40804, single: 40804, hoh: 40804, mfs: 20402 },
      threshold: { mfj: 510050, single: 510050, hoh: 510050, mfs: 255025 },
      floor: { mfj: 10000, single: 10000, hoh: 10000, mfs: 5000 },
      rate: 0.30,
    },
    charitable: { agiFloorPct: 0.005, cashLimitPct: 0.60, propertyLimitPct: 0.30, carryforwardYears: 5 },
    itemizedLimitFraction: 2 / 37,
    niit: { rate: 0.038, threshold: { mfj: 250000, single: 200000, hoh: 200000, mfs: 125000 } },
    additionalMedicare: { rate: 0.009, threshold: { mfj: 250000, single: 200000, hoh: 200000, mfs: 125000 } },
    selfEmployment: { wageBase: 192300, ssRate: 0.124, medicareRate: 0.029, netEarningsFactor: 0.9235 },
    amt: {
      exemption: { mfj: 144700, single: 93000, hoh: 93000, mfs: 72350 },
      phaseoutStart: { mfj: 1031900, single: 515950, hoh: 515950, mfs: 515950 },
      phaseoutRate: 0.50,
      rate28Threshold: { mfj: 252500, single: 252500, hoh: 252500, mfs: 126250 },
    },
    qbi: {
      rate: 0.20,
      threshold: { mfj: 416600, single: 208300, hoh: 208300, mfs: 208325 },
      phaseInRange: { mfj: 150000, single: 75000, hoh: 75000, mfs: 75000 },
      minimumDeduction: 415, minimumQbi: 1030,
    },
    excessBusinessLoss: { mfj: 528000, single: 264000, hoh: 264000, mfs: 264000 },
    capitalLossLimit: 3000,
    generalBusinessCredit: { floor: 25000, pct: 0.25 },
  },
};
FEDERAL[2026].revProc = 'Rev. Proc. 2025-32';

// A year the IRS hasn't published yet (or that isn't loaded here): the latest loaded year with its
// inflation-indexed amounts raised by an assumed rate per year, marked `estimated`. Amounts the law
// fixes in dollars (NIIT and Additional Medicare thresholds, the $3,000 capital-loss limit, the senior
// deduction, credit limits) are not indexed. SALT follows the statute (101% a year through 2029, then
// $10,000); the senior deduction ends after 2028.
export const ASSUMED_INFLATION = 0.025;
const roundTo = (x, step) => Math.round(x / step) * step;
function estimatedTables(year) {
  const known = Object.keys(FEDERAL).map(Number).filter((y) => y < year);
  if (!known.length) return null;
  const from = Math.max(...known), B = FEDERAL[from];
  const f = Math.pow(1 + ASSUMED_INFLATION, year - from);
  const ix = (o, step = 50) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v === null ? null : roundTo(v * f, step)]));
  const salt = (() => {
    if (year >= 2030) return { cap: { mfj: 10000, single: 10000, hoh: 10000, mfs: 5000 }, threshold: { mfj: Infinity, single: Infinity, hoh: Infinity, mfs: Infinity }, floor: { ...B.salt.floor }, rate: B.salt.rate };
    const g = Math.pow(1.01, year - from), r = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, Math.round(v * g)]));
    return { cap: r(B.salt.cap), threshold: r(B.salt.threshold), floor: { ...B.salt.floor }, rate: B.salt.rate };
  })();
  return {
    ...B,
    year,
    estimated: true,
    estimatedFrom: from,
    revProc: `estimated from ${B.revProc || from}`,
    sources: [`Estimated: ${from} amounts indexed at ${Math.round(ASSUMED_INFLATION * 1000) / 10}% a year (official ${year} figures not loaded)`],
    ordinaryBrackets: Object.fromEntries(Object.entries(B.ordinaryBrackets).map(([k, br]) => [k, br.map(([t, r]) => [roundTo(t * f, 25), r])])),
    capitalGains: Object.fromEntries(Object.entries(B.capitalGains).map(([k, v]) => [k, ix(v)])),
    standardDeduction: ix(B.standardDeduction),
    agedDeduction: ix(B.agedDeduction),
    seniorDeduction: year <= 2028 ? B.seniorDeduction : { ...B.seniorDeduction, perPerson: 0 },
    salt,
    selfEmployment: { ...B.selfEmployment, wageBase: roundTo(B.selfEmployment.wageBase * f, 300) },
    amt: { ...B.amt, exemption: ix(B.amt.exemption, 100), phaseoutStart: ix(B.amt.phaseoutStart, 100), rate28Threshold: ix(B.amt.rate28Threshold, 100) },
    qbi: { ...B.qbi, threshold: ix(B.qbi.threshold), minimumDeduction: roundTo(B.qbi.minimumDeduction * f, 5), minimumQbi: roundTo(B.qbi.minimumQbi * f, 5) },
    excessBusinessLoss: ix(B.excessBusinessLoss, 1000),
  };
}
const estimates = new Map();

// IRS Uniform Lifetime Table (Treas. Reg. §1.401(a)(9)-9(c), effective 2022).
export const UNIFORM_LIFETIME = {
  72: 27.4, 73: 26.5, 74: 25.5, 75: 24.6, 76: 23.7, 77: 22.9, 78: 22.0, 79: 21.1, 80: 20.2,
  81: 19.4, 82: 18.5, 83: 17.7, 84: 16.8, 85: 16.0, 86: 15.2, 87: 14.4, 88: 13.7, 89: 12.9,
  90: 12.2, 91: 11.5, 92: 10.8, 93: 10.1, 94: 9.5, 95: 8.9, 96: 8.4, 97: 7.8, 98: 7.3, 99: 6.8,
  100: 6.4, 101: 6.0, 102: 5.6, 103: 5.2, 104: 4.9, 105: 4.6,
};

/** Required beginning age under SECURE 2.0 §107: 73 if born 1951–1959, 75 if born 1960 or later. */
export function rmdStartAge(birthYear) {
  if (birthYear <= 1949) return 70.5;
  if (birthYear <= 1950) return 72;
  if (birthYear <= 1959) return 73;
  return 75;
}

export function federalTables(year) {
  let t = FEDERAL[year];
  if (!t) {
    if (!estimates.has(year)) estimates.set(year, estimatedTables(year));
    t = estimates.get(year);
  }
  if (!t) throw new Error(`No federal tax tables for ${year}. Available: ${Object.keys(FEDERAL).join(', ')}`);
  return t;
}

/** Whether a tax year's federal tables are official ones loaded here (else they're an indexed estimate). */
export const hasOfficialTables = (year) => !!FEDERAL[year];
