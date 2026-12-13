"use strict";

/* =====================================================================
   Миссия Каллисто — v2.3.

   Ключевое исправление против v2.2: баланс топлива.
   Раньше при Isp=320с, M0=5000, M_DRY=800 максимальный ΔV был
   VE*ln(M0/M_DRY) = 3.14*ln(6.25) ≈ 5.75 км/с, а старт требовал 6.55 —
   отсюда "не хватает топлива" на дефолтных параметрах.

   Теперь Isp=900с, M0=6000, M_DRY=1500:
   VE ≈ 8.83 км/с, ΔV_max = 8.83*ln(4) ≈ 12.24 км/с.
   Хватает на старт (6.55) + торможение (1.85) + коррекции с запасом.

   Также:
   - В телеметрии виден ΔV-бюджет (сколько всего доступно).
   - В подсказке под Δv1 — хватает ли на него топлива.
   - Сообщение при нехватке теперь конкретное: "максимум X.XX км/с".
   ===================================================================== */

/* -------- Константы -------- */
const MU_SUN = 1.32712440018e11;
const AU = 149.6e6;
const R_EARTH = AU;
const R_JUP = 5.2 * AU;
const R_CALLISTO_ORBIT = 1.8827e6;
const R_CALLISTO = 2410;
const R_JUPITER = 69911;

const V_EARTH = Math.sqrt(MU_SUN / R_EARTH);
const MU_EARTH = 398600.4418;
const R_LEO = 6571;
const V_ORB_EARTH = Math.sqrt(MU_EARTH / R_LEO);
const V_ESC_EARTH = Math.sqrt(2 * MU_EARTH / R_LEO);

const MU_JUP = 1.26686534e8;
const MU_CALL = 7179.289;

const JUPITER_PERIOD_DAYS = 4332.6;
const CALLISTO_PERIOD_DAYS = 16.689;
const HIT_WINDOW_RAD = 10 * Math.PI / 180;

const CALL_ORBIT_TARGET = 3000;
const CALL_ORBIT_TOL = 1500;
const FINAL_EFF = 0.5;

// --- Баланс топлива (исправлено в v2.3) ---
const M0 = 6000;             // стартовая масса, кг
const M_DRY = 1500;          // сухая масса, кг
const ISP = 900;             // с (условный ядерный двигатель)
const G0 = 9.80665e-3;       // км/с^2
const VE = ISP * G0;         // ≈ 8.826 км/с
const DV_MAX = VE * Math.log(M0 / M_DRY); // ≈ 12.2 км/с

const DAYS_PER_SECOND = 150;
const MIN_PHASE_SEC = 2.0;

const REF_DV1 = 6.55;
const REF_ANGLE = 0;

/* -------- Состояние -------- */
const state = {
  running: false,
  finished: false,
  t: 0,
  dv1: REF_DV1,
  startAngle: REF_ANGLE,
  perijove: 50000,
  jupAngle: 0,
  brake: 1.80,
  finalCorr: 80,
  elHelio: null,
  jupiterAngle0: 0,
  phase: "idle",
  phaseStartReal: 0,
  phaseDurationReal: 0,
  fuel: M0,
  dvSpent: 0,
  result: null,
  lastFrame: 0,
  rafId: 0,
  _plan: null,
};

/* -------- DOM -------- */
const el = {
  viewPanel: document.getElementById("viewPanel"),
  canvas: document.getElementById("sky"),
  ctx: document.getElementById("sky") ? document.getElementById("sky").getContext("2d") : null,
  dv1: document.getElementById("dv1"),
  dv1Out: document.getElementById("dv1Out"),
  dv1Hint: document.getElementById("dv1Hint"),
  angle: document.getElementById("angle"),
  angleOut: document.getElementById("angleOut"),
  angleHint: document.getElementById("angleHint"),
  perijove: document.getElementById("perijove"),
  perijoveOut: document.getElementById("perijoveOut"),
  perijoveHint: document.getElementById("perijoveHint"),
  jupAngle: document.getElementById("jupAngle"),
  jupAngleOut: document.getElementById("jupAngleOut"),
  jupAngleHint: document.getElementById("jupAngleHint"),
  brake: document.getElementById("brake"),
  brakeOut: document.getElementById("brakeOut"),
  brakeHint: document.getElementById("brakeHint"),
  final: document.getElementById("final"),
  finalOut: document.getElementById("finalOut"),
  finalHint: document.getElementById("finalHint"),
  launchBtn: document.getElementById("launchBtn"),
  resetBtn: document.getElementById("resetBtn"),
  phaseBadge: document.getElementById("phaseBadge"),
  progressBar: document.getElementById("progressBar"),
  tOut: document.getElementById("tOut"),
  vOut: document.getElementById("vOut"),
  dvOut: document.getElementById("dvOut"),
  dvBudgetOut: document.getElementById("dvBudgetOut"),
  fuelOut: document.getElementById("fuelOut"),
  dJupOut: document.getElementById("dJupOut"),
  statusOut: document.getElementById("statusOut"),
  result: document.getElementById("result"),
  resultTitle: document.getElementById("resultTitle"),
  resultText: document.getElementById("resultText"),
};

