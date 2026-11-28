/**
 * HomeCareRateMath UI layer.
 *
 * Each calculator page renders a <form data-calculator="..."> whose inputs carry
 * data-field="..." and a results box data-results="...". This file reads the
 * inputs, calls engine.js and writes the result markup. No framework, no network
 * calls except the one state-rate file shared by every page, nothing stored off
 * the device (localStorage only, for the rate sheet).
 */
import {
  DEFAULTS,
  payerPL,
  payerMix,
  affordableWage,
  requiredRate,
  variableCostPerHour,
  stateMetrics,
  fmtMoney,
  fmtPct,
  round2,
} from "./engine.js";

const dataUrl = new URL("../data/state-medicaid-rates.json", import.meta.url);
let DATA = null;

const $ = (root, sel) => root.querySelector(sel);

function money(v, digits = 2) {
  return fmtMoney(v, digits);
}

function fieldEl(form, name) {
  return form.querySelector(`[data-field="${name}"]`);
}

function val(form, name, fallback = 0) {
  const el = fieldEl(form, name);
  if (!el) return fallback;
  const raw = String(el.value ?? "").replace(/[$,%\s]/g, "");
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

function text(form, name, fallback = "") {
  const el = fieldEl(form, name);
  return el ? String(el.value) : fallback;
}

function setVal(form, name, value) {
  const el = fieldEl(form, name);
  if (!el) return;
  el.value = value;
  el.dataset.autofilled = "true";
}

function markTouched(form) {
  form.querySelectorAll("[data-field]").forEach((el) => {
    el.addEventListener("input", () => {
      if (!el.dataset.autofilled) el.dataset.touched = "true";
      delete el.dataset.autofilled;
    });
  });
}

function optionList(selected) {
  if (!DATA) return "";
  const us = `<option value="US"${selected === "US" ? " selected" : ""}>United States — KFF median</option>`;
  const rows = DATA.states
    .map(
      (s) =>
        `<option value="${s.code}"${s.code === selected ? " selected" : ""}>${s.name}${
          s.pcAgency ? ` — ${money(s.pcAgency)}/hr` : " — no rate reported"
        }</option>`
    )
    .join("");
  return us + rows;
}

function stateByCode(code) {
  if (!DATA) return null;
  if (code === "US") {
    return {
      code: "US",
      name: "United States",
      slug: "",
      pcAgency: DATA.national.pcAgencyMedian,
      pcProvider: DATA.national.pcProviderMedian,
      privatePay: DATA.national.privatePayMedian,
      aideWageMedian: DATA.national.aideWageNationalMedian,
      minWage: 7.25,
      national: true,
    };
  }
  return DATA.states.find((s) => s.code === code) || null;
}

function placeholder(text) {
  return `<p class="muted">${text}</p>`;
}

function bars(items) {
  const max = Math.max(...items.map((i) => Math.abs(i.value)), 0.0001);
  return `<div class="bars">${items
    .map((i) => {
      const width = Math.max(2, (Math.abs(i.value) / max) * 100);
      const cls = i.value < 0 ? "bar__fill--danger" : i.tone === "amber" ? "bar__fill--amber" : "";
      return `<div class="bar-row"><span class="bar-row__label">${i.label}</span>
        <span class="bar"><span class="bar__fill ${cls}" style="width:${width.toFixed(1)}%"></span></span>
        <span class="bar-row__value">${i.display}</span></div>`;
    })
    .join("")}</div>`;
}

/* ================================================================== *
 * 1. Payer P&L
 * ================================================================== */

function initPL(form) {
  const out = document.querySelector('[data-results="pl"]');
  if (!out) return;
  const stateSel = fieldEl(form, "state");
  stateSel.innerHTML = optionList("US");

  const assumptions = () => ({
    payrollTaxes: val(form, "payroll-taxes", DEFAULTS.payrollTaxes),
    workersComp: val(form, "workers-comp", DEFAULTS.workersComp),
    paidTravel: val(form, "paid-travel", DEFAULTS.paidTravel),
    mileage: val(form, "mileage", DEFAULTS.mileage),
  });

  function applyState(code, { force = false } = {}) {
    const s = stateByCode(code);
    if (!s) return;
    const payer = text(form, "payer");
    const rateEl = fieldEl(form, "rate");
    const wageEl = fieldEl(form, "wage");
    if (force || payer === "medicaid" || (!rateEl.dataset.touched && payer !== "private")) {
      if (Number.isFinite(s.pcAgency)) rateEl.value = s.pcAgency.toFixed(2);
    }
    if (payer === "private" && Number.isFinite(s.privatePay) && (force || !rateEl.dataset.touched)) {
      rateEl.value = s.privatePay.toFixed(2);
    }
    if (force || !wageEl.dataset.touched) {
      wageEl.value = Number.isFinite(s.aideWageMedian) ? s.aideWageMedian.toFixed(2) : "16.00";
    }
    const hint = document.querySelector("[data-hint='state']");
    if (hint) {
      hint.textContent = s.national
        ? "KFF median across the states that reported a personal care agency rate."
        : `KFF 2026 average payment rate to personal care agencies in ${s.name}: ${
            Number.isFinite(s.pcAgency) ? money(s.pcAgency) + "/hr" : "not reported"
          }.`;
    }
  }

  function compute() {
    const code = text(form, "state", "US");
    const s = stateByCode(code);
    const r = payerPL({
      rate: val(form, "rate"),
      wage: val(form, "wage"),
      ...assumptions(),
      overhead: val(form, "overhead", DEFAULTS.overhead),
      hours: val(form, "hours", DEFAULTS.hours),
      targetMargin: val(form, "target-margin", DEFAULTS.targetMargin),
    });

    const good = r.marginPerHour >= 0;
    const targetGap = r.requiredRate - r.rate;
    const verdict = good
      ? `<div class="verdict verdict--good"><strong>${money(r.marginPerHour)} per billed hour</strong> after labor, mileage and overhead. At ${r.hours.toLocaleString()} billed hours the payer contributes <strong>${money(
          r.profit,
          0
        )}</strong> a month.</div>`
      : `<div class="verdict verdict--bad"><strong>This payer loses ${money(
          Math.abs(r.marginPerHour)
        )} per billed hour.</strong> At ${r.hours.toLocaleString()} billed hours that is <strong>${money(
          r.profit,
          0
        )}</strong> a month. The rate needs to be ${money(r.breakEvenRate)} to break even${
          Number.isFinite(r.requiredRate) ? `, or ${money(r.requiredRate)} for a ${r.targetMargin}% margin` : ""
        }.</div>`;

    out.innerHTML = `
      <div class="results__head"><h3>Result</h3><span>${s ? s.name : ""} · ${r.hours.toLocaleString()} billed hours/month</span></div>
      <div class="result-hero">
        <div class="result-big ${good ? "result-big--pos" : "result-big--neg"}">
          <span class="result-big__label">Margin per billed hour</span>
          <span class="result-big__value">${money(r.marginPerHour)}</span>
          <span class="result-big__hint">${fmtPct(r.marginPct)} of the rate</span>
        </div>
        <div class="result-big ${r.profit >= 0 ? "result-big--pos" : "result-big--neg"}">
          <span class="result-big__label">Monthly margin</span>
          <span class="result-big__value">${money(r.profit, 0)}</span>
          <span class="result-big__hint">revenue ${money(r.revenue, 0)}</span>
        </div>
      </div>
      <div class="result-list">
        <div class="result-list__row"><span>Wage, after paid travel time</span><strong>${money(r.wageWithTravel)}</strong></div>
        <div class="result-list__row"><span>Payroll taxes + workers' comp (${fmtPct(r.burdenPct)})</span><strong>${money(r.burdenCost)}</strong></div>
        <div class="result-list__row"><span>Mileage carried</span><strong>${money(r.mileage)}</strong></div>
        <div class="result-list__row result-list__row--total"><span>Variable cost per billed hour</span><strong>${money(r.total)}</strong></div>
        <div class="result-list__row"><span>Indirect overhead per billed hour</span><strong>${money(r.overheadPerHour)}</strong></div>
        <div class="result-list__row result-list__row--total"><span>Fully loaded cost per billed hour</span><strong>${money(r.costPerHour)}</strong></div>
        <div class="result-list__row"><span>Break-even rate</span><strong>${money(r.breakEvenRate)}</strong></div>
        <div class="result-list__row"><span>Rate for a ${r.targetMargin}% margin</span><strong>${
          Number.isFinite(r.requiredRate) ? money(r.requiredRate) : "—"
        }</strong></div>
        <div class="result-list__row"><span>Billed hours to cover overhead</span><strong>${
          Number.isFinite(r.breakEvenHours) ? Math.ceil(r.breakEvenHours).toLocaleString() : "never at this rate"
        }</strong></div>
        <div class="result-list__row"><span>Caregiver wage as a share of the rate</span><strong>${fmtPct(
          r.laborShare
        )}</strong></div>
      </div>
      ${verdict}
      <p class="results__foot">${
        Number.isFinite(targetGap)
          ? targetGap > 0
            ? `Gap to a ${r.targetMargin}% margin: ${money(targetGap)} per hour (${money(targetGap * r.hours, 0)} a month at this volume).`
            : `This rate clears the ${r.targetMargin}% target by ${money(-targetGap)} per hour.`
          : ""
      }</p>`;
    out.setAttribute("aria-live", "polite");
    saveScenario({ code, rate: r.rate, wage: val(form, "wage"), result: r, assumptions: assumptions() });
    return r;
  }

  stateSel.addEventListener("change", () => {
    const els = ["rate", "wage"];
    els.forEach((n) => delete fieldEl(form, n).dataset.touched);
    applyState(stateSel.value, { force: true });
    compute();
  });

  const payerSel = fieldEl(form, "payer");
  if (payerSel) {
    payerSel.addEventListener("change", () => {
      const s = stateByCode(text(form, "state", "US"));
      delete fieldEl(form, "rate").dataset.touched;
      if (!s) return;
      if (payerSel.value === "medicaid" && Number.isFinite(s.pcAgency)) fieldEl(form, "rate").value = s.pcAgency.toFixed(2);
      if (payerSel.value === "private" && Number.isFinite(s.privatePay)) fieldEl(form, "rate").value = s.privatePay.toFixed(2);
      compute();
    });
  }

  form.addEventListener("input", compute);
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    compute();
  });
  const target = fieldEl(form, "target-margin");
  if (target) {
    const outEl = form.querySelector("[data-out='target-margin']");
    const sync = () => {
      if (outEl) outEl.textContent = `${target.value}%`;
    };
    target.addEventListener("input", sync);
    sync();
  }
  applyState("US", { force: true });
  compute();
}

