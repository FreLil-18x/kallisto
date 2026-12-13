"use strict";

/* =====================================================================
   Миссия Каллисто — v2.0. Полный сценарий.

   Этапы:
     A. Старт с Земли (импульс Δv1, угол theta).
     B. Гелиоцентрический перелёт (эллипс Кеплера).
     C. Прибытие к Юпитеру (пересечение орбиты).
     D. Гравманёвр: гиперболический пролёт с перицентром hp,
        поворот скорости на угол δ = 2*arcsin(1/(1+rp*v∞²/μ_J)).
        ΔV аппарата = 0.
     E. Переход к Каллисто (эллипс вокруг Юпитера).
     F. Торможение у Каллисто (импульс на capture).
     G. Финальная коррекция (малый импульс).
     H. Проверка допуска по орбите Каллисто.

   Топливо: Циолковский. m0 = 5000, m_dry = 800, Isp = 320.
   Модель плоская, импульсная. Все числа условные, но объяснимые.
   ===================================================================== */

// --- Константы Солнечной системы ---
const MU_SUN = 1.32712440018e11;
const AU = 149.6e6;
const R_EARTH = AU;
const R_JUP = 5.2 * AU;
const R_CALLISTO_ORBIT = 1.8827e6; // км, радиус орбиты Каллисто вокруг Юпитера
const R_CALLISTO = 2410;            // км, радиус Каллисто
const R_JUPITER = 69911;            // км, радиус Юпитера

const V_EARTH = Math.sqrt(MU_SUN / R_EARTH);
const MU_EARTH = 398600.4418;
const R_LEO = 6571;
const V_ORB_EARTH = Math.sqrt(MU_EARTH / R_LEO);
const V_ESC_EARTH = Math.sqrt(2 * MU_EARTH / R_LEO);

const MU_JUP = 1.26686534e8;   // км^3/с^2
const MU_CALL = 7179.289;      // км^3/с^2

const JUPITER_PERIOD_DAYS = 4332.6;
const CALLISTO_PERIOD_DAYS = 16.689;  // вокруг Юпитера
const HIT_WINDOW_RAD = 10 * Math.PI / 180;
const HIT_WINDOW_KM = R_JUP * HIT_WINDOW_RAD;

// Каллисто: допуск по орбите вокруг неё
const CALL_ORBIT_TARGET = 3000;   // км над поверхностью
const CALL_ORBIT_TOL = 1500;      // ± км
const FINAL_EFF = 0.5;             // эффективность финальной коррекции (м/с на 1 м/с)

// Топливо
const M0 = 5000;
const M_DRY = 800;
const ISP = 320;
const G0 = 9.80665e-3; // км/с^2
const VE = ISP * G0;    // км/с, эффективная скорость истечения

const DAYS_PER_SECOND = 60; // ускорение времени

// --- Эталонные параметры для стартового угла Юпитера ---
const REF_DV1 = 6.55;
const REF_ANGLE = 0;

// --- Состояние ---
const state = {
  running: false,
  finished: false,
  t: 0,
  // Параметры игрока
  dv1: REF_DV1,
  startAngle: REF_ANGLE,
  perijove: 50000,
  jupAngle: 0,
  brake: 1.80,
  finalCorr: 80,
  // Текущие расчётные данные
  elHelio: null,
  jupiterAngle0: 0,
  // Гравманёвр
  flyby: null,     // { vInfIn, vInfOut, deltaRad, vHelioOut, jupAngle }
  jupArrival: null,// { tCross, missRad, success }
  // Каллисто-этап
  callisto: null,  // { tTransfer, vInfAtCall, requiredBrake, achievedOrbit }
  // Прогресс/телефония
  phase: "Ожидание запуска",
  fuel: M0 - M_DRY,
  dvSpent: 0,
  result: null,
  lastFrame: 0,
  rafId: 0,
};

// --- DOM ---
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
  phaseOut: document.getElementById("phaseOut"),
  tOut: document.getElementById("tOut"),
  vOut: document.getElementById("vOut"),
  dvOut: document.getElementById("dvOut"),
  fuelOut: document.getElementById("fuelOut"),
  dJupOut: document.getElementById("dJupOut"),
  dCalOut: document.getElementById("dCalOut"),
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
    vHelio: Math.sqrt(v2),
    periodDays,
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

