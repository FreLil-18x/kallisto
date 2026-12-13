"use strict";

/* =====================================================================
   Модель (v1.6). Ключевые изменения против v1.5:

   1. Стартовый угол Юпитера больше не фиксирован "от балды".
      При инициализации он вычисляется так, чтобы при эталонных
      параметрах (dv1 = 6.55, θ = 0) аппарат приходил в окно.
      Формула: jupiterAngle0 = arrivalNu + HIT_WINDOW_RAD - смещение
      Юпитера за время перелёта. Это делает игру играбельной.

   2. Диапазон угла старта расширен до ±180° — можно "довернуть"
      траекторию к Юпитеру. То же для коррекции стрелками после запуска.

   3. Окно попадания расширено до ±10° (≈ сфера Хила Юпитера
      по порядку величины — для учебной игры честный допуск).

   4. Кнопка "Подсказка: подобрать угол" численно ищет угол θ,
      при котором текущий dv1 даёт попадание, и подставляет его
      в ползунок. Игрок видит, как это работает, и может крутить сам.

   5. Живая подсказка под ползунками показывает апогей и ожидаемый
      промах по углу.
   ===================================================================== */

const MU_SUN = 1.32712440018e11;
const AU = 149.6e6;
const R_EARTH = AU;
const R_JUP = 5.2 * AU;
const V_EARTH = Math.sqrt(MU_SUN / R_EARTH);
const MU_EARTH = 398600.4418;
const R_LEO = 6571;
const V_ORB_EARTH = Math.sqrt(MU_EARTH / R_LEO);
const V_ESC_EARTH = Math.sqrt(2 * MU_EARTH / R_LEO);
const V_ESCAPE_SUN = Math.sqrt(2 * MU_SUN / R_EARTH);

const HIT_WINDOW_RAD = 10 * Math.PI / 180; // ±10°
const HIT_WINDOW_KM = R_JUP * HIT_WINDOW_RAD;
const JUPITER_PERIOD_DAYS = 4332.6;

const DAYS_PER_SECOND = 20;

// Эталонные параметры: при них гарантированно попадаем
const REF_DV1 = 6.55;
const REF_ANGLE = 0;

const state = {
  running: false,
  finished: false,
  t: 0,
  dv1: REF_DV1,
  startAngle: REF_ANGLE,
  angleAdjust: 0,
  el: null,
  jupiterAngle0: 0,   // будет вычислен в initJupiterStartAngle()
  result: null,
  lastFrame: 0,
  rafId: 0,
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
  launchBtn: document.getElementById("launchBtn"),
  hintBtn: document.getElementById("hintBtn"),
  resetBtn: document.getElementById("resetBtn"),
  tOut: document.getElementById("tOut"),
  vOut: document.getElementById("vOut"),
  dvOut: document.getElementById("dvOut"),
  angOut: document.getElementById("angOut"),
  dOut: document.getElementById("dOut"),
  statusOut: document.getElementById("statusOut"),
  result: document.getElementById("result"),
  resultTitle: document.getElementById("resultTitle"),
  resultText: document.getElementById("resultText"),
};

/* ============================ Физика ============================ */

