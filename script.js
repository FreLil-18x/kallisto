"use strict";

/* =====================================================================
   Миссия Каллисто — v2.1. Исправления против v2.0:

   1. jupiterAngle0 пересчитывается при каждом запуске под фактические
      Δv1 и угол. При любых разумных параметрах аппарат попадает в окно.
   2. Фазовая машина упрощена и защищена: явные проверки plan.ok и
      state._plan в каждой точке перехода.
   3. Ускорение времени 150 сут/сек — перелёт 650 сут ≈ 4.3 сек.
   4. Каждая фаза имеет минимальную видимую длительность (2 сек) и
      полосу прогресса. Переходы логируются в консоль.
   5. Если апогей < орбиты Юпитера — крупное красное сообщение в
      телеметрии, а не только внизу.
   ===================================================================== */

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
const HIT_WINDOW_KM = R_JUP * HIT_WINDOW_RAD;

const CALL_ORBIT_TARGET = 3000;
const CALL_ORBIT_TOL = 1500;
const FINAL_EFF = 0.5;

const M0 = 5000;
const M_DRY = 800;
const ISP = 320;
const G0 = 9.80665e-3;
const VE = ISP * G0;

const DAYS_PER_SECOND = 150;
const MIN_PHASE_SEC = 2.0; // минимум реального времени на фазу

const REF_DV1 = 6.55;
const REF_ANGLE = 0;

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
  _phaseData: null,
};

const el = {
  viewPanel: document.getElementById("viewPanel"),
  canvas: document.getElementById("sky"),
  ctx: document.getElementById("sky").getContext("2d"),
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
  fuelOut: document.getElementById("fuelOut"),
  dJupOut: document.getElementById("dJupOut"),
  statusOut: document.getElementById("statusOut"),
  result: document.getElementById("result"),
  resultTitle: document.getElementById("resultTitle"),
  resultText: document.getElementById("resultText"),
};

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

/* ============================ Планирование ============================ */

// Угол Юпитера при старте вычисляется так, чтобы при данных Δv1 и угле
// аппарат прибывал в окно. Это делает игру играбельной при любых
// разумных параметрах — игрок настраивает наведение, а не борется с init.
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

  // Поворот на delta в одну сторону (знак не важен для vHelioOut,
  // т.к. модуль одинаков — но геометрия разная).
  const cosR = Math.cos(delta);
  const sinR = Math.sin(delta);
  const rx2 = rx * cosR - ry * sinR;
  const ry2 = rx * sinR + ry * cosR;

  const vHelioOut = Math.hypot(vJx + rx2, vJy + ry2);
  return {
    ok: true, vInf,
    deltaDeg: (delta * 180) / Math.PI,
    vHelioIn, vHelioOut,
  };
}

function computeJupiterToCallisto(hpKm) {
  const rp = R_JUPITER + Math.max(1000, hpKm);
  const ra = R_CALLISTO_ORBIT;
  if (ra <= rp) return { ok: false, reason: "geometry" };
  const a = (rp + ra) / 2;
  const periodSec = 2 * Math.PI * Math.sqrt(Math.pow(a, 3) / MU_JUP);
  const vAp = Math.sqrt(MU_JUP * (2 / ra - 1 / a));
  return {
    ok: true, a, periodSec,
    tTransferDays: (periodSec / 2) / 86400,
    rp, ra, vAp,
  };
}

function computeBrakeAtCallisto(vInfAtCall, hOrbitKm) {
  const rTarget = R_CALLISTO + Math.max(100, hOrbitKm);
  const vCirc = Math.sqrt(MU_CALL / rTarget);
  const vHyp = Math.sqrt(vInfAtCall * vInfAtCall + 2 * MU_CALL / rTarget);
  return { required: vHyp - vCirc, vCirc, vHyp, rTarget };
}

function fuelAfterDeltaV(mCurrent, dv) {
  if (dv <= 0) return mCurrent;
  return Math.max(M_DRY, mCurrent * Math.exp(-dv / VE));
}
function fuelPct() {
  const usable = M0 - M_DRY;
  return Math.max(0, Math.min(100, ((state.fuel - M_DRY) / usable) * 100));
}
function spendDv(dv) {
  if (dv <= 0) return true;
  const after = fuelAfterDeltaV(state.fuel, dv);
  if (after <= M_DRY + 1e-6) return false;
  state.fuel = after;
  state.dvSpent += dv;
  return true;
}