function callistoPositionAtTime(tDays) {
  const w = (2 * Math.PI) / CALLISTO_PERIOD_DAYS;
  const ang = w * tDays;
  const jp = jupiterPositionAtTime(tDays);
  return {
    x: jp.x + R_CALLISTO_ORBIT * Math.cos(ang),
    y: jp.y + R_CALLISTO_ORBIT * Math.sin(ang),
    angle: ang,
  };
}

function timeToJupiterOrbit(orb) {
  if (!orb) return -1;
  if (orb.rApo < R_JUP) return -1;
  let lo = 0;
  let hi = orb.periodDays / 2;
  for (let i = 0; i < 50; i++) {
    const mid = (lo + hi) / 2;
    const p = positionAtTime(orb, mid);
    if (!p) return -1;
    if (p.r > R_JUP) hi = mid; else lo = mid;
  }
  return (lo + hi) / 2;
}

// --- Гравманёвр ---

// Гиперболический пролёт Юпитера: v∞ (относительно планеты), r_p = R_J + hp.
// Угол поворота δ = 2*asin(1/(1 + r_p*v∞²/μ_J)).
// В системе Юпитера |v∞_out| = |v∞_in|, вектор повёрнут на δ.
function computeFlyby(vHelioIn, jupPos, hpKm, relAngleDeg) {
  const hp = Math.max(hpKm, 1000);
  const rp = R_JUPITER + hp;

  // Вектор скорости Юпитера (круговая орбита)
  const vJup = Math.sqrt(MU_SUN / R_JUP);
  const vJx = -vJup * Math.sin(jupPos.angle);
  const vJy = vJup * Math.cos(jupPos.angle);

  // Скорость аппарата в гелиоцентрической системе: упрощаем — считаем,
  // что в момент пересечения скорость направлена тангенциально.
  // Угол направления скорости относительно радиус-вектора считаем ~90°
  // (в афелии эллипса скорость тангенциальна).
  const vx = -vHelioIn * Math.sin(jupPos.angle);
  const vy = vHelioIn * Math.cos(jupPos.angle);

  // Скорость относительно Юпитера
  const rx = vx - vJx;
  const ry = vy - vJy;
  const vInf = Math.hypot(rx, ry);

  if (vInf < 0.1) {
    return { ok: false, reason: "zero-vinf" };
  }

  // Угол поворота
  const sinHalf = 1 / (1 + (rp * vInf * vInf) / MU_JUP);
  if (sinHalf > 1) return { ok: false, reason: "close" };
  const delta = 2 * Math.asin(sinHalf);

  // Поворот вектора (rx, ry) на угол delta в плоскости, с выбором знака
  // relAngleDeg задаёт, в какую сторону поворачивать.
  const sign = relAngleDeg >= 0 ? 1 : -1;
  const rotAngle = sign * delta;
  const cosR = Math.cos(rotAngle);
  const sinR = Math.sin(rotAngle);
  const rx2 = rx * cosR - ry * sinR;
  const ry2 = rx * sinR + ry * cosR;

  // Обратно в гелиоцентрическую
  const vxOut = vJx + rx2;
  const vyOut = vJy + ry2;
  const vHelioOut = Math.hypot(vxOut, vyOut);

  return {
    ok: true,
    vInf, deltaDeg: (delta * 180) / Math.PI,
    vHelioIn, vHelioOut,
    vxOut, vyOut,
    rp,
  };
}

// --- Переход Юпитер → Каллисто ---

// Эллипс вокруг Юпитера с перицентром r_p (у Юпитера) и апоцентром
// на орбите Каллисто. Время перелёта — половина периода.
// Скорость относительно Юпитера на апоцентре (у Каллисто) — v_ap.
function computeJupiterToCallisto(hpKm) {
  const rp = R_JUPITER + Math.max(1000, hpKm);
  const ra = R_CALLISTO_ORBIT;
  if (ra <= rp) return { ok: false, reason: "geometry" };

  const a = (rp + ra) / 2;
  const periodSec = 2 * Math.PI * Math.sqrt(Math.pow(a, 3) / MU_JUP);
  const tTransfer = periodSec / 2; // сек

  // Скорость на апоцентре (у Каллисто) относительно Юпитера
  const vAp = Math.sqrt(MU_JUP * (2 / ra - 1 / a));

  return {
    ok: true,
    a, periodSec, tTransferSec: tTransfer, tTransferDays: tTransfer / 86400,
    rp, ra, vAp,
  };
}

