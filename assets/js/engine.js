/**
 * HomeCareRateMath calculation engine.
 *
 * Pure functions only: inputs in, numbers out, no DOM. Every formula here is
 * written out on /methodology/ so a result can be checked by hand.
 *
 * Units: money is U.S. dollars, time is hours, rates are dollars per hour.
 */

export const DEFAULTS = {
  payrollTaxes: 10.5, // employer FICA 7.65% + FUTA 0.6% + state UI (~2-3%)
  workersComp: 8.5, // non-medical home care is a high-rate class
  paidTravel: 6, // paid, unbillable time as a share of billed hours
  mileage: 0.7, // mileage cost per billed hour
  overhead: 12000, // monthly indirect overhead
  hours: 1600, // monthly billed hours
  targetMargin: 15, // operating margin target, % of revenue
};

export const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

const safe = (value, fallback = 0) => (Number.isFinite(Number(value)) ? Number(value) : fallback);

export const round2 = (value) => (Number.isFinite(value) ? Math.round(value * 100) / 100 : value);

export function fmtMoney(value, digits = 2) {
  if (!Number.isFinite(value)) return "—";
  const sign = value < 0 ? "−" : "";
  return `${sign}$${Math.abs(value).toLocaleString("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })}`;
}

export function fmtPct(value, digits = 1) {
  if (!Number.isFinite(value)) return "—";
  return `${value.toFixed(digits)}%`;
}

/* ------------------------------------------------------------------ *
 * 1. Cost per billed hour
 * ------------------------------------------------------------------ */

/**
 * What one billed hour of care costs the agency before overhead.
 *
 *   wage per billed hour = wage x (1 + paid travel share)
 *   burden               = wage per billed hour x (payroll taxes + workers' comp)
 *   mileage              = miles cost carried per billed hour
 *
 * The travel uplift is the piece owners most often forget: a caregiver paid for
 * 40 hours who bills 37.5 produces 37.5 billed hours of revenue for 40 hours of
 * wages, so the wage cost of a *billed* hour is higher than the hourly wage.
 */
export function variableCostPerHour({
  wage = 0,
  payrollTaxes = DEFAULTS.payrollTaxes,
  workersComp = DEFAULTS.workersComp,
  paidTravel = DEFAULTS.paidTravel,
  mileage = DEFAULTS.mileage,
} = {}) {
  const base = Math.max(0, safe(wage));
  const travelUplift = clamp(safe(paidTravel), 0, 100) / 100;
  const burden = (clamp(safe(payrollTaxes), 0, 100) + clamp(safe(workersComp), 0, 100)) / 100;
  const wageWithTravel = base * (1 + travelUplift);
  const burdenCost = wageWithTravel * burden;
  return {
    baseWage: base,
    wageWithTravel,
    burdenCost,
    mileage: Math.max(0, safe(mileage)),
    total: wageWithTravel + burdenCost + Math.max(0, safe(mileage)),
    burdenPct: burden * 100,
    travelPct: travelUplift * 100,
  };
}

/* ------------------------------------------------------------------ *
 * 2. Payer P&L
 * ------------------------------------------------------------------ */

/**
 * Full payer-level profit and loss for one rate, one wage and one month.
 */
export function payerPL({
  rate = 0,
  wage = 0,
  payrollTaxes = DEFAULTS.payrollTaxes,
  workersComp = DEFAULTS.workersComp,
  paidTravel = DEFAULTS.paidTravel,
  mileage = DEFAULTS.mileage,
  overhead = DEFAULTS.overhead,
  hours = DEFAULTS.hours,
  targetMargin = DEFAULTS.targetMargin,
} = {}) {
  const billedHours = Math.max(0, safe(hours));
  const payerRate = Math.max(0, safe(rate));
  const fixed = Math.max(0, safe(overhead));
  const cost = variableCostPerHour({ wage, payrollTaxes, workersComp, paidTravel, mileage });
  const overheadPerHour = billedHours > 0 ? fixed / billedHours : 0;
  const costPerHour = cost.total + overheadPerHour;
  const marginPerHour = payerRate - costPerHour;
  const revenue = payerRate * billedHours;
  const profit = marginPerHour * billedHours;
  const marginPct = payerRate > 0 ? (marginPerHour / payerRate) * 100 : NaN;
  const contributionPerHour = payerRate - cost.total;
  const target = clamp(safe(targetMargin), 0, 95) / 100;
  const requiredRate = target < 1 ? costPerHour / (1 - target) : NaN;

  return {
    ...cost,
    rate: payerRate,
    hours: billedHours,
    overhead,
    overheadPerHour,
    costPerHour,
    marginPerHour,
    contributionPerHour,
    revenue,
    profit,
    marginPct,
    breakEvenRate: costPerHour,
    requiredRate,
    // Billed hours that cover fixed overhead at this rate and wage.
    breakEvenHours: contributionPerHour > 0 ? fixed / contributionPerHour : NaN,
    laborShare: payerRate > 0 ? (cost.wageWithTravel / payerRate) * 100 : NaN,
    targetMargin: clamp(safe(targetMargin), 0, 95),
  };
}