/* ================================================================== *
 * 2. State rate lookup
 * ================================================================== */

function initLookup() {
  const table = document.querySelector("[data-lookup-table]");
  if (!table || !DATA) return;
  const body = $(table, "table").querySelector("tbody");
  const search = document.querySelector("[data-lookup-search]");
  const filter = document.querySelector("[data-lookup-filter]");
  const count = document.querySelector("[data-lookup-count]");
  let sortKey = "name";
  let sortDir = 1;

  function rows() {
    const q = (search?.value || "").trim().toLowerCase();
    const onlyReported = filter?.value === "reported";
    let list = DATA.states.filter((s) => {
      if (onlyReported && !s.pcAgency) return false;
      if (!q) return true;
      return s.name.toLowerCase().includes(q) || s.code.toLowerCase() === q;
    });
    list = list.map((s) => ({ s, m: stateMetrics(s, { targetMargin: 15 }) }));
    const getters = {
      name: (r) => r.s.name,
      rate: (r) => r.m.rate ?? -1,
      private: (r) => r.s.privatePay ?? -1,
      wage: (r) => r.s.aideWageMedian ?? -1,
      maxwage: (r) => r.m.affordableWage ?? -1,
      room: (r) => r.m.wageVsMarket ?? -999,
    };
    list.sort((a, b) => {
      const av = getters[sortKey]?.(a);
      const bv = getters[sortKey]?.(b);
      if (typeof av === "string") return av.localeCompare(bv) * sortDir;
      return (av - bv) * sortDir;
    });
    return list;
  }

  function render() {
    const list = rows();
    body.innerHTML = list
      .map(({ s, m }) => {
        const room = m.wageVsMarket;
        const roomCell = Number.isFinite(room)
          ? `<td class="num ${room < 0 ? "neg" : "pos"}">${room < 0 ? "−" : "+"}${money(Math.abs(room))}</td>`
          : `<td class="num muted">—</td>`;
        return `<tr>
          <th scope="row"><a href="../states/${s.slug}/">${s.name}</a></th>
          <td class="num">${s.pcAgency ? money(s.pcAgency) : '<span class="muted">NR</span>'}</td>
          <td class="num">${Number.isFinite(s.privatePay) ? money(s.privatePay, 0) : '<span class="muted">—</span>'}</td>
          <td class="num">${money(s.aideWageMedian)}</td>
          <td class="num">${Number.isFinite(m.affordableWage) ? money(m.affordableWage) : '<span class="muted">—</span>'}</td>
          ${roomCell}
        </tr>`;
      })
      .join("");
    if (count) count.textContent = `${list.length} of ${DATA.states.length} jurisdictions`;
  }

  table.querySelectorAll("th[data-sort]").forEach((th) => {
    th.addEventListener("click", () => {
      const key = th.dataset.sort;
      if (sortKey === key) sortDir *= -1;
      else {
        sortKey = key;
        sortDir = key === "name" ? 1 : -1;
      }
      table.querySelectorAll("th[data-sort]").forEach((h) => h.removeAttribute("aria-sort"));
      th.setAttribute("aria-sort", sortDir === 1 ? "ascending" : "descending");
      render();
    });
  });

  search?.addEventListener("input", render);
  filter?.addEventListener("change", render);
  render();
}