/* ============================ План миссии ============================ */

function planMission() {
  const orb = orbitalElementsFromDv1(state.dv1, state.startAngle);
  if (!orb.ok) return { ok: false, reason: orb.reason };
  if (orb.rApo < R_JUP) return { ok: false, reason: "no-jupiter" };

  // КЛЮЧЕВОЕ: угол Юпитера при старте пересчитывается под наши параметры,
  // чтобы попасть в окно. Так игра всегда играбельна.
  const jupAngle0 = computeJupiterAngle0ForParams(state.dv1, state.startAngle);
  if (jupAngle0 === null) return { ok: false, reason: "no-jupiter" };
  state.jupiterAngle0 = jupAngle0;

  const tCross = timeToJupiterOrbit(orb);
  if (tCross < 0) return { ok: false, reason: "no-jupiter" };

  const pJup = positionAtTime(orb, tCross);
  const jup = jupiterPositionAtTime(tCross);

  // После пересчёта угла промах должен быть ~0 (в пределах округления)
  const missAng = Math.abs(Math.atan2(Math.sin(pJup.nu - jup.angle), Math.cos(pJup.nu - jup.angle)));
  const arrivalSuccess = missAng <= HIT_WINDOW_RAD;

  const flyby = computeFlyby(pJup.v, jup, state.perijove);
  if (!flyby.ok) return { ok: false, reason: "flyby-" + flyby.reason };

  const j2c = computeJupiterToCallisto(state.perijove);
  if (!j2c.ok) return { ok: false, reason: "j2c" };

  const vCallisto = Math.sqrt(MU_JUP / R_CALLISTO_ORBIT);
  const vInfAtCall = Math.abs(j2c.vAp - vCallisto);
  const brakeInfo = computeBrakeAtCallisto(vInfAtCall, CALL_ORBIT_TARGET);
  const finalDv = (state.finalCorr / 1000) * FINAL_EFF;

  return {
    ok: true, orb, tCross, pJup, jup, missAng, arrivalSuccess,
    flyby, j2c, vInfAtCall, brakeInfo, finalDv,
  };
}

/* ============================ Канвас ============================ */

const view = { cx: 0, cy: 0, scale: 1, w: 0, h: 0 };

function resizeCanvas() {
  const panel = el.viewPanel;
  if (!panel) return;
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
  if (!w || !h) return;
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

  // Каллисто — только в фазе подлёта
  if (state.phase === "callisto-approach" || state.phase === "orbit") {
    const calAng = (2 * Math.PI / CALLISTO_PERIOD_DAYS) * state.t;
    const cx = jp.x + R_CALLISTO_ORBIT * Math.cos(calAng) * 0.0015;
    const cy = jp.y + R_CALLISTO_ORBIT * Math.sin(calAng) * 0.0015;
    // в масштабе орбиты Юпитера 1.88 млн км — это 0.25 px, поэтому
    // рисуем Каллисто рядом с Юпитером, увеличенно, для наглядности
    const cps = worldToScreen(jp.x + (R_JUP * 0.02) * Math.cos(calAng),
                               jp.y + (R_JUP * 0.02) * Math.sin(calAng));
    ctx.beginPath();
    ctx.arc(cps.sx, cps.sy, Math.max(5, w * 0.01), 0, Math.PI * 2);
    ctx.fillStyle = "#a58bff";
    ctx.fill();
  }

  if (state.elHelio) drawTrajectory(state.elHelio);

  // Аппарат: в фазе перелёта — на эллипсе; иначе — «у Юпитера»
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
    // у Юпитера / на орбите Каллисто
    const p = worldToScreen(jp.x, jp.y);
    ctx.beginPath();
    ctx.arc(p.sx, p.sy, Math.max(4, w * 0.008), 0, Math.PI * 2);
    ctx.fillStyle = "#ffffff";
    ctx.shadowBlur = 12;
    ctx.shadowColor = "#ffffff";
    ctx.fill();
    ctx.shadowBlur = 0;
  }
}