/* ------------------------------------------------------------------ *
 * 3. Rate <-> wage
 * ------------------------------------------------------------------ */

/** Highest caregiver wage a given rate can support at a target margin. */
export function affordableWage({
  rate = 0,
  targetMargin = DEFAULTS.targetMargin,
  payrollTaxes = DEFAULTS.payrollTaxes,
  workersComp = DEFAULTS.workersComp,
  paidTravel = DEFAULTS.paidTravel,
  mileage = DEFAULTS.mileage,
  overhead = DEFAULTS.overhead,
  hours = DEFAULTS.hours,
} = {}) {
  const payerRate = Math.max(0, safe(rate));
  const target = clamp(safe(targetMargin), 0, 95) / 100;
  const travelUplift = 1 + clamp(safe(paidTravel), 0, 100) / 100;
  const burden = 1 + (clamp(safe(payrollTaxes), 0, 100) + clamp(safe(workersComp), 0, 100)) / 100;
  const overheadPerHour = safe(hours) > 0 ? Math.max(0, safe(overhead)) / safe(hours) : 0;
  const available = payerRate * (1 - target) - Math.max(0, safe(mileage)) - overheadPerHour;
  const wage = available / (travelUplift * burden);
  return Number.isFinite(wage) ? Math.max(0, wage) : NaN;
}

/** Rate needed to pay a given wage and still hit a target margin. */
export function requiredRate({
  wage = 0,
  targetMargin = DEFAULTS.targetMargin,
  payrollTaxes = DEFAULTS.payrollTaxes,
  workersComp = DEFAULTS.workersComp,
  paidTravel = DEFAULTS.paidTravel,
  mileage = DEFAULTS.mileage,
  overhead = 0,
  hours = 1,
} = {}) {
  const cost = variableCostPerHour({ wage, payrollTaxes, workersComp, paidTravel, mileage });
  const perHourOverhead = safe(hours) > 0 ? Math.max(0, safe(overhead)) / safe(hours) : 0;
  const target = clamp(safe(targetMargin), 0, 95) / 100;
  const costPerHour = cost.total + perHourOverhead;
  const rate = target < 1 ? costPerHour / (1 - target) : NaN;
  return { costPerHour, rate: Number.isFinite(rate) ? rate : NaN };
}

/* ------------------------------------------------------------------ *
 * 4. Payer mix
 * ------------------------------------------------------------------ */

/**
 * Blended margin for a book of business split between private pay and Medicaid.
 *
 *   revenue/hr  = p x private + (1 - p) x medicaid
 *   profit      = (revenue/hr - variable cost/hr) x hours - overhead
 *
 * The break-even private share solves profit = 0 for p.
 */
export function payerMix({
  privateRate = 0,
  medicaidRate = 0,
  variableCost = 0,
  overhead = DEFAULTS.overhead,
  hours = DEFAULTS.hours,
  privateShare = 30,
} = {}) {
  const rp = Math.max(0, safe(privateRate));
  const rm = Math.max(0, safe(medicaidRate));
  const vc = Math.max(0, safe(variableCost));
  const fixed = Math.max(0, safe(overhead));
  const h = Math.max(0, safe(hours));
  const p = clamp(safe(privateShare), 0, 100) / 100;

  const blended = p * rp + (1 - p) * rm;
  const marginPerHour = blended - vc;
  const profit = marginPerHour * h - fixed;
  const revenue = blended * h;
  const breakEvenProfitPerHour = h > 0 ? fixed / h : 0;
  const medicaidProfit = (rm - vc) * h - fixed;
  const privateProfit = (rp - vc) * h - fixed;

  let breakEvenShare = NaN;
  if (rp !== rm) {
    const needed = vc + breakEvenProfitPerHour; // revenue per hour that breaks even
    breakEvenShare = ((needed - rm) / (rp - rm)) * 100;
  }

  return {
    blendedRate: blended,
    marginPerHour,
    profit,
    revenue,
    medicaidProfit,
    privateProfit,
    breakEvenShare,
    breakEvenProfitPerHour,
    variableCost: vc,
  };
}

/* ------------------------------------------------------------------ *
 * 5. State row metrics (used by the lookup table and state pages)
 * ------------------------------------------------------------------ */

/**
 * Summarises one state: what the Medicaid rate leaves for wages, how it compares
 * with the private-pay median and with the BLS median aide wage.
 */
export function stateMetrics(state, opts = {}) {
  const rate = state && Number.isFinite(state.pcAgency) ? state.pcAgency : null;
  const targetMargin = opts.targetMargin ?? DEFAULTS.targetMargin;
  const wage = rate ? affordableWage({ rate, targetMargin, ...opts }) : NaN;
  const medianWage = state ? state.aideWageMedian : NaN;
  return {
    rate,
    affordableWage: wage,
    wageVsMarket: Number.isFinite(wage) && Number.isFinite(medianWage) ? wage - medianWage : NaN,
    privatePayGap:
      rate && state && Number.isFinite(state.privatePay) ? state.privatePay - rate : NaN,
    rateVsPrivatePct:
      rate && state && Number.isFinite(state.privatePay) ? (rate / state.privatePay) * 100 : NaN,
  };
}