/* ================================================================== *
 * 3. Rate-to-wage gap
 * ================================================================== */

function initGap(form) {
  const out = document.querySelector('[data-results="gap"]');
  if (!out) return;
  const stateSel = fieldEl(form, "state");
  stateSel.innerHTML = optionList("PA");

  function applyState(code) {
    const s = stateByCode(code);
    if (!s) return;
    if (Number.isFinite(s.pcAgency)) setVal(form, "rate", s.pcAgency.toFixed(2));
    if (Number.isFinite(s.pcAgency)) setVal(form, "state-rate-auto", s.pcAgency.toFixed(2));
    const note = document.querySelector("[data-hint='gap-state']");
    if (note) {
      note.textContent = s.national
        ? "KFF national median personal care agency rate."
        : `${s.name}: KFF 2026 average payment to personal care agencies ${
            Number.isFinite(s.pcAgency) ? money(s.pcAgency) + "/hr" : "not reported (enter the rate from your state fee schedule)"
          }. BLS median aide wage ${money(s.aideWageMedian)}/hr.`;
    }
    if (!fieldEl(form, "wage").dataset.touched && Number.isFinite(s.aideWageMedian)) {
      fieldEl(form, "wage").value = s.aideWageMedian.toFixed(2);
    }
  }

  function compute() {
    const s = stateByCode(text(form, "state", "US"));
    const rate = val(form, "rate");
    const wage = val(form, "wage");
    const assumptions = {
      payrollTaxes: val(form, "payroll-taxes", DEFAULTS.payrollTaxes),
      workersComp: val(form, "workers-comp", DEFAULTS.workersComp),
      paidTravel: val(form, "paid-travel", DEFAULTS.paidTravel),
      mileage: val(form, "mileage", DEFAULTS.mileage),
    };
    const margin = val(form, "target-margin", DEFAULTS.targetMargin);
    const hours = val(form, "hours", DEFAULTS.hours);

    const req = requiredRate({ wage, targetMargin: margin, ...assumptions });
    const affordable = affordableWage({ rate, targetMargin: margin, ...assumptions });
    const gap = req.rate - rate;
    const ok = gap <= 0;
    const market = s?.aideWageMedian;
    const vsMarket = Number.isFinite(market) ? affordable - market : NaN;

    out.innerHTML = `
      <div class="results__head"><h3>Result</h3><span>target margin ${margin}%</span></div>
      <div class="result-hero">
        <div class="result-big">
          <span class="result-big__label">Rate you need</span>
          <span class="result-big__value">${money(req.rate)}</span>
          <span class="result-big__hint">to pay ${money(wage)}/hr</span>
        </div>
        <div class="result-big ${ok ? "result-big--pos" : "result-big--neg"}">
          <span class="result-big__label">Gap against this rate</span>
          <span class="result-big__value">${ok ? "+" : "−"}${money(Math.abs(gap))}</span>
          <span class="result-big__hint">${ok ? "rate covers the wage" : "rate is short"}</span>
        </div>
      </div>
      ${bars([
        { label: "Rate available", value: rate, display: money(rate) },
        { label: "Rate needed", value: req.rate, display: money(req.rate), tone: "amber" },
      ])}
      <div class="result-list" style="margin-top:14px">
        <div class="result-list__row"><span>Cost per billed hour at ${money(wage)}/hr</span><strong>${money(req.costPerHour)}</strong></div>
        <div class="result-list__row"><span>Highest wage this rate supports</span><strong>${money(affordable)}</strong></div>
        <div class="result-list__row"><span>BLS median aide wage in ${s ? s.name : "the U.S."}</span><strong>${Number.isFinite(market) ? money(market) : "—"}</strong></div>
        <div class="result-list__row result-list__row--total"><span>Room above the market wage</span><strong>${
          Number.isFinite(vsMarket) ? (vsMarket < 0 ? "−" : "+") + money(Math.abs(vsMarket)) : "—"
        }</strong></div>
        <div class="result-list__row"><span>Monthly gap at ${hours.toLocaleString()} billed hours</span><strong>${money(gap * hours, 0)}</strong></div>
      </div>
      <div class="verdict ${ok ? "verdict--good" : "verdict--bad"}">
        ${
          ok
            ? `At ${money(rate)}/hr you can pay <strong>${money(affordable)}</strong> and still keep ${margin}%. ${
                Number.isFinite(vsMarket) && vsMarket >= 0
                  ? `That is ${money(vsMarket)} above the BLS median for the state — enough to compete for aides.`
                  : `That is ${money(Math.abs(vsMarket))} below the BLS median, so hiring will stay hard at this margin.`
              }`
            : `Paying <strong>${money(wage)}</strong> needs <strong>${money(req.rate)}</strong>. The rate is <strong>${money(
                Math.abs(gap)
              )}</strong> short per hour, ${money(Math.abs(gap) * hours, 0)} a month at ${hours.toLocaleString()} billed hours. Options: lower the wage, cut the margin target, or renegotiate the rate (MCO contracts and state plan amendments are where that happens).`
        }
      </div>`;
  }

  markTouched(form);
  stateSel.addEventListener("change", () => {
    delete fieldEl(form, "wage").dataset.touched;
    applyState(stateSel.value);
    compute();
  });
  form.addEventListener("input", compute);
  form.addEventListener("submit", (e) => e.preventDefault());
  applyState("PA");
  compute();
}