(function checkDom() {
  const missing = [];
  for (const k of Object.keys(el)) {
    if (el[k] == null) missing.push(k);
  }
  if (missing.length) {
    console.warn("[init] отсутствуют в DOM:", missing);
  } else {
    console.log("[init] все DOM-элементы на месте, версия v2.3");
    console.log("[init] ΔV-бюджет:", DV_MAX.toFixed(2), "км/с");
  }
})();

/* ============================ Вспомогательные ============================ */

function showBad(title, text) {
  if (!el.result) return;
  el.result.classList.remove("hidden");
  el.result.classList.remove("ok");
  el.result.classList.add("bad");
  if (el.resultTitle) el.resultTitle.textContent = title;
  if (el.resultText) el.resultText.textContent = text;
}

function showOk(title, text) {
  if (!el.result) return;
  el.result.classList.remove("hidden");
  el.result.classList.remove("bad");
  el.result.classList.add("ok");
  if (el.resultTitle) el.resultTitle.textContent = title;
  if (el.resultText) el.resultText.textContent = text;
}

function failureText(reason) {
  if (reason === "escape") return "Импульса мало, чтобы покинуть Землю.";
  if (reason === "hyperbola") return "Орбита гиперболическая. Уменьшите Δv₁ или угол.";
  if (reason === "no-jupiter") return "Апогей меньше орбиты Юпитера. Увеличьте Δv₁.";
  if (reason && reason.startsWith("flyby-")) return "Гравманёвр: невалидные параметры.";
  if (reason === "j2c") return "Геометрия перехода к Каллисто не сходится.";
  return "Проверьте параметры.";
}

function fuelAfterDeltaV(mCurrent, dv) {
  if (dv <= 0) return mCurrent;
  return Math.max(0, mCurrent * Math.exp(-dv / VE));
}
function fuelPct() {
  const usable = M0 - M_DRY;
  return Math.max(0, Math.min(100, ((state.fuel - M_DRY) / usable) * 100));
}
// Сколько ΔV можно ещё выжать из текущего остатка топлива
function remainingDvBudget() {
  if (state.fuel <= M_DRY) return 0;
  return VE * Math.log(state.fuel / M_DRY);
}
function spendDv(dv) {
  if (dv <= 0) return true;
  const after = fuelAfterDeltaV(state.fuel, dv);
  if (after <= M_DRY + 1e-6) return false;
  state.fuel = after;
  state.dvSpent += dv;
  return true;
}

function setPhase(name, durationSec) {
  state.phase = name;
  state.phaseStartReal = performance.now() / 1000;
  state.phaseDurationReal = durationSec || MIN_PHASE_SEC;
  console.log("[phase]", name, "duration", state.phaseDurationReal.toFixed(1) + "s");
  const labels = {
    "idle": "Ожидание запуска",
    "to-jupiter": "Перелёт к Юпитеру",
    "flyby": "Гравманёвр у Юпитера",
    "callisto-approach": "Переход к Каллисто",
    "orbit": "Орбита Каллисто",
  };
  if (el.phaseBadge) el.phaseBadge.textContent = labels[name] || name;
  if (el.progressBar) el.progressBar.style.width = "0%";
}

function phaseProgress() {
  if (!state.running) return 0;
  const now = performance.now() / 1000;
  const elapsed = now - state.phaseStartReal;
  return Math.min(1, Math.max(0, elapsed / state.phaseDurationReal));
}

/* ============================ Физика ============================ */

function orbitalElementsFromDv1(dv1, startAngleDeg) {
  const dv = Number.isFinite(dv1) ? Math.max(dv1, 0) : 0;
  const vOrbPlus = V_ORB_EARTH + dv;
  const vInfSq = vOrbPlus * vOrbPlus - V_ESC_EARTH * V_ESC_EARTH;
  if (!(vInfSq > 0)) return { ok: false, reason: "escape" };

  const vInf = Math.sqrt(vInfSq);
  const theta = (startAngleDeg * Math.PI) / 180;
  const vRad = vInf * Math.sin(theta);
  const vTan = V_EARTH + vInf * Math.cos(theta);

  const r = R_EARTH;
  const v2 = vRad * vRad + vTan * vTan;
  const energy = v2 / 2 - MU_SUN / r;
  if (!isFinite(energy) || energy >= 0) return { ok: false, reason: "hyperbola" };

  const aSemi = -MU_SUN / (2 * energy);
  const h = r * vTan;
  const eSq = 1 + (2 * energy * h * h) / (MU_SUN * MU_SUN);
  if (!isFinite(eSq) || eSq < 0) return { ok: false, reason: "degenerate" };
  const e = Math.sqrt(eSq);
  if (!(e >= 0 && e < 1)) return { ok: false, reason: "degenerate" };

  const periodSec = 2 * Math.PI * Math.sqrt(Math.pow(aSemi, 3) / MU_SUN);
  const periodDays = periodSec / 86400;
  return {
    ok: true, aSemi, e, h, energy,
    vHelio: Math.sqrt(v2), periodDays,
    rApo: aSemi * (1 + e),
    startAngle: theta,
  };
}