function orbitalElementsFromDv1(dv1, startAngleDeg) {
  const debug = { dv: dv1, angle: startAngleDeg, vInf: null, vHelio: null, energy: null, e: null, rApoAU: null };
  const dv = Number.isFinite(dv1) ? Math.max(dv1, 0) : 0;
  debug.dv = dv;

  const vOrbPlus = V_ORB_EARTH + dv;
  const vInfSq = vOrbPlus * vOrbPlus - V_ESC_EARTH * V_ESC_EARTH;
  if (!(vInfSq > 0)) return { ok: false, reason: "escape", debug };

  const vInf = Math.sqrt(vInfSq);
  debug.vInf = vInf;

  const theta = (startAngleDeg * Math.PI) / 180;
  const vRad = vInf * Math.sin(theta);
  const vTan = V_EARTH + vInf * Math.cos(theta);

  const r = R_EARTH;
  const v2 = vRad * vRad + vTan * vTan;
  debug.vHelio = Math.sqrt(v2);

  const energy = v2 / 2 - MU_SUN / r;
  debug.energy = energy;
  if (!isFinite(energy) || energy >= 0) return { ok: false, reason: "hyperbola", debug };

  const aSemi = -MU_SUN / (2 * energy);
  const h = r * vTan;
  const eSq = 1 + (2 * energy * h * h) / (MU_SUN * MU_SUN);
  if (!isFinite(eSq) || eSq < 0) return { ok: false, reason: "degenerate", debug };
  const e = Math.sqrt(eSq);
  debug.e = e;
  if (!(e >= 0 && e < 1)) return { ok: false, reason: "degenerate", debug };

  const periodSec = 2 * Math.PI * Math.sqrt(Math.pow(aSemi, 3) / MU_SUN);
  const periodDays = periodSec / 86400;
  const rApo = aSemi * (1 + e);
  debug.rApoAU = rApo / AU;

  return {
    ok: true, aSemi, e, h, energy,
    vHelio: Math.sqrt(v2),
    periodDays,
    rPeri: aSemi * (1 - e),
    rApo,
    startAngle: theta,
    debug,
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

// При каком угле старта θ при данном dv1 аппарат попадёт в окно?
// Численный поиск: перебираем θ, считаем промах, берём минимум.
function findBestAngleForDv1(dv1) {
  let best = { angle: 0, miss: Infinity, rApoAU: 0 };
  for (let a = -180; a <= 180; a += 1) {
    const res = orbitalElementsFromDv1(dv1, a);
    if (!res.ok) continue;
    if (res.rApo < R_JUP) continue;
    const tCross = timeToJupiterOrbit(res);
    if (tCross < 0) continue;
    const p = positionAtTime(res, tCross);
    if (!p) continue;
    const jp = jupiterPositionAtTime(tCross);
    const dAng = Math.abs(Math.atan2(Math.sin(p.nu - jp.angle), Math.cos(p.nu - jp.angle)));
    if (dAng < best.miss) best = { angle: a, miss: dAng, rApoAU: res.rApo / AU };
  }
  return best;
}

// Инициализация стартового угла Юпитера так, чтобы при REF_DV1 и REF_ANGLE
// аппарат приходил в окно. Решаем один раз при загрузке.
function initJupiterStartAngle() {
  const res = orbitalElementsFromDv1(REF_DV1, REF_ANGLE);
  if (!res.ok) { state.jupiterAngle0 = 0; return; }
  const tCross = timeToJupiterOrbit(res);
  if (tCross < 0) { state.jupiterAngle0 = 0; return; }
  const p = positionAtTime(res, tCross);
  if (!p) { state.jupiterAngle0 = 0; return; }

  // Хотим, чтобы в момент tCross угол Юпитера совпал с p.nu.
  // jupiterAngle(t) = jupiterAngle0 + w * t
  // jupiterAngle(tCross) = p.nu  =>  jupiterAngle0 = p.nu - w * tCross
  const w = (2 * Math.PI) / JUPITER_PERIOD_DAYS;
  let a0 = p.nu - w * tCross;
  // Нормируем в (-π, π]
  a0 = ((a0 + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI;
  state.jupiterAngle0 = a0;
}

/* ============================ Канвас/отрисовка ============================ */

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

  drawWindowArc(jp.angle);

  if (state.el) {
    drawTrajectory(state.el);
    const p = positionAtTime(state.el, state.t);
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
  if (!orb) return;
  if (!isFinite(orb.e) || !isFinite(orb.aSemi)) return;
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
  ctx.strokeStyle = "rgba(255,255,255,0.75)";
  ctx.lineWidth = 1.6;
  ctx.stroke();
}

/* ============================ Логика игры ============================ */

function readParams() {
  const dvRaw = el.dv1 ? parseFloat(el.dv1.value) : NaN;
  const angRaw = el.angle ? parseFloat(el.angle.value) : NaN;
  state.dv1 = Number.isFinite(dvRaw) ? dvRaw : REF_DV1;
  state.startAngle = Number.isFinite(angRaw) ? angRaw : REF_ANGLE;
  el.dv1Out.textContent = state.dv1.toFixed(2);
  el.angleOut.textContent = state.startAngle.toFixed(0);
}

// Ожидаемый промах при текущих dv1 и угле — без запуска анимации.
function previewMiss(dv1, angleDeg) {
  const res = orbitalElementsFromDv1(dv1, angleDeg);
  if (!res.ok) return { kind: res.reason, debug: res.debug };
  if (res.rApo < R_JUP) return { kind: "short", rApoAU: res.rApo / AU };
  const tCross = timeToJupiterOrbit(res);
  if (tCross < 0) return { kind: "short", rApoAU: res.rApo / AU };
  const p = positionAtTime(res, tCross);
  if (!p) return { kind: "short", rApoAU: res.rApo / AU };
  const jp = jupiterPositionAtTime(tCross);
  const dAng = Math.atan2(Math.sin(p.nu - jp.angle), Math.cos(p.nu - jp.angle));
  return {
    kind: "ok",
    rApoAU: res.rApo / AU,
    tCross,
    missRad: Math.abs(dAng),
    hit: Math.abs(dAng) <= HIT_WINDOW_RAD,
    vHelio: res.vHelio,
  };
}

function updateHints() {
  const p = previewMiss(state.dv1, state.startAngle);
  el.dv1Hint.classList.remove("ok", "bad");
  el.angleHint.classList.remove("ok", "bad");

  if (p.kind === "hyperbola") {
    el.dv1Hint.classList.add("bad");
    el.dv1Hint.textContent =
      `Гипербола: скорость ${(p.debug.vHelio || 0).toFixed(1)} км/с ≥ ` +
      `скорости убегания от Солнца (~42.1 км/с). Уменьшите Δv₁ или угол.`;
    el.angleHint.textContent = "—";
    return;
  }
  if (p.kind === "escape") {
    el.dv1Hint.classList.add("bad");
    el.dv1Hint.textContent = "Импульс слишком мал: не покидаем сферу Земли (нужно ≥ ~3.2 км/с).";
    el.angleHint.textContent = "—";
    return;
  }
  if (p.kind === "short") {
    el.dv1Hint.classList.add("bad");
    el.dv1Hint.textContent =
      `Апогей ${p.rApoAU.toFixed(2)} а.е. — до Юпитера (5.20 а.е.) не долетает. Увеличьте Δv₁.`;
    el.angleHint.textContent = "Угол на форму орбиты почти не влияет — сначала увеличьте Δv₁.";
    return;
  }
  // ok
  el.dv1Hint.classList.add(p.hit ? "ok" : "bad");
  el.dv1Hint.textContent =
    `Апогей ${p.rApoAU.toFixed(2)} а.е., перелёт ~${Math.round(p.tCross)} сут, ` +
    `скорость ${p.vHelio.toFixed(1)} км/с.`;

  el.angleHint.classList.add(p.hit ? "ok" : "bad");
  const missDeg = (p.missRad * 180 / Math.PI).toFixed(1);
  if (p.hit) {
    el.angleHint.textContent = `Попадание: промах ${missDeg}° при окне ±10°.`;
  } else {
    el.angleHint.textContent =
      `Промах ${missDeg}° (окно ±10°). Попробуйте другой угол или нажмите «Подсказка».`;
  }
}

function setTelemetryIdle() {
  el.tOut.textContent = "0";
  el.vOut.textContent = "—";
  el.dvOut.textContent = parseFloat(el.dv1.value).toFixed(2);
  el.angOut.textContent = "0";
  el.dOut.textContent = "—";
  el.statusOut.textContent = "Ожидание запуска";
}

function showBad(title, text) {
  el.result.classList.remove("hidden");
  el.result.classList.remove("ok");
  el.result.classList.add("bad");
  el.resultTitle.textContent = title;
  el.resultText.textContent = text;
}

function describeFailure(res) {
  const d = res.debug || {};
  const num = (x, p = 2) => (Number.isFinite(x) ? x.toFixed(p) : "—");
  if (res.reason === "escape") {
    return {
      title: "Старт невозможен: слишком мал импульс",
      text: `Импульса Δv₁ = ${num(d.dv, 2)} км/с недостаточно, чтобы покинуть сферу Земли (нужно ≥ ~3.2 км/с). Увеличьте Δv₁.`,
    };
  }
  if (res.reason === "hyperbola") {
    return {
      title: "Старт невозможен: вы улетаете из Солнечной системы",
      text: `При Δv₁ = ${num(d.dv, 2)} км/с гелиоцентрическая скорость ${num(d.vHelio, 1)} км/с ≥ скорости убегания от Солнца (~42.1 км/с). Уменьшите Δv₁ к 6.2–6.7.`,
    };
  }
  return {
    title: "Старт невозможен: вырожденная орбита",
    text: "Параметры дают эксцентриситет ≥ 1. Поставьте Δv₁ ≈ 6.55 км/с и угол 0°.",
  };
}

function launch() {
  readParams();
  updateHints();

  cancelAnimationFrame(state.rafId);
  state.result = null;
  state.finished = false;
  state.t = 0;
  state.angleAdjust = 0;

  const res = orbitalElementsFromDv1(state.dv1, state.startAngle + state.angleAdjust);
  if (!res.ok) {
    state.el = null;
    state.running = false;
    el.statusOut.textContent = "Старт невозможен";
    const desc = describeFailure(res);
    showBad(desc.title, desc.text);
    draw();
    return;
  }

  state.el = res;
  state.running = true;
  el.result.classList.add("hidden");
  el.statusOut.textContent = "Полёт";
  el.vOut.textContent = res.vHelio.toFixed(1);
  el.angOut.textContent = (state.startAngle + state.angleAdjust).toFixed(0);
  el.dOut.textContent = "—";

  state.lastFrame = performance.now();
  state.rafId = requestAnimationFrame(loop);
}

function loop(now) {
  if (!state.running) return;
  const dtReal = Math.min((now - state.lastFrame) / 1000, 0.1);
  state.lastFrame = now;
  state.t += dtReal * DAYS_PER_SECOND;

  if (!state.finished && state.el) {
    if (state.el.rApo < R_JUP) {
      if (state.t >= state.el.periodDays / 2) finishMission(state.t, "short");
    } else {
      const tCross = timeToJupiterOrbit(state.el);
      if (tCross >= 0 && state.t >= tCross) finishMission(tCross, "cross");
    }
  }

  if (state.el) {
    const p = positionAtTime(state.el, state.t);
    if (p) {
      el.tOut.textContent = Math.floor(state.t).toString();
      el.vOut.textContent = p.v.toFixed(1);
      const jp = jupiterPositionAtTime(state.t);
      const d = Math.hypot(p.x - jp.x, p.y - jp.y) / 1e6;
      el.dOut.textContent = d.toFixed(1);
    }
    el.dvOut.textContent = state.dv1.toFixed(2);
    el.angOut.textContent = (state.startAngle + state.angleAdjust).toFixed(0);
  }

  draw();
  state.rafId = requestAnimationFrame(loop);
}

function finishMission(tCross, kind) {
  state.finished = true;
  state.running = false;
  cancelAnimationFrame(state.rafId);

  const orb = state.el;
  let success = false;
  let missRad = Infinity;
  let missKm = 0;

  if (kind === "cross" && orb) {
    const p = positionAtTime(orb, tCross);
    const jp = jupiterPositionAtTime(tCross);
    if (p) {
      const dAng = Math.atan2(Math.sin(p.nu - jp.angle), Math.cos(p.nu - jp.angle));
      missRad = Math.abs(dAng);
      missKm = R_JUP * missRad;
      success = missRad <= HIT_WINDOW_RAD;
    }
  } else if (kind === "short" && orb) {
    missKm = (R_JUP - orb.rApo) / 1e3;
  }

  state.result = { success, missRad, missKm };
  el.statusOut.textContent = success ? "Успех" : "Неудача";
  el.result.classList.remove("hidden");
  el.result.classList.toggle("ok", success);
  el.result.classList.toggle("bad", !success);

  if (success) {
    el.resultTitle.textContent = "Успех: аппарат в окне у Юпитера";
    el.resultText.textContent =
      `Перелёт: ${Math.floor(tCross)} сут. ` +
      `Промах: ${(missRad * 180 / Math.PI).toFixed(1)}° ` +
      `(${Math.round(missKm).toLocaleString("ru-RU")} км). ` +
      `ΔV: ${state.dv1.toFixed(2)} км/с. Следующие этапы — в разработке.`;
  } else if (kind === "short") {
    el.resultTitle.textContent = "Неудача: не долетели до Юпитера";
    el.resultText.textContent =
      `Апогей: ${(orb.rApo / AU).toFixed(2)} а.е. (нужно ≥ 5.20). Увеличьте Δv₁. ` +
      `ΔV: ${state.dv1.toFixed(2)} км/с.`;
  } else {
    el.resultTitle.textContent = "Неудача: промах мимо окна Юпитера";
    el.resultText.textContent =
      `Перелёт: ${Math.floor(tCross)} сут. ` +
      `Промах: ${(missRad * 180 / Math.PI).toFixed(1)}° ` +
      `(${Math.round(missKm).toLocaleString("ru-RU")} км; окно ±10° / ` +
      `${Math.round(HIT_WINDOW_KM).toLocaleString("ru-RU")} км). ` +
      `Нажмите «Подсказка: подобрать угол» или крутите угол стрелками ← →.`;
  }

  draw();
}

function reset() {
  cancelAnimationFrame(state.rafId);
  state.running = false;
  state.finished = false;
  state.t = 0;
  state.el = null;
  state.result = null;
  state.angleAdjust = 0;

  el.result.classList.add("hidden");
  setTelemetryIdle();
  updateHints();
  draw();
}

/* ============================ Управление ============================ */

function updateOutputs() {
  readParams();
  updateHints();
  if (!state.running && !state.finished) {
    el.dvOut.textContent = state.dv1.toFixed(2);
  }
}

// Коррекция угла после запуска: шаг 1°, диапазон ±180°.
function applyAngleCorrection(deltaDeg) {
  state.angleAdjust += deltaDeg;
  // Не выходим за пределы, чтобы не улететь в гиперболу
  state.angleAdjust = Math.max(-180, Math.min(180, state.angleAdjust));
  const res = orbitalElementsFromDv1(state.dv1, state.startAngle + state.angleAdjust);
  if (res.ok) state.el = res;
  if (state.running) {
    el.statusOut.textContent = `Полёт (угол ${state.angleAdjust >= 0 ? "+" : ""}${state.angleAdjust}°)`;
  }
  el.angOut.textContent = (state.startAngle + state.angleAdjust).toFixed(0);
  draw();
}

document.addEventListener("keydown", (e) => {
  if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
  const delta = e.key === "ArrowLeft" ? -1 : 1;
  if (state.running || state.finished) {
    applyAngleCorrection(delta);
    e.preventDefault();
  } else {
    const a = parseFloat(el.angle.value) + delta;
    el.angle.value = String(Math.max(-180, Math.min(180, a)));
    updateOutputs();
    e.preventDefault();
  }
});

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
    if (state.running || state.finished) {
      const res = orbitalElementsFromDv1(state.dv1, state.startAngle + state.angleAdjust);
      if (res.ok) state.el = res;
    }
    draw();
  });
});