/* ================================================================== *
 * 4. Payer mix
 * ================================================================== */

function initMix(form) {
  const out = document.querySelector('[data-results="mix"]');
  if (!out) return;
  const stateSel = fieldEl(form, "state");
  stateSel.innerHTML = optionList("OH");

  const slider = fieldEl(form, "private-share");
  const sliderOut = form.querySelector("[data-out='private-share']");

  function applyState(code) {
    const s = stateByCode(code);
    if (!s) return;
    if (Number.isFinite(s.privatePay)) setVal(form, "private-rate", s.privatePay.toFixed(2));
    if (Number.isFinite(s.pcAgency)) setVal(form, "medicaid-rate", s.pcAgency.toFixed(2));
    if (Number.isFinite(s.aideWageMedian) && !fieldEl(form, "wage").dataset.touched) {
      fieldEl(form, "wage").value = s.aideWageMedian.toFixed(2);
    }
    const note = document.querySelector("[data-hint='mix-state']");
    if (note) {
      note.textContent = s.national
        ? "National medians: KFF agency rate and CareScout private-pay rate."
        : `${s.name}: Medicaid ${Number.isFinite(s.pcAgency) ? money(s.pcAgency) : "not reported"}, private pay ${
            Number.isFinite(s.privatePay) ? money(s.privatePay, 0) : "not surveyed"
          }.`;
    }
  }

  function compute() {
    const code = text(form, "state", "US");
    const s = stateByCode(code);
    const cost = variableCostPerHour({
      wage: val(form, "wage"),
      payrollTaxes: val(form, "payroll-taxes", DEFAULTS.payrollTaxes),
      workersComp: val(form, "workers-comp", DEFAULTS.workersComp),
      paidTravel: val(form, "paid-travel", DEFAULTS.paidTravel),
      mileage: val(form, "mileage", DEFAULTS.mileage),
    });
    const share = Number(slider?.value ?? 30);
    if (sliderOut) sliderOut.textContent = `${share}%`;
    const r = payerMix({
      privateRate: val(form, "private-rate"),
      medicaidRate: val(form, "medicaid-rate"),
      variableCost: cost.total,
      overhead: val(form, "overhead", DEFAULTS.overhead),
      hours: val(form, "hours", DEFAULTS.hours),
      privateShare: share,
    });

    const be = r.breakEvenShare;
    const atBreak = Number.isFinite(be);
    const beText = !atBreak
      ? "Private and Medicaid rates are equal, so changing the mix cannot change the margin."
      : be <= 0
        ? "Medicaid alone already covers overhead at this volume."
        : be >= 100
          ? "No achievable private-pay share covers overhead at this wage and volume."
          : `Break-even at <strong>${be.toFixed(0)}% private pay</strong> (${(100 - be).toFixed(0)}% Medicaid).`;

    out.innerHTML = `
      <div class="results__head"><h3>Result</h3><span>${s ? s.name : ""} · ${share}% private</span></div>
      <div class="result-hero">
        <div class="result-big ${r.marginPerHour >= 0 ? "result-big--pos" : "result-big--neg"}">
          <span class="result-big__label">Blended margin / hour</span>
          <span class="result-big__value">${money(r.marginPerHour)}</span>
          <span class="result-big__hint">blended rate ${money(r.blendedRate)}</span>
        </div>
        <div class="result-big ${r.profit >= 0 ? "result-big--pos" : "result-big--neg"}">
          <span class="result-big__label">Monthly margin</span>
          <span class="result-big__value">${money(r.profit, 0)}</span>
          <span class="result-big__hint">after ${money(val(form, "overhead", DEFAULTS.overhead), 0)} overhead</span>
        </div>
      </div>
      ${bars([
        { label: "All Medicaid", value: r.medicaidProfit, display: money(r.medicaidProfit, 0) },
        { label: "This mix", value: r.profit, display: money(r.profit, 0), tone: "amber" },
        { label: "All private pay", value: r.privateProfit, display: money(r.privateProfit, 0) },
      ])}
      <div class="result-list" style="margin-top:14px">
        <div class="result-list__row"><span>Variable cost per billed hour</span><strong>${money(r.variableCost)}</strong></div>
        <div class="result-list__row"><span>Revenue per billed hour at this mix</span><strong>${money(r.blendedRate)}</strong></div>
        <div class="result-list__row"><span>Monthly revenue</span><strong>${money(r.revenue, 0)}</strong></div>
        <div class="result-list__row result-list__row--total"><span>Break-even private share</span><strong>${
          atBreak ? (be <= 0 ? "0%" : be.toFixed(0) + "%") : "n/a"
        }</strong></div>
      </div>
      <div class="verdict ${r.profit >= 0 ? "verdict--good" : "verdict--bad"}">${beText} ${
        r.profit >= 0 ? "" : "This mix does not cover overhead."
      }</div>`;
  }

  markTouched(form);
  stateSel.addEventListener("change", () => {
    delete fieldEl(form, "wage").dataset.touched;
    applyState(stateSel.value);
    compute();
  });
  form.addEventListener("input", compute);
  form.addEventListener("submit", (e) => e.preventDefault());
  applyState("OH");
  compute();
}