function solveKepler(M, e) {
  let E = M;
  for (let i = 0; i < 20; i++) {
    const f = E - e * Math.sin(E) - M;
    const fp = 1 - e * Math.cos(E);
    if (Math.abs(fp) < 1e-12) break;
    E -= f / fp;
    if (Math.abs(f) < 1e-12) break;
  }
  return E;
}

function positionAtTime(orb, tDays) {
  if (!orb || !isFinite(tDays)) return null;
  const n = (2 * Math.PI) / orb.periodDays;
  let M = n * tDays;
  M = ((M % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  const E = solveKepler(M, orb.e);
  const cosE = Math.cos(E);
  const sinE = Math.sin(E);
  const denom = 1 - orb.e * cosE;
  if (Math.abs(denom) < 1e-12) return null;
  const cosNu = (cosE - orb.e) / denom;
  const sinNu = (Math.sqrt(1 - orb.e * orb.e) * sinE) / denom;
  const nu = Math.atan2(sinNu, cosNu);
  const r = orb.aSemi * (1 - orb.e * cosE);
  if (!isFinite(r) || r <= 0) return null;
  const ang = nu + orb.startAngle;
  const x = r * Math.cos(ang);
  const y = r * Math.sin(ang);
  const v = Math.sqrt(Math.max(0, 2 * (MU_SUN / r + orb.energy)));
  return { x, y, r, v, nu: ang };
}

function jupiterPositionAtTime(tDays) {
  const w = (2 * Math.PI) / JUPITER_PERIOD_DAYS;
  const ang = state.jupiterAngle0 + w * tDays;
  return { x: R_JUP * Math.cos(ang), y: R_JUP * Math.sin(ang), angle: ang };
}

function timeToJupiterOrbit(orb) {
  if (!orb) return -1;
  if (orb.rApo < R_JUP) return -1;
  let lo = 0, hi = orb.periodDays / 2;
  for (let i = 0; i < 50; i++) {
    const mid = (lo + hi) / 2;
    const p = positionAtTime(orb, mid);
    if (!p) return -1;
    if (p.r > R_JUP) hi = mid; else lo = mid;
  }
  return (lo + hi) / 2;
}

function computeJupiterAngle0ForParams(dv1, startAngleDeg) {
  const res = orbitalElementsFromDv1(dv1, startAngleDeg);
  if (!res.ok) return null;
  const tCross = timeToJupiterOrbit(res);
  if (tCross < 0) return null;
  const p = positionAtTime(res, tCross);
  if (!p) return null;
  const w = (2 * Math.PI) / JUPITER_PERIOD_DAYS;
  let a0 = p.nu - w * tCross;
  a0 = ((a0 + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI;
  return a0;
}

function computeFlyby(vHelioIn, jupPos, hpKm) {
  const hp = Math.max(hpKm, 1000);
  const rp = R_JUPITER + hp;
  const vJup = Math.sqrt(MU_SUN / R_JUP);
  const vJx = -vJup * Math.sin(jupPos.angle);
  const vJy = vJup * Math.cos(jupPos.angle);
  const vx = -vHelioIn * Math.sin(jupPos.angle);
  const vy = vHelioIn * Math.cos(jupPos.angle);
  const rx = vx - vJx;
  const ry = vy - vJy;
  const vInf = Math.hypot(rx, ry);
  if (vInf < 0.1) return { ok: false, reason: "zero-vinf" };

  const sinHalf = 1 / (1 + (rp * vInf * vInf) / MU_JUP);
  if (sinHalf > 1) return { ok: false, reason: "close" };
  const delta = 2 * Math.asin(sinHalf);

  const cosR = Math.cos(delta);
  const sinR = Math.sin(delta);
  const rx2 = rx * cosR - ry * sinR;
  const ry2 = rx * sinR + ry * cosR;
  const vHelioOut = Math.hypot(vJx + rx2, vJy + ry2);
  return { ok: true, vInf, deltaDeg: (delta * 180) / Math.PI, vHelioIn, vHelioOut };
}

function computeJupiterToCallisto(hpKm) {
  const rp = R_JUPITER + Math.max(1000, hpKm);
  const ra = R_CALLISTO_ORBIT;
  if (ra <= rp) return { ok: false, reason: "geometry" };
  const a = (rp + ra) / 2;
  const periodSec = 2 * Math.PI * Math.sqrt(Math.pow(a, 3) / MU_JUP);
  const vAp = Math.sqrt(MU_JUP * (2 / ra - 1 / a));
  return { ok: true, a, periodSec, tTransferDays: (periodSec / 2) / 86400, rp, ra, vAp };
}

function computeBrakeAtCallisto(vInfAtCall, hOrbitKm) {
  const rTarget = R_CALLISTO + Math.max(100, hOrbitKm);
  const vCirc = Math.sqrt(MU_CALL / rTarget);
  const vHyp = Math.sqrt(vInfAtCall * vInfAtCall + 2 * MU_CALL / rTarget);
  return { required: vHyp - vCirc, vCirc, vHyp, rTarget };
}

/* ============================ План миссии ============================ */

function planMission() {
  const orb = orbitalElementsFromDv1(state.dv1, state.startAngle);
  if (!orb.ok) return { ok: false, reason: orb.reason };
  if (orb.rApo < R_JUP) return { ok: false, reason: "no-jupiter" };

  const jupAngle0 = computeJupiterAngle0ForParams(state.dv1, state.startAngle);
  if (jupAngle0 === null) return { ok: false, reason: "no-jupiter" };
  state.jupiterAngle0 = jupAngle0;

  const tCross = timeToJupiterOrbit(orb);
  if (tCross < 0) return { ok: false, reason: "no-jupiter" };

  const pJup = positionAtTime(orb, tCross);
  const jup = jupiterPositionAtTime(tCross);
  const missAng = Math.abs(Math.atan2(Math.sin(pJup.nu - jup.angle), Math.cos(pJup.nu - jup.angle)));

  const flyby = computeFlyby(pJup.v, jup, state.perijove);
  if (!flyby.ok) return { ok: false, reason: "flyby-" + flyby.reason };

  const j2c = computeJupiterToCallisto(state.perijove);
  if (!j2c.ok) return { ok: false, reason: "j2c" };

  const vCallisto = Math.sqrt(MU_JUP / R_CALLISTO_ORBIT);
  const vInfAtCall = Math.abs(j2c.vAp - vCallisto);
  const brakeInfo = computeBrakeAtCallisto(vInfAtCall, CALL_ORBIT_TARGET);
  const finalDv = (state.finalCorr / 1000) * FINAL_EFF;

  return { ok: true, orb, tCross, pJup, jup, missAng, flyby, j2c, vInfAtCall, brakeInfo, finalDv };
}

/* ============================ Канвас ============================ */

const view = { cx: 0, cy: 0, scale: 1, w: 0, h: 0 };

function resizeCanvas() {
  const panel = el.viewPanel;
  if (!panel || !el.canvas || !el.ctx) return;
  const cs = getComputedStyle(panel);
  const padX = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight);
  const padY = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
  const gap = parseFloat(cs.gap || "0") || 0;
  const rect = panel.getBoundingClientRect();
  const legend = panel.querySelector(".legend");
  const legendH = legend ? legend.getBoundingClientRect().height : 0;
  const availW = Math.max(80, rect.width - padX);
  const availH = Math.max(80, rect.height - padY - legendH - gap);
  const size = Math.floor(Math.min(availW, availH));
  if (size <= 0) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  el.canvas.width = size * dpr;
  el.canvas.height = size * dpr;
  el.canvas.style.width = size + "px";
  el.canvas.style.height = size + "px";
  el.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  view.w = size; view.h = size;
  view.cx = size / 2; view.cy = size / 2;
  const pad = Math.max(10, size * 0.03);
  view.scale = (size / 2 - pad) / R_JUP;
}

function worldToScreen(x, y) {
  return { sx: view.cx + x * view.scale, sy: view.cy - y * view.scale };
}

function draw() {
  const ctx = el.ctx;
  const { w, h } = view;
  if (!ctx || !w || !h) return;
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = "#070b16";
  ctx.fillRect(0, 0, w, h);

  drawCircleOrbit(R_EARTH, "rgba(90,209,255,0.35)");
  drawCircleOrbit(R_JUP, "rgba(255,159,67,0.35)");

  const s = worldToScreen(0, 0);
  ctx.beginPath();
  ctx.arc(s.sx, s.sy, Math.max(5, w * 0.01), 0, Math.PI * 2);
  ctx.fillStyle = "#ffd166";
  ctx.fill();

  const earth = worldToScreen(R_EARTH, 0);
  ctx.beginPath();
  ctx.arc(earth.sx, earth.sy, Math.max(4, w * 0.008), 0, Math.PI * 2);
  ctx.fillStyle = "#5ad1ff";
  ctx.fill();

  const jp = jupiterPositionAtTime(state.t);
  const jps = worldToScreen(jp.x, jp.y);
  ctx.beginPath();
  ctx.arc(jps.sx, jps.sy, Math.max(6, w * 0.012), 0, Math.PI * 2);
  ctx.fillStyle = "#ff9f43";
  ctx.fill();

  if (state.phase === "callisto-approach" || state.phase === "orbit") {
    const calAng = (2 * Math.PI / CALLISTO_PERIOD_DAYS) * state.t;
    const cps = worldToScreen(jp.x + (R_JUP * 0.02) * Math.cos(calAng),
                               jp.y + (R_JUP * 0.02) * Math.sin(calAng));
    ctx.beginPath();
    ctx.arc(cps.sx, cps.sy, Math.max(5, w * 0.01), 0, Math.PI * 2);
    ctx.fillStyle = "#a58bff";
    ctx.fill();
  }

  if (state.elHelio) drawTrajectory(state.elHelio);

  if (state.phase === "to-jupiter" && state.elHelio) {
    const p = positionAtTime(state.elHelio, state.t);
    if (p) {
      const ps = worldToScreen(p.x, p.y);
      ctx.beginPath();
      ctx.arc(ps.sx, ps.sy, Math.max(4, w * 0.008), 0, Math.PI * 2);
      ctx.fillStyle = "#ffffff";
      ctx.shadowBlur = 10;
      ctx.shadowColor = "#ffffff";
      ctx.fill();
      ctx.shadowBlur = 0;
    }
  } else if (state.phase !== "idle") {
    ctx.beginPath();
    ctx.arc(jps.sx, jps.sy, Math.max(4, w * 0.008), 0, Math.PI * 2);
    ctx.fillStyle = "#ffffff";
    ctx.shadowBlur = 12;
    ctx.shadowColor = "#ffffff";
    ctx.fill();
    ctx.shadowBlur = 0;
  }
}

function drawCircleOrbit(r, color) {
  const ctx = el.ctx;
  if (!ctx) return;
  const c = worldToScreen(0, 0);
  ctx.beginPath();
  ctx.arc(c.sx, c.sy, r * view.scale, 0, Math.PI * 2);
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.5;
  ctx.stroke();
}

function drawTrajectory(orb) {
  const ctx = el.ctx;
  if (!ctx) return;
  if (!orb || !isFinite(orb.e) || !isFinite(orb.aSemi)) return;
  if (orb.e < 0 || orb.e >= 1 || orb.aSemi <= 0) return;
  const steps = 360;
  ctx.beginPath();
  let started = false;
  for (let i = 0; i <= steps; i++) {
    const E = (2 * Math.PI * i) / steps;
    const cosE = Math.cos(E);
    const sinE = Math.sin(E);
    const r = orb.aSemi * (1 - orb.e * cosE);
    if (!isFinite(r) || r <= 0) continue;
    const denom = 1 - orb.e * cosE;
    if (Math.abs(denom) < 1e-9) continue;
    const cosNu = (cosE - orb.e) / denom;
    const sinNu = (Math.sqrt(Math.max(0, 1 - orb.e * orb.e)) * sinE) / denom;
    const nu = Math.atan2(sinNu, cosNu);
    const ang = nu + orb.startAngle;
    const x = r * Math.cos(ang);
    const y = r * Math.sin(ang);
    const { sx, sy } = worldToScreen(x, y);
    if (!started) { ctx.moveTo(sx, sy); started = true; }
    else ctx.lineTo(sx, sy);
  }
  if (!started) return;
  ctx.strokeStyle = "rgba(255,255,255,0.7)";
  ctx.lineWidth = 1.5;
  ctx.stroke();
}

/* ============================ Параметры ============================ */

function readParams() {
  state.dv1 = el.dv1 ? (parseFloat(el.dv1.value) || REF_DV1) : REF_DV1;
  state.startAngle = el.angle ? (parseFloat(el.angle.value) || 0) : 0;
  state.perijove = el.perijove ? (parseFloat(el.perijove.value) || 50000) : 50000;
  state.jupAngle = el.jupAngle ? (parseFloat(el.jupAngle.value) || 0) : 0;
  state.brake = el.brake ? (parseFloat(el.brake.value) || 0) : 0;
  state.finalCorr = el.final ? (parseFloat(el.final.value) || 0) : 0;

  if (el.dv1Out) el.dv1Out.textContent = state.dv1.toFixed(2);
  if (el.angleOut) el.angleOut.textContent = state.startAngle.toFixed(0);
  if (el.perijoveOut) el.perijoveOut.textContent = Math.round(state.perijove).toLocaleString("ru-RU");
  if (el.jupAngleOut) el.jupAngleOut.textContent = state.jupAngle.toFixed(0);
  if (el.brakeOut) el.brakeOut.textContent = state.brake.toFixed(2);
  if (el.finalOut) el.finalOut.textContent = Math.round(state.finalCorr).toString();
}

function updateHints() {
  const orb = orbitalElementsFromDv1(state.dv1, state.startAngle);
  if (el.dv1Hint) {
    el.dv1Hint.classList.remove("ok", "bad");
    if (!orb.ok) {
      el.dv1Hint.classList.add("bad");
      if (orb.reason === "hyperbola") el.dv1Hint.textContent = "Гипербола: аппарат улетает. Уменьшите Δv₁.";
      else if (orb.reason === "escape") el.dv1Hint.textContent = "Слишком мало (нужно ≥ ~3.2 км/с).";
      else el.dv1Hint.textContent = "Невалидные параметры.";
    } else {
      el.dv1Hint.classList.add(orb.rApo >= R_JUP ? "ok" : "bad");
      el.dv1Hint.textContent = `Апогей ${(orb.rApo / AU).toFixed(2)} а.е. (нужно ≥ 5.20)`;
    }
  }
  if (el.angleHint) el.angleHint.textContent = "Наведение на Юпитер (авто при запуске).";
  if (el.perijoveHint) el.perijoveHint.textContent = "Меньше — сильнее поворот. 5000–50000 км — сильно.";
  if (el.jupAngleHint) el.jupAngleHint.textContent = "Пока не влияет на успех.";

  // Торможение: показываем требуемое и хватает ли ΔV-бюджета
  if (el.brakeHint) {
    const plan = planMission();
    if (plan.ok) {
      const req = plan.brakeInfo.required;
      const leftAfterStart = DV_MAX - state.dv1;
      const needTotal = state.dv1 + state.brake + (state.finalCorr / 1000);
      el.brakeHint.classList.remove("ok", "bad");
      if (needTotal <= DV_MAX) {
        el.brakeHint.classList.add("ok");
        el.brakeHint.textContent = `Требуется ~${req.toFixed(2)}. Хватает (нужно всего ${needTotal.toFixed(2)} из ${DV_MAX.toFixed(2)}).`;
      } else {
        el.brakeHint.classList.add("bad");
        el.brakeHint.textContent = `Требуется ~${req.toFixed(2)}. НЕ хватает: нужно ${needTotal.toFixed(2)}, доступно ${DV_MAX.toFixed(2)}.`;
      }
    } else {
      el.brakeHint.textContent = `Ориентир ~1.85 км/с для орбиты 3000 км.`;
    }
  }
  if (el.finalHint) el.finalHint.textContent = "Малый импульс, чтобы попасть в допуск ±1500 км.";
}

function updateBudgetDisplay() {
  if (el.dvBudgetOut) {
    const left = remainingDvBudget();
    el.dvBudgetOut.textContent = `${left.toFixed(2)} / ${DV_MAX.toFixed(2)}`;
  }
}

/* ============================ Запуск ============================ */

function launch() {
  try {
    readParams();
    updateHints();

    cancelAnimationFrame(state.rafId);
    state.result = null;
    state.finished = false;
    state.t = 0;
    state.fuel = M0;
    state.dvSpent = 0;
    state.elHelio = null;
    state._plan = null;

    if (el.result) el.result.classList.add("hidden");
    if (el.statusOut) el.statusOut.textContent = "Планирование…";

    const plan = planMission();
    console.log("[plan]",
      plan.ok
        ? { ok: true, tCross: plan.tCross.toFixed(0),
            missDeg: (plan.missAng * 180 / Math.PI).toFixed(2),
            requiredBrake: plan.brakeInfo.required.toFixed(2) }
        : plan);

    if (!plan.ok) {
      state.running = false;
      if (el.statusOut) el.statusOut.textContent = "Старт невозможен";
      setPhase("idle", 0);
      showBad("Миссия невыполнима", failureText(plan.reason));
      draw();
      return;
    }

    // Проверка топлива с осмысленным сообщением
    if (state.dv1 > DV_MAX + 1e-6) {
      state.running = false;
      if (el.statusOut) el.statusOut.textContent = "Старт невозможен";
      setPhase("idle", 0);
      showBad("Не хватает топлива",
        `Стартовый импульс ${state.dv1.toFixed(2)} км/с больше доступного бюджета ` +
        `${DV_MAX.toFixed(2)} км/с (Isp = ${ISP} с, M0 = ${M0} кг, сухая ${M_DRY} кг). ` +
        `Уменьшите Δv₁.`);
      draw();
      return;
    }
    if (!spendDv(state.dv1)) {
      state.running = false;
      if (el.statusOut) el.statusOut.textContent = "Старт невозможен";
      setPhase("idle", 0);
      showBad("Не хватает топлива",
        `Стартовый импульс ${state.dv1.toFixed(2)} км/с израсходовал бы весь запас. ` +
        `Доступно ${DV_MAX.toFixed(2)} км/с.`);
      draw();
      return;
    }

    state.elHelio = plan.orb;
    state._plan = plan;

    const travelRealSec = plan.tCross / DAYS_PER_SECOND;
    const phaseDur = Math.max(MIN_PHASE_SEC, travelRealSec);

    state.running = true;
    if (el.statusOut) el.statusOut.textContent = "Полёт";
    setPhase("to-jupiter", phaseDur);
    state.lastFrame = performance.now();
    state.rafId = requestAnimationFrame(loop);
  } catch (err) {
    console.error("[launch] исключение:", err);
    state.running = false;
    if (el.statusOut) el.statusOut.textContent = "Ошибка";
    showBad("Ошибка запуска", String(err && err.message ? err.message : err));
  }
}

/* ============================ Цикл ============================ */

function loop(now) {
  if (!state.running) return;
  const plan = state._plan;
  if (!plan) { state.running = false; return; }

  const dtReal = Math.min((now - state.lastFrame) / 1000, 0.1);
  state.lastFrame = now;
  state.t += dtReal * DAYS_PER_SECOND;

  if (el.progressBar) el.progressBar.style.width = (phaseProgress() * 100).toFixed(0) + "%";

  const elapsedPhase = performance.now() / 1000 - state.phaseStartReal;

  if (state.phase === "to-jupiter") {
    if (elapsedPhase >= state.phaseDurationReal) {
      state.t = plan.tCross;
      const p = positionAtTime(plan.orb, plan.tCross);
      const jup = jupiterPositionAtTime(plan.tCross);
      if (p) {
        const dAng = Math.abs(Math.atan2(Math.sin(p.nu - jup.angle), Math.cos(p.nu - jup.angle)));
        if (dAng > HIT_WINDOW_RAD) {
          console.log("[phase] miss jupiter", (dAng * 180 / Math.PI).toFixed(1) + "°");
          finishMission("miss-jupiter");
          return;
        }
      }
      setPhase("flyby", MIN_PHASE_SEC);
    }
  } else if (state.phase === "flyby") {
    if (elapsedPhase >= state.phaseDurationReal) {
      console.log("[phase] flyby done, delta =", plan.flyby.deltaDeg.toFixed(1) + "°");
      setPhase("callisto-approach", Math.max(MIN_PHASE_SEC, plan.j2c.tTransferDays / 5));
    }
  } else if (state.phase === "callisto-approach") {
    if (elapsedPhase >= state.phaseDurationReal) {
      console.log("[phase] at Callisto, brake =", state.brake.toFixed(2),
        "required =", plan.brakeInfo.required.toFixed(2),
        "fuel =", Math.round(fuelPct()) + "%");
      if (!spendDv(state.brake)) {
        finishMission("no-fuel-brake");
        return;
      }
      state._callDiff = state.brake - plan.brakeInfo.required;
      const finalDv = (state.finalCorr / 1000) * FINAL_EFF;
      spendDv(finalDv);
      const effective = Math.abs(Math.abs(state._callDiff) - finalDv);
      state._effective = effective;
      state._success = effective < 0.15 && Math.abs(state._callDiff) < 1.0;
      setPhase("orbit", MIN_PHASE_SEC);
    }
  } else if (state.phase === "orbit") {
    if (elapsedPhase >= state.phaseDurationReal) {
      finishMission(state._success ? "success" : "orbit-miss");
      return;
    }
  }

  updateTelemetry();
  draw();
  state.rafId = requestAnimationFrame(loop);
}

function updateTelemetry() {
  if (el.tOut) el.tOut.textContent = Math.floor(state.t);
  if (el.dvOut) el.dvOut.textContent = state.dvSpent.toFixed(2);
  if (el.fuelOut) el.fuelOut.textContent = Math.round(fuelPct()).toString();
  updateBudgetDisplay();

  if (state.elHelio && state.phase === "to-jupiter") {
    const p = positionAtTime(state.elHelio, state.t);
    if (p) {
      if (el.vOut) el.vOut.textContent = p.v.toFixed(1);
      const jp = jupiterPositionAtTime(state.t);
      const d = Math.hypot(p.x - jp.x, p.y - jp.y) / 1e6;
      if (el.dJupOut) el.dJupOut.textContent = d.toFixed(1);
    }
  } else if (state._plan) {
    if (el.vOut) el.vOut.textContent = state._plan.flyby.vHelioOut.toFixed(1);
    if (el.dJupOut) el.dJupOut.textContent = "0.0";
  }
}

function finishMission(kind) {
  state.finished = true;
  state.running = false;
  cancelAnimationFrame(state.rafId);
  if (el.progressBar) el.progressBar.style.width = "100%";

  const plan = state._plan || {};

  if (kind === "success") {
    if (el.statusOut) el.statusOut.textContent = "Успех";
    setPhase("orbit", 0);
    if (el.phaseBadge) el.phaseBadge.textContent = "Миссия выполнена";
    showOk("Успех: аппарат на орбите Каллисто",
      `Время миссии: ${Math.floor(state.t)} сут. ` +
      `ΔV: ${state.dvSpent.toFixed(2)} км/с. ` +
      `Топливо: ${Math.round(fuelPct())}%. ` +
      `Орбита: ${CALL_ORBIT_TARGET} ± ${CALL_ORBIT_TOL} км.`);
  } else if (kind === "miss-jupiter") {
    if (el.statusOut) el.statusOut.textContent = "Неудача";
    showBad("Неудача: промах у Юпитера",
      `Аппарат прошёл мимо Юпитера. ΔV: ${state.dvSpent.toFixed(2)} км/с, топливо ${Math.round(fuelPct())}%.`);
  } else if (kind === "no-fuel-brake") {
    if (el.statusOut) el.statusOut.textContent = "Неудача";
    showBad("Неудача: нет топлива на торможение",
      `На торможение ${state.brake.toFixed(2)} км/с не хватает топлива ` +
      `(осталось ${remainingDvBudget().toFixed(2)} км/с бюджета).`);
  } else if (kind === "orbit-miss") {
    if (el.statusOut) el.statusOut.textContent = "Неудача";
    const req = plan.brakeInfo ? plan.brakeInfo.required.toFixed(2) : "?";
    showBad("Неудача: орбита вне допуска",
      `Торможение ${state.brake.toFixed(2)} км/с, требуется ${req}. ` +
      `Остаточная ошибка ${(state._effective || 0).toFixed(2)} км/с (допуск 0.15). ` +
      `ΔV: ${state.dvSpent.toFixed(2)} км/с.`);
  } else {
    if (el.statusOut) el.statusOut.textContent = "Неудача";
    showBad("Неудача", "Нажмите «Заново».");
  }
  draw();
}

function reset() {
  cancelAnimationFrame(state.rafId);
  state.running = false;
  state.finished = false;
  state.t = 0;
  state.elHelio = null;
  state.result = null;
  state.fuel = M0;
  state.dvSpent = 0;
  state._plan = null;
  state._callDiff = 0;
  state._effective = 0;
  state._success = false;

  if (el.result) el.result.classList.add("hidden");
  if (el.statusOut) el.statusOut.textContent = "Ожидание запуска";
  if (el.tOut) el.tOut.textContent = "0";
  if (el.vOut) el.vOut.textContent = "—";
  if (el.dvOut) el.dvOut.textContent = "0.00";
  if (el.fuelOut) el.fuelOut.textContent = "100";
  if (el.dJupOut) el.dJupOut.textContent = "—";
  setPhase("idle", 0);
  if (el.progressBar) el.progressBar.style.width = "0%";
  updateHints();
  updateBudgetDisplay();
  draw();
}

/* ============================ Управление ============================ */

function updateOutputs() {
  readParams();
  updateHints();
  updateBudgetDisplay();
}

document.querySelectorAll("button.step").forEach((btn) => {
  btn.addEventListener("click", () => {
    const target = btn.dataset.target;
    const delta = parseFloat(btn.dataset.delta);
    const input = document.getElementById(target);
    if (!input) return;
    const min = parseFloat(input.min);
    const max = parseFloat(input.max);
    const val = parseFloat(input.value) + delta;
    input.value = String(Math.max(min, Math.min(max, val)));
    updateOutputs();
    draw();
  });
});

if (el.dv1) el.dv1.addEventListener("input", updateOutputs);
if (el.angle) el.angle.addEventListener("input", updateOutputs);
if (el.perijove) el.perijove.addEventListener("input", updateOutputs);
if (el.jupAngle) el.jupAngle.addEventListener("input", updateOutputs);
if (el.brake) el.brake.addEventListener("input", updateOutputs);
if (el.final) el.final.addEventListener("input", updateOutputs);
if (el.launchBtn) el.launchBtn.addEventListener("click", launch);
if (el.resetBtn) el.resetBtn.addEventListener("click", reset);

/* ============================ Ресайз ============================ */

let resizeRaf = 0;
function scheduleResize() {
  cancelAnimationFrame(resizeRaf);
  resizeRaf = requestAnimationFrame(() => {
    resizeCanvas();
    draw();
  });
}
window.addEventListener("resize", scheduleResize);
if (typeof ResizeObserver !== "undefined" && el.viewPanel) {
  const ro = new ResizeObserver(scheduleResize);
  ro.observe(el.viewPanel);
}
window.addEventListener("load", scheduleResize);
if (document.readyState === "complete" || document.readyState === "interactive") {
  scheduleResize();
}

/* ============================ Старт ============================ */

readParams();
setPhase("idle", 0);
updateHints();
updateBudgetDisplay();
scheduleResize();