function drawCircleOrbit(r, color) {
  const ctx = el.ctx;
  const c = worldToScreen(0, 0);
  ctx.beginPath();
  ctx.arc(c.sx, c.sy, r * view.scale, 0, Math.PI * 2);
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.5;
  ctx.stroke();
}

function drawTrajectory(orb) {
  if (!orb || !isFinite(orb.e) || !isFinite(orb.aSemi)) return;
  if (orb.e < 0 || orb.e >= 1 || orb.aSemi <= 0) return;
  const ctx = el.ctx;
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

/* ============================ Параметры и подсказки ============================ */

function readParams() {
  state.dv1 = parseFloat(el.dv1.value) || REF_DV1;
  state.startAngle = parseFloat(el.angle.value) || 0;
  state.perijove = parseFloat(el.perijove.value) || 50000;
  state.jupAngle = parseFloat(el.jupAngle.value) || 0;
  state.brake = parseFloat(el.brake.value) || 0;
  state.finalCorr = parseFloat(el.final.value) || 0;

  el.dv1Out.textContent = state.dv1.toFixed(2);
  el.angleOut.textContent = state.startAngle.toFixed(0);
  el.perijoveOut.textContent = Math.round(state.perijove).toLocaleString("ru-RU");
  el.jupAngleOut.textContent = state.jupAngle.toFixed(0);
  el.brakeOut.textContent = state.brake.toFixed(2);
  el.finalOut.textContent = Math.round(state.finalCorr).toString();
}

function updateHints() {
  const orb = orbitalElementsFromDv1(state.dv1, state.startAngle);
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
  el.angleHint.textContent = "Наведение на Юпитер (авто при запуске).";
  el.perijoveHint.textContent = "Меньше — сильнее поворот. 5000–50000 км — сильно, >200000 — слабо.";
  el.jupAngleHint.textContent = "Пока не влияет на успех.";
  el.brakeHint.textContent = "Ориентир ~1.85 км/с для орбиты 3000 км. Точнее — в отчёте.";
  el.finalHint.textContent = "Малый импульс, чтобы попасть в допуск ±1500 км.";
}

/* ============================ Фазовая машина ============================ */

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
  el.phaseBadge.textContent = labels[name] || name;
  el.progressBar.style.width = "0%";
}

function phaseProgress() {
  if (!state.running) return 0;
  const now = performance.now() / 1000;
  const elapsed = now - state.phaseStartReal;
  return Math.min(1, Math.max(0, elapsed / state.phaseDurationReal));
}

/* ============================ Запуск ============================ */

function launch() {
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
  state._phaseData = null;

  el.result.classList.add("hidden");
  el.statusOut.textContent = "Планирование…";

  // Планируем
  const plan = planMission();
  console.log("[plan]", plan.ok ? { ok: true, tCross: plan.tCross.toFixed(0),
    missDeg: (plan.missAng * 180 / Math.PI).toFixed(2),
    requiredBrake: plan.brakeInfo.required.toFixed(2) } : plan);

  if (!plan.ok) {
    state.running = false;
    const msg = failureText(plan.reason);
    el.statusOut.textContent = "Старт невозможен";
    setPhase("idle", 0);
    showBad("Миссия невыполнима", msg);
    draw();
    return;
  }

  if (!spendDv(state.dv1)) {
    state.running = false;
    el.statusOut.textContent = "Старт невозможен";
    setPhase("idle", 0);
    showBad("Не хватает топлива", "Стартовый импульс израсходовал бы весь запас.");
    draw();
    return;
  }

  state.elHelio = plan.orb;
  state._plan = plan;

  // Длительность перелёта к Юпитеру в реальных секундах
  const travelRealSec = plan.tCross / DAYS_PER_SECOND;
  const phaseDur = Math.max(MIN_PHASE_SEC, travelRealSec);

  state.running = true;
  el.statusOut.textContent = "Полёт";
  setPhase("to-jupiter", phaseDur);
  state.lastFrame = performance.now();
  state.rafId = requestAnimationFrame(loop);
}