el.dv1.addEventListener("input", updateOutputs);
el.angle.addEventListener("input", updateOutputs);
el.launchBtn.addEventListener("click", launch);
el.resetBtn.addEventListener("click", reset);

// Кнопка «Подсказка»: подобрать угол при текущем Δv₁
el.hintBtn.addEventListener("click", () => {
  readParams();
  const best = findBestAngleForDv1(state.dv1);
  if (!isFinite(best.miss)) {
    // Не удалось найти: скорее всего, апогей < R_JUP — подскажем по Δv₁
    el.angleHint.classList.remove("ok");
    el.angleHint.classList.add("bad");
    el.angleHint.textContent =
      `При Δv₁ = ${state.dv1.toFixed(2)} км/с попасть нельзя — апогей меньше орбиты Юпитера. ` +
      `Увеличьте Δv₁ до ~6.45–6.75.`;
    return;
  }
  // Подставляем найденный угол
  el.angle.value = String(Math.round(best.angle));
  updateOutputs();
  // Если летим — применяем как коррекцию
  if (state.running || state.finished) {
    state.angleAdjust = Math.round(best.angle) - state.startAngle;
    const res = orbitalElementsFromDv1(state.dv1, state.startAngle + state.angleAdjust);
    if (res.ok) state.el = res;
  }
  draw();
});

let touchStartX = null;
el.canvas.addEventListener("touchstart", (e) => {
  if (!state.running && !state.finished) return;
  touchStartX = e.touches[0].clientX;
}, { passive: true });
el.canvas.addEventListener("touchmove", (e) => {
  if (touchStartX == null) return;
  const dx = e.touches[0].clientX - touchStartX;
  if (Math.abs(dx) < 10) return;
  const delta = dx > 0 ? 1 : -1;
  applyAngleCorrection(delta);
  touchStartX = e.touches[0].clientX;
  e.preventDefault();
}, { passive: false });
el.canvas.addEventListener("touchend", () => { touchStartX = null; });

/* ============================ Ресайз канваса ============================ */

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