// --- Торможение у Каллисто ---

// Скорость аппарата относительно Каллисто на подлёте v∞_C.
// Приближение: v∞_C ≈ |vAp - vCallisto_orbital|.
// Требуемый импульс для круговой орбиты rTarget = R_CALLISTO + h_orbit.
function computeBrakeAtCallisto(vInfAtCall, hOrbitKm) {
  const rTarget = R_CALLISTO + Math.max(100, hOrbitKm);
  const vCirc = Math.sqrt(MU_CALL / rTarget);
  const vHyp = Math.sqrt(vInfAtCall * vInfAtCall + 2 * MU_CALL / rTarget);
  const required = vHyp - vCirc;
  return { required, vCirc, vHyp, rTarget };
}

// --- Топливо ---
function fuelAfterDeltaV(mCurrent, dv) {
  if (dv <= 0) return mCurrent;
  const m = mCurrent * Math.exp(-dv / VE);
  return Math.max(M_DRY, m);
}
function dvFromFuel(mCurrent, mAfter) {
  if (mAfter >= mCurrent) return 0;
  return VE * Math.log(mCurrent / mAfter);
}

/* ============================ Инициализация угла Юпитера ============================ */

function initJupiterStartAngle() {
  const res = orbitalElementsFromDv1(REF_DV1, REF_ANGLE);
  if (!res.ok) { state.jupiterAngle0 = 0; return; }
  const tCross = timeToJupiterOrbit(res);
  if (tCross < 0) { state.jupiterAngle0 = 0; return; }
  const p = positionAtTime(res, tCross);
  if (!p) { state.jupiterAngle0 = 0; return; }
  const w = (2 * Math.PI) / JUPITER_PERIOD_DAYS;
  let a0 = p.nu - w * tCross;
  a0 = ((a0 + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI;
  state.jupiterAngle0 = a0;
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
  const panelRect = panel.getBoundingClientRect();
  const legend = panel.querySelector(".legend");
  const legendH = legend ? legend.getBoundingClientRect().height : 0;
  const availW = Math.max(80, panelRect.width - padX);
  const availH = Math.max(80, panelRect.height - padY - legendH - gap);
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
  // Вписываем орбиту Юпитера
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

  // Солнце
  const s = worldToScreen(0, 0);
  ctx.beginPath();
  ctx.arc(s.sx, s.sy, Math.max(5, w * 0.01), 0, Math.PI * 2);
  ctx.fillStyle = "#ffd166";
  ctx.fill();

  // Земля (стартовая)
  const earth = worldToScreen(R_EARTH, 0);
  ctx.beginPath();
  ctx.arc(earth.sx, earth.sy, Math.max(4, w * 0.008), 0, Math.PI * 2);
  ctx.fillStyle = "#5ad1ff";
  ctx.fill();

  // Юпитер
  const jp = jupiterPositionAtTime(state.t);
  const jps = worldToScreen(jp.x, jp.y);
  ctx.beginPath();
  ctx.arc(jps.sx, jps.sy, Math.max(6, w * 0.012), 0, Math.PI * 2);
  ctx.fillStyle = "#ff9f43";
  ctx.fill();

  // Окно (визуальное)
  if (!state.jupiterAngle0) drawWindowArc(jp.angle);

  // Траектория по этапам
  if (state.elHelio) drawTrajectory(state.elHelio);

  // Аппарат
  const p = getShipPosition();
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

  // Каллисто — только когда у Юпитера
  if (state.phase === "Каллисто" || state.finished) {
    const cal = callistoPositionAtTime(state.t);
    // Позиция относительно Юпитера
    const jp0 = jupiterPositionAtTime(state.t);
    const dx = cal.x - jp0.x;
    const dy = cal.y - jp0.y;
    const cps = worldToScreen(jp0.x + dx, jp0.y + dy);
    ctx.beginPath();
    ctx.arc(cps.sx, cps.sy, Math.max(5, w * 0.01), 0, Math.PI * 2);
    ctx.fillStyle = "#a58bff";
    ctx.fill();
  }
}

function getShipPosition() {
  if (state.phase === "Перелёт к Юпитеру" && state.elHelio) {
    return positionAtTime(state.elHelio, state.t);
  }
  if ((state.phase === "Гравманёвр" || state.phase === "К Юпитеру" || state.phase === "Каллисто") && state.elHelio) {
    return positionAtTime(state.elHelio, state.t);
  }
  return null;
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

function drawWindowArc(jpAngle) {
  const ctx = el.ctx;
  const rOuter = R_JUP * 1.04;
  const segs = 30;
  const win = HIT_WINDOW_RAD;
  ctx.beginPath();
  for (let i = 0; i <= segs; i++) {
    const a = jpAngle - win + (2 * win) * (i / segs);
    const pt = worldToScreen(rOuter * Math.cos(a), rOuter * Math.sin(a));
    if (i === 0) ctx.moveTo(pt.sx, pt.sy); else ctx.lineTo(pt.sx, pt.sy);
  }
  ctx.strokeStyle = "rgba(74,222,128,0.9)";
  ctx.lineWidth = 3;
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

/* ============================ Логика этапов ============================ */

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

// Сводка "что получится", пока игра не запущена.
function updateHints() {
  // Δv1: апогей
  const orb = orbitalElementsFromDv1(state.dv1, state.startAngle);
  el.dv1Hint.classList.remove("ok", "bad");
  if (!orb.ok) {
    el.dv1Hint.classList.add("bad");
    if (orb.reason === "hyperbola") el.dv1Hint.textContent = "Гипербола: аппарат улетает из системы. Уменьшите Δv₁.";
    else if (orb.reason === "escape") el.dv1Hint.textContent = "Слишком мало: не покидаем Землю (нужно ≥ ~3.2 км/с).";
    else el.dv1Hint.textContent = "Невалидные параметры.";
  } else {
    el.dv1Hint.classList.add(orb.rApo >= R_JUP ? "ok" : "bad");
    el.dv1Hint.textContent = `Апогей ${(orb.rApo / AU).toFixed(2)} а.е. (нужно ≥ 5.20)`;
  }

  // Угол
  el.angleHint.textContent = "Влияет на точку прибытия. Подбирается опытно или коррекцией после запуска.";

  // Гравманёвр
  el.perijoveHint.textContent = "Меньше перицентр — сильнее поворот. 5000–50000 км — сильный манёвр; >200000 — слабый.";
  el.jupAngleHint.textContent = "Знак определяет сторону облёта (по/против орбиты Юпитера).";

  // Торможение
  el.brakeHint.textContent = `Ориентир: ~1.8–1.9 км/с для круговой орбиты ~3000 км. Точнее — в отчёте.`;

  // Финальная коррекция
  el.finalHint.textContent = "Малый импульс, чтобы попасть в допуск ±1500 км.";
}

function setTelemetryIdle() {
  el.phaseOut.textContent = "—";
  el.tOut.textContent = "0";
  el.vOut.textContent = "—";
  el.dvOut.textContent = "0.00";
  el.fuelOut.textContent = "100";
  el.dJupOut.textContent = "—";
  el.dCalOut.textContent = "—";
  el.statusOut.textContent = "Ожидание запуска";
}

function fuelPct() {
  const usable = M0 - M_DRY;
  return Math.max(0, Math.min(100, ((state.fuel - M_DRY) / usable) * 100));
}

function spendDv(dvKmS) {
  if (dvKmS <= 0) return true;
  const need = state.fuel;
  const after = fuelAfterDeltaV(need, dvKmS);
  if (after <= M_DRY + 1e-6) {
    // Не хватает топлива
    return false;
  }
  state.fuel = after;
  state.dvSpent += dvKmS;
  return true;
}

/* ============================ Планирование миссии ============================ */

function planMission() {
  // Этап A: старт — Δv1.
  const orb = orbitalElementsFromDv1(state.dv1, state.startAngle);
  if (!orb.ok) {
    return { ok: false, reason: orb.reason };
  }
  const tCross = timeToJupiterOrbit(orb);
  if (tCross < 0) {
    return { ok: false, reason: "no-jupiter" };
  }
  const pJup = positionAtTime(orb, tCross);
  const jup = jupiterPositionAtTime(tCross);
  const missAng = Math.abs(Math.atan2(Math.sin(pJup.nu - jup.angle), Math.cos(pJup.nu - jup.angle)));
  const arrivalSuccess = missAng <= HIT_WINDOW_RAD;

  // Гравманёвр: v∞_in и поворот
  const flyby = computeFlyby(pJup.v, jup, state.perijove, state.jupAngle);
  if (!flyby.ok) return { ok: false, reason: "flyby-" + flyby.reason };

  // Переход к Каллисто
  const j2c = computeJupiterToCallisto(state.perijove);
  if (!j2c.ok) return { ok: false, reason: "j2c" };

  // Скорость Каллисто вокруг Юпитера
  const vCallisto = Math.sqrt(MU_JUP / R_CALLISTO_ORBIT);
  const vInfAtCall = Math.abs(j2c.vAp - vCallisto);

  // Требуемый тормозной импульс
  const brakeInfo = computeBrakeAtCallisto(vInfAtCall, CALL_ORBIT_TARGET);

  // Финальная коррекция в м/с → км/с
  const finalDv = (state.finalCorr / 1000) * FINAL_EFF;

  return {
    ok: true,
    orb, tCross, pJup, jup, missAng, arrivalSuccess,
    flyby, j2c, vInfAtCall, brakeInfo, finalDv,
  };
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

  // План
  const plan = planMission();
  if (!plan.ok) {
    state.elHelio = null;
    state.running = false;
    el.statusOut.textContent = "Старт невозможен";
    showBad("Миссия невыполнима", failureText(plan.reason));
    draw();
    return;
  }

  // Расход на старт
  if (!spendDv(state.dv1)) {
    state.running = false;
    state.elHelio = null;
    showBad("Не хватает топлива", `Стартовый импульс ${state.dv1.toFixed(2)} км/с израсходовал бы весь запас.`);
    draw();
    return;
  }

  state.elHelio = plan.orb;
  state.jupiterAngle0 = state.jupiterAngle0; // не трогаем — задано при init
  state.phase = "Перелёт к Юпитеру";
  state.running = true;
  state._plan = plan;

  el.result.classList.add("hidden");
  el.phaseOut.textContent = state.phase;
  el.statusOut.textContent = "Полёт";

  state.lastFrame = performance.now();
  state.rafId = requestAnimationFrame(loop);
}

function failureText(reason) {
  if (reason === "escape") return "Импульса мало, чтобы покинуть Землю.";
  if (reason === "hyperbola") return "Орбита гиперболическая: аппарат улетает из системы. Уменьшите Δv₁ или угол.";
  if (reason === "no-jupiter") return "Апогей меньше орбиты Юпитера. Увеличьте Δv₁.";
  if (reason && reason.startsWith("flyby-")) return "Параметры гравманёвра невалидны (нужен разумный перицентр).";
  if (reason === "j2c") return "Геометрия перехода к Каллисто не сходится. Увеличьте перицентр у Юпитера.";
  return "Проверьте параметры.";
}

function loop(now) {
  if (!state.running) return;
  const dtReal = Math.min((now - state.lastFrame) / 1000, 0.1);
  state.lastFrame = now;
  state.t += dtReal * DAYS_PER_SECOND;

  const plan = state._plan;

  // Фаза 1: перелёт к Юпитеру
  if (state.phase === "Перелёт к Юпитеру") {
    if (state.t >= plan.tCross) {
      // Смена фазы
      state.t = plan.tCross;
      if (!plan.arrivalSuccess) {
        // Прибыли вне окна — но гравманёвр всё равно моделируем
        // (в реальности пролёт далеко от Юпитера = слабое возмущение,
        // но для игры покажем «промах» и завершим)
        finishMission("miss-jupiter");
        return;
      }
      // Ок!
      state.phase = "Гравманёвр";
      el.phaseOut.textContent = state.phase;
      // Пересчитываем гелиоцентрическую орбиту с новой скоростью
      applyHelioOutFromFlyby(plan.flyby);
      state._tFlybyStart = state.t;
    }
  }
  // Фаза 2: гравманёвр (мгновенно сменяется на «к Юпитеру»)
  if (state.phase === "Гравманёвр") {
    // Манёвр считаем мгновенным; сразу переходим к переходу
    state.phase = "К Юпитеру";
    el.phaseOut.textContent = "Подлёт к Каллисто";
    state._tCallStart = state.t;
    state._callDuration = plan.j2c.tTransferDays;
  }
  // Фаза 3: переход к Каллисто
  if (state.phase === "К Юпитеру") {
    if (state.t - state._tCallStart >= state._callDuration) {
      state.t = state._tCallStart + state._callDuration;
      // Торможение у Каллисто
      const required = plan.brakeInfo.required;
      const actual = state.brake;
      if (!spendDv(actual)) {
        finishMission("no-fuel-brake");
        return;
      }
      const diff = actual - required;
      state._callDiff = diff;
      state.phase = "Каллисто";
      el.phaseOut.textContent = "Орбита Каллисто";
    }
  }
  // Фаза 4: Каллисто — ждём финальной коррекции и проверяем
  if (state.phase === "Каллисто") {
    if (!state._finalDone) {
      state._finalDone = true;
      // Финальная коррекция: малый импульс, тратит топливо
      const finalDv = (state.finalCorr / 1000) * FINAL_EFF;
      spendDv(finalDv);
      // Оценка попадания в допуск:
      // |diff_brake| уменьшает остаток, finalDv "добивает" до допуска.
      const diff = Math.abs(state._callDiff);
      // Если торможение недостаточное — большой промах по скорости,
      // => орбита не круговая, а эллипс/гипербола.
      const speedMiss = diff; // км/с
      // Грубая оценка радиального промаха: speedMiss * T / (2π) ...
      // Для учебной игры: если |diff| < 0.3 км/с и finalDv помогает — успех.
      const finalAssist = finalDv;
      const effective = Math.abs(speedMiss - finalAssist);
      // Допуск: effective < 0.15 км/с — попадание, иначе промах
      const success = effective < 0.15 && diff < 1.0;
      // Записываем
      state._success = success;
      state._effective = effective;
      finishMission(success ? "success" : "orbit-miss");
      return;
    }
  }

  // Телеметрия
  updateTelemetry(plan);
  draw();
  state.rafId = requestAnimationFrame(loop);
}

function updateTelemetry(plan) {
  el.tOut.textContent = Math.floor(state.t);
  el.dvOut.textContent = state.dvSpent.toFixed(2);
  el.fuelOut.textContent = Math.round(fuelPct()).toString();

  if (state.phase === "Перелёт к Юпитеру" && state.elHelio) {
    const p = positionAtTime(state.elHelio, state.t);
    if (p) {
      el.vOut.textContent = p.v.toFixed(1);
      const jp = jupiterPositionAtTime(state.t);
      const d = Math.hypot(p.x - jp.x, p.y - jp.y) / 1e6;
      el.dJupOut.textContent = d.toFixed(1);
    }
  } else if (state.elHelio) {
    const p = positionAtTime(state.elHelio, state.t);
    if (p) {
      el.vOut.textContent = p.v.toFixed(1);
      const jp = jupiterPositionAtTime(state.t);
      const d = Math.hypot(p.x - jp.x, p.y - jp.y) / 1e6;
      el.dJupOut.textContent = d.toFixed(1);
    }
    // До Каллисто
    if (state.phase === "К Юпитеру" || state.phase === "Каллисто") {
      const cal = callistoPositionAtTime(state.t);
      const jp = jupiterPositionAtTime(state.t);
      const shipX = jp.x + (state.phase === "К Юпитеру" ? 0 : 0);
      // Расстояние от аппарата до Каллисто (аппарат «у Юпитера» для фазы перехода)
      const dCal = Math.hypot(cal.x - shipX, cal.y - jp.y) / 1e6;
      el.dCalOut.textContent = dCal.toFixed(1);
    }
  }
}

function applyHelioOutFromFlyby(flyby) {
  // Строим новую гелиоцентрическую орбиту из (r, v) на момент выхода из
  // сферы Юпитера. Упрощение: считаем, что это всё ещё r ≈ R_JUP,
  // а скорость v_helio_out из flyby.
  const r = R_JUP;
  const v = flyby.vHelioOut;
  // Направление скорости — тангенциальное (упрощение):
  const energy = v * v / 2 - MU_SUN / r;
  if (energy >= 0) {
    // Улетает — фиксируем "невозможно"
    state.elHelio = null;
    return;
  }
  const aSemi = -MU_SUN / (2 * energy);
  const h = r * v;
  const eSq = 1 + (2 * energy * h * h) / (MU_SUN * MU_SUN);
  if (eSq < 0) return;
  const e = Math.sqrt(eSq);
  const periodSec = 2 * Math.PI * Math.sqrt(Math.pow(aSemi, 3) / MU_SUN);
  const periodDays = periodSec / 86400;
  state.elHelio = {
    ok: true, aSemi, e, h, energy,
    vHelio: v, periodDays,
    rApo: aSemi * (1 + e),
    startAngle: 0,
  };
}

function finishMission(kind) {
  state.finished = true;
  state.running = false;
  cancelAnimationFrame(state.rafId);

  el.result.classList.remove("hidden");

  if (kind === "success") {
    el.statusOut.textContent = "Успех";
    el.result.classList.remove("bad");
    el.result.classList.add("ok");
    el.resultTitle.textContent = "Успех: аппарат на орбите Каллисто";
    el.resultText.textContent =
      `Время миссии: ${Math.floor(state.t)} сут. ` +
      `ΔV потрачено: ${state.dvSpent.toFixed(2)} км/с. ` +
      `Остаток топлива: ${Math.round(fuelPct())}%. ` +
      `Орбита: ${CALL_ORBIT_TARGET} ± ${CALL_ORBIT_TOL} км.`;
  } else if (kind === "miss-jupiter") {
    el.statusOut.textContent = "Неудача";
    el.result.classList.remove("ok");
    el.result.classList.add("bad");
    el.resultTitle.textContent = "Неудача: промах у Юпитера";
    el.resultText.textContent =
      `Аппарат прошёл мимо Юпитера (вне окна ±10°). ` +
      `ΔV: ${state.dvSpent.toFixed(2)} км/с, топливо ${Math.round(fuelPct())}%. ` +
      `Попробуйте другой угол старта или Δv₁.`;
  } else if (kind === "no-fuel-brake") {
    el.statusOut.textContent = "Неудача";
    el.result.classList.remove("ok");
    el.result.classList.add("bad");
    el.resultTitle.textContent = "Неудача: не хватило топлива на торможение";
    el.resultText.textContent =
      `На торможение у Каллисто нужно ${state.brake.toFixed(2)} км/с, ` +
      `но топлива осталось на ${Math.max(0, fuelPct()).toFixed(0)}%. ` +
      `Уменьшите Δv₁, гравманёвр или торможение.`;
  } else if (kind === "orbit-miss") {
    el.statusOut.textContent = "Неудача";
    el.result.classList.remove("ok");
    el.result.classList.add("bad");
    el.resultTitle.textContent = "Неудача: орбита вне допуска";
    el.resultText.textContent =
      `Торможение ${state.brake.toFixed(2)} км/с, требуется ${(state._plan.brakeInfo.required).toFixed(2)}. ` +
      `Остаточная ошибка ${state._effective.toFixed(2)} км/с больше допуска 0.15. ` +
      `ΔV: ${state.dvSpent.toFixed(2)} км/с. Подберите торможение и финальную коррекцию.`;
  } else {
    el.statusOut.textContent = "Неудача";
    el.result.classList.remove("ok");
    el.result.classList.add("bad");
    el.resultTitle.textContent = "Неудача";
    el.resultText.textContent = "Что-то пошло не так. Нажмите «Заново».";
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
  state._callDuration = 0;
  state._tCallStart = 0;
  state._tFlybyStart = 0;
  state._finalDone = false;
  state.phase = "Ожидание запуска";

  el.result.classList.add("hidden");
  setTelemetryIdle();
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

// Коррекция угла стрелками после запуска
document.addEventListener("keydown", (e) => {
  if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
  if (state.running) {
    const delta = e.key === "ArrowLeft" ? -1 : 1;
    const a = parseFloat(el.angle.value) + delta;
    el.angle.value = String(Math.max(-180, Math.min(180, a)));
    readParams();
    // Если летим — пересчитываем орбиту с новым углом
    if (state.elHelio) {
      const orb = orbitalElementsFromDv1(state.dv1, state.startAngle);
      if (orb.ok) state.elHelio = orb;
    }
    draw();
    e.preventDefault();
  }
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

initJupiterStartAngle();
readParams();
setTelemetryIdle();
updateHints();
scheduleResize();