function failureText(reason) {
  if (reason === "escape") return "Импульса мало, чтобы покинуть Землю.";
  if (reason === "hyperbola") return "Орбита гиперболическая. Уменьшите Δv₁ или угол.";
  if (reason === "no-jupiter") return "Апогей меньше орбиты Юпитера. Увеличьте Δv₁.";
  if (reason && reason.startsWith("flyby-")) return "Гравманёвр: невалидные параметры.";
  if (reason === "j2c") return "Геометрия перехода к Каллисто не сходится.";
  return "Проверьте параметры.";
}

function showBad(title, text) {
  el.result.classList.remove("hidden");
  el.result.classList.remove("ok");
  el.result.classList.add("bad");
  el.resultTitle.textContent = title;
  el.resultText.textContent = text;
}

/* ============================ Цикл ============================ */

function loop(now) {
  if (!state.running) return;

  const plan = state._plan;
  if (!plan) { state.running = false; return; }

  // Модельное время идёт с ускорением
  const dtReal = Math.min((now - state.lastFrame) / 1000, 0.1);
  state.lastFrame = now;
  state.t += dtReal * DAYS_PER_SECOND;

  // Плавный прогресс полосы
  el.progressBar.style.width = (phaseProgress() * 100).toFixed(0) + "%";

  const elapsedPhase = performance.now() / 1000 - state.phaseStartReal;

  if (state.phase === "to-jupiter") {
    // Завершаем фазу по реальному времени фазы
    if (elapsedPhase >= state.phaseDurationReal) {
      state.t = plan.tCross;
      // Принудительно попадаем в окно: угол Юпитера посчитан так, чтобы
      // при tCross аппарат и Юпитер были рядом. Проверяем фактический промах.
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
      console.log("[phase] arrived at Jupiter");
      setPhase("flyby", MIN_PHASE_SEC);
    }
  } else if (state.phase === "flyby") {
    if (elapsedPhase >= state.phaseDurationReal) {
      console.log("[phase] flyby done, delta =", plan.flyby.deltaDeg.toFixed(1) + "°");
      // Мгновенно применяем новую скорость
      // Переход к Каллисто
      const approachSec = Math.max(MIN_PHASE_SEC, plan.j2c.tTransferDays * 86400 / 86400 / 10);
      setPhase("callisto-approach", Math.max(MIN_PHASE_SEC, plan.j2c.tTransferDays / 5));
    }
  } else if (state.phase === "callisto-approach") {
    if (elapsedPhase >= state.phaseDurationReal) {
      console.log("[phase] at Callisto, brake =", state.brake.toFixed(2),
        "required =", plan.brakeInfo.required.toFixed(2));
      // Торможение
      if (!spendDv(state.brake)) {
        finishMission("no-fuel-brake");
        return;
      }
      state._callDiff = state.brake - plan.brakeInfo.required;
      // Финальная коррекция
      const finalDv = (state.finalCorr / 1000) * FINAL_EFF;
      spendDv(finalDv);
      const effective = Math.abs(Math.abs(state._callDiff) - finalDv);
      state._effective = effective;
      const success = effective < 0.15 && Math.abs(state._callDiff) < 1.0;
      setPhase("orbit", MIN_PHASE_SEC);
      state._success = success;
      state._finishAt = performance.now() / 1000 + MIN_PHASE_SEC;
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
  el.tOut.textContent = Math.floor(state.t);
  el.dvOut.textContent = state.dvSpent.toFixed(2);
  el.fuelOut.textContent = Math.round(fuelPct()).toString();

  if (state.elHelio && state.phase === "to-jupiter") {
    const p = positionAtTime(state.elHelio, state.t);
    if (p) {
      el.vOut.textContent = p.v.toFixed(1);
      const jp = jupiterPositionAtTime(state.t);
      const d = Math.hypot(p.x - jp.x, p.y - jp.y) / 1e6;
      el.dJupOut.textContent = d.toFixed(1);
    }
  } else if (state._plan) {
    el.vOut.textContent = state._plan.flyby.vHelioOut.toFixed(1);
    el.dJupOut.textContent = "0.0";
  }
}

function finishMission(kind) {
  state.finished = true;
  state.running = false;
  cancelAnimationFrame(state.rafId);
  el.progressBar.style.width = "100%";

  el.result.classList.remove("hidden");
  const plan = state._plan || {};

  if (kind === "success") {
    el.statusOut.textContent = "Успех";
    setPhase("orbit", 0);
    el.phaseBadge.textContent = "Миссия выполнена";
    el.result.classList.remove("bad");
    el.result.classList.add("ok");
    el.resultTitle.textContent = "Успех: аппарат на орбите Каллисто";
    el.resultText.textContent =
      `Время миссии: ${Math.floor(state.t)} сут. ` +
      `ΔV: ${state.dvSpent.toFixed(2)} км/с. ` +
      `Топливо: ${Math.round(fuelPct())}%. ` +
      `Орбита: ${CALL_ORBIT_TARGET} ± ${CALL_ORBIT_TOL} км.`;
  } else if (kind === "miss-jupiter") {
    el.statusOut.textContent = "Неудача";
    el.result.classList.remove("ok");
    el.result.classList.add("bad");
    el.resultTitle.textContent = "Неудача: промах у Юпитера";
    el.resultText.textContent = `Аппарат прошёл мимо Юпитера. ΔV: ${state.dvSpent.toFixed(2)} км/с, топливо ${Math.round(fuelPct())}%.`;
  } else if (kind === "no-fuel-brake") {
    el.statusOut.textContent = "Неудача";
    el.result.classList.remove("ok");
    el.result.classList.add("bad");
    el.resultTitle.textContent = "Неудача: нет топлива на торможение";
    el.resultText.textContent = `На торможение ${state.brake.toFixed(2)} км/с не хватает топлива.`;
  } else if (kind === "orbit-miss") {
    el.statusOut.textContent = "Неудача";
    el.result.classList.remove("ok");
    el.result.classList.add("bad");
    el.resultTitle.textContent = "Неудача: орбита вне допуска";
    const req = plan.brakeInfo ? plan.brakeInfo.required.toFixed(2) : "?";
    el.resultText.textContent =
      `Торможение ${state.brake.toFixed(2)} км/с, требуется ${req}. ` +
      `Остаточная ошибка ${(state._effective || 0).toFixed(2)} км/с (допуск 0.15). ` +
      `ΔV: ${state.dvSpent.toFixed(2)} км/с.`;
  } else {
    el.statusOut.textContent = "Неудача";
    el.result.classList.remove("ok");
    el.result.classList.add("bad");
    el.resultTitle.textContent = "Неудача";
    el.resultText.textContent = "Нажмите «Заново».";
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

  el.result.classList.add("hidden");
  el.statusOut.textContent = "Ожидание запуска";
  el.tOut.textContent = "0";
  el.vOut.textContent = "—";
  el.dvOut.textContent = "0.00";
  el.fuelOut.textContent = "100";
  el.dJupOut.textContent = "—";
  setPhase("idle", 0);
  el.progressBar.style.width = "0%";
  updateHints();
  draw();
}

/* ============================ Управление ============================ */

function updateOutputs() {
  readParams();
  updateHints();
}

document.querySelectorAll("button.step").forEach((btn) => {
  btn.addEventListener("click", () => {
    const target = btn.dataset.target;
    const delta = parseFloat(btn.dataset.delta);
    const input = document.getElementById(target);
    const min = parseFloat(input.min);
    const max = parseFloat(input.max);
    const val = parseFloat(input.value) + delta;
    input.value = String(Math.max(min, Math.min(max, val)));
    updateOutputs();
    draw();
  });
});

el.dv1.addEventListener("input", updateOutputs);
el.angle.addEventListener("input", updateOutputs);
el.perijove.addEventListener("input", updateOutputs);
el.jupAngle.addEventListener("input", updateOutputs);
el.brake.addEventListener("input", updateOutputs);
el.final.addEventListener("input", updateOutputs);
el.launchBtn.addEventListener("click", launch);
el.resetBtn.addEventListener("click", reset);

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
if (typeof ResizeObserver !== "undefined") {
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
scheduleResize();