/* ================================================================== *
 * 5. Rate sheet
 * ================================================================== */

const LS_SCENARIO = "hcrm.scenario.v1";
const LS_AGENCY = "hcrm.agency.v1";

function saveScenario(payload) {
  try {
    localStorage.setItem(LS_SCENARIO, JSON.stringify({ ...payload, savedAt: new Date().toISOString() }));
  } catch (err) {
    /* storage disabled — the calculator still works */
  }
}

function readScenario() {
  try {
    return JSON.parse(localStorage.getItem(LS_SCENARIO) || "null");
  } catch (err) {
    return null;
  }
}

function initSheet(form) {
  const sheet = document.querySelector("[data-sheet]");
  if (!sheet) return;
  const status = document.querySelector("[data-sheet-status]");

  function build() {
    const saved = readScenario();
    const agency = text(form, "agency") || "Your agency";
    const license = text(form, "prepared-by");
    const code = saved?.code || text(form, "state", "US");
    const s = stateByCode(code) || stateByCode("US");
    const rate = val(form, "rate", saved?.result?.rate ?? s?.pcAgency ?? 0);
    const wage = val(form, "wage", saved?.wage ?? s?.aideWageMedian ?? 0);
    const assumptions = {
      payrollTaxes: val(form, "payroll-taxes", saved?.assumptions?.payrollTaxes ?? DEFAULTS.payrollTaxes),
      workersComp: val(form, "workers-comp", saved?.assumptions?.workersComp ?? DEFAULTS.workersComp),
      paidTravel: val(form, "paid-travel", saved?.assumptions?.paidTravel ?? DEFAULTS.paidTravel),
      mileage: val(form, "mileage", saved?.assumptions?.mileage ?? DEFAULTS.mileage),
    };
    const overhead = val(form, "overhead", DEFAULTS.overhead);
    const hours = val(form, "hours", DEFAULTS.hours);
    const margin = val(form, "target-margin", DEFAULTS.targetMargin);
    const r = payerPL({ rate, wage, ...assumptions, overhead, hours, targetMargin: margin });

    const rows = [
      ["Medicaid rate (this payer)", money(r.rate)],
      ["Private-pay median, state", Number.isFinite(s?.privatePay) ? money(s.privatePay, 0) : "—"],
      ["Caregiver wage", money(wage)],
      ["Payroll taxes + workers' comp", fmtPct(r.burdenPct)],
      ["Paid travel / unbillable time", `${r.travelPct}%`],
      ["Variable cost per billed hour", money(r.total)],
      ["Overhead per billed hour", money(r.overheadPerHour)],
      ["Fully loaded cost per billed hour", money(r.costPerHour)],
      ["Margin per billed hour", money(r.marginPerHour)],
      ["Break-even rate", money(r.breakEvenRate)],
      [`Rate for ${margin}% margin`, Number.isFinite(r.requiredRate) ? money(r.requiredRate) : "—"],
    ];

    const monthly = [
      ["Billed hours per month", hours.toLocaleString()],
      ["Monthly revenue", money(r.revenue, 0)],
      ["Monthly margin", money(r.profit, 0)],
      ["Monthly overhead", money(overhead, 0)],
      ["Billed hours to cover overhead", Number.isFinite(r.breakEvenHours) ? Math.ceil(r.breakEvenHours).toLocaleString() : "—"],
    ];

    sheet.innerHTML = `
      <div class="sheet__brandline"><strong>${escapeHtml(agency)}</strong><span>Rate &amp; margin sheet</span></div>
      <h2>Payer rate sheet — ${s ? escapeHtml(s.name) : ""}</h2>
      <p class="sheet__meta">Prepared ${new Date().toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" })}${
        license ? ` · ${escapeHtml(license)}` : ""
      } · Rates from KFF 2026 survey data; wages from BLS May 2025; private pay from CareScout 2025.</p>
      <div class="sheet__grid">
        ${rows.map(([k, v]) => `<div class="sheet__line"><span>${k}</span><span>${v}</span></div>`).join("")}
      </div>
      <table>
        <thead><tr><th>Monthly view</th><th>Value</th></tr></thead>
        <tbody>${monthly.map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`).join("")}</tbody>
      </table>
      <p class="sheet__note">Estimates only. State average payment rates vary by waiver, MCO, county and service code; payroll burden varies by state and carrier. This sheet is an internal planning document, not a quote, and is not legal, accounting or medical advice.</p>`;
  }

  function escapeHtml(str) {
    return String(str).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  const loadBtn = document.querySelector("[data-load-scenario]");
  const printBtn = document.querySelector("[data-print-sheet]");
  const savedLabel = status;
  const saved = readScenario();
  if (savedLabel) {
    savedLabel.textContent = saved
      ? `Loaded the scenario saved ${new Date(saved.savedAt).toLocaleDateString()} (${stateByCode(saved.code)?.name || saved.code}).`
      : "No saved scenario yet — open the Payer P&L calculator, then come back here.";
  }
  if (saved && stateByCode(saved.code)) {
    setVal(form, "state", saved.code);
    fieldEl(form, "state").innerHTML = optionList(saved.code);
    fieldEl(form, "rate").value = saved.result.rate.toFixed(2);
    fieldEl(form, "wage").value = saved.wage.toFixed(2);
    fieldEl(form, "payroll-taxes").value = saved.assumptions.payrollTaxes;
    fieldEl(form, "workers-comp").value = saved.assumptions.workersComp;
    fieldEl(form, "paid-travel").value = saved.assumptions.paidTravel;
    fieldEl(form, "mileage").value = saved.assumptions.mileage;
  } else {
    fieldEl(form, "state").innerHTML = optionList("PA");
  }

  try {
    const stored = JSON.parse(localStorage.getItem(LS_AGENCY) || "null");
    if (stored) {
      if (stored.agency) fieldEl(form, "agency").value = stored.agency;
      if (stored.preparedBy) fieldEl(form, "prepared-by").value = stored.preparedBy;
    }
  } catch (err) {
    /* ignore */
  }

  form.addEventListener("input", () => {
    try {
      localStorage.setItem(
        LS_AGENCY,
        JSON.stringify({ agency: text(form, "agency"), preparedBy: text(form, "prepared-by") })
      );
    } catch (err) {
      /* ignore */
    }
    build();
  });
  form.addEventListener("submit", (e) => e.preventDefault());
  loadBtn?.addEventListener("click", () => window.location.assign("../payer-pnl/"));
  printBtn?.addEventListener("click", () => window.print());
  build();
}

function initSheetForm(form) {
  const stateSel = fieldEl(form, "state");
  if (stateSel && !stateSel.options.length) stateSel.innerHTML = optionList("PA");
  stateSel?.addEventListener("change", () => {
    const s = stateByCode(stateSel.value);
    if (s && Number.isFinite(s.pcAgency)) fieldEl(form, "rate").value = s.pcAgency.toFixed(2);
    if (s && Number.isFinite(s.aideWageMedian)) fieldEl(form, "wage").value = s.aideWageMedian.toFixed(2);
    form.dispatchEvent(new Event("input"));
  });
}

/* ================================================================== *
 * Boot
 * ================================================================== */

function initNav() {
  const toggle = document.querySelector("[data-nav-toggle]");
  const nav = document.querySelector("[data-nav]");
  if (!toggle || !nav) return;
  toggle.addEventListener("click", () => {
    const open = nav.classList.toggle("is-open");
    toggle.setAttribute("aria-expanded", open ? "true" : "false");
  });
}

async function boot() {
  initNav();
  try {
    const res = await fetch(dataUrl);
    if (res.ok) DATA = await res.json();
  } catch (err) {
    DATA = null;
  }

  document.querySelectorAll("form[data-calculator]").forEach((form) => {
    const kind = form.dataset.calculator;
    try {
      if (kind === "pl") initPL(form);
      else if (kind === "gap") initGap(form);
      else if (kind === "mix") initMix(form);
      else if (kind === "sheet") {
        initSheetForm(form);
        initSheet(form);
      }
    } catch (err) {
      console.error("calculator failed", kind, err);
    }
  });

  initLookup();
}

document.addEventListener("DOMContentLoaded", boot);
