"use strict";

/* =====================================================================
   Миссия Каллисто — v3.0.

   Сцены:
     scene = "interplanetary"  → Солнце, Земля, Юпитер, эллипс.
     scene = "jupiter-system"  → Юпитер крупно, Каллисто, аппарат.

   Очки и эффекты:
     - score копится по ходу игры.
     - popup-частицы при начислении.
     - звуки через WebAudio (без файлов).
     - вспышка при смене сцены и попадании в окно.

   Этапы и начисление:
     - Попадание в окно у Юпитера: +100 (иначе −50, но миссия идёт).
     - Успешный гравманёвр: +50.
     - Торможение у Каллисто: +150 (|diff| < 0.05), +75 (< 0.15), 0 иначе.
     - Финальная коррекция в допуске: +100.
     - Бонус за остаток топлива: +1% остатка.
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

const M0 = 6000;
const M_DRY = 1500;
const ISP = 900;
const G0 = 9.80665e-3;
const VE = ISP * G0;
const DV_MAX = VE * Math.log(M0 / M_DRY);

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
  brake: 1.80,
  finalCorr: 80,
  elHelio: null,
  jupiterAngle0: 0,
  phase: "idle",
  phaseStartReal: 0,
  phaseDurationReal: 0,
  scene: "interplanetary",
  sceneTransition: 0, // счётчик для анимации смены сцены
  fuel: M0,
  dvSpent: 0,
  result: null,
  lastFrame: 0,
  rafId: 0,
  _plan: null,
  // Очки и эффекты
  score: 0,
  scoreBreakdown: {},
  scorePopups: [], // {x, y, text, life, color}
  flashes: [],     // {x, y, r, life, color}
  soundOn: true,
};

/* -------- DOM -------- */
const el = {
  viewPanel: document.getElementById("viewPanel"),
  canvas: document.getElementById("sky"),
  ctx: document.getElementById("sky") ? document.getElementById("sky").getContext("2d") : null,
  sceneLabel: document.getElementById("sceneLabel"),
  legend: document.getElementById("legend"),
  dv1: document.getElementById("dv1"),
  dv1Out: document.getElementById("dv1Out"),
  dv1Hint: document.getElementById("dv1Hint"),
  angle: document.getElementById("angle"),
  angleOut: document.getElementById("angleOut"),
  angleHint: document.getElementById("angleHint"),
  perijove: document.getElementById("perijove"),
  perijoveOut: document.getElementById("perijoveOut"),
  perijoveHint: document.getElementById("perijoveHint"),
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
  timeline: document.getElementById("timeline"),
  tOut: document.getElementById("tOut"),
  vOut: document.getElementById("vOut"),
  dvOut: document.getElementById("dvOut"),
  dvBudgetOut: document.getElementById("dvBudgetOut"),
  fuelOut: document.getElementById("fuelOut"),
  statusOut: document.getElementById("statusOut"),
  result: document.getElementById("result"),
  resultTitle: document.getElementById("resultTitle"),
  resultText: document.getElementById("resultText"),
  scoreBadge: document.getElementById("scoreBadge"),
  soundBtn: document.getElementById("soundBtn"),
};

(function checkDom() {
  const missing = [];
  for (const k of Object.keys(el)) {
    if (el[k] == null) missing.push(k);
  }
  if (missing.length) console.warn("[init] отсутствуют в DOM:", missing);
  else console.log("[init] все DOM-элементы на месте, версия v3.0");
})();

/* ============================ Звук (WebAudio) ============================ */

let audioCtx = null;
function ensureAudio() {
  if (!state.soundOn) return null;
  if (!audioCtx) {
    try {
      audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    } catch (e) {
      console.warn("AudioContext не создан:", e);
      state.soundOn = false;
      return null;
    }
  }
  if (audioCtx.state === "suspended") audioCtx.resume();
  return audioCtx;
}

function playTone(freq, duration, type, volume) {
  const ctx = ensureAudio();
  if (!ctx) return;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type || "sine";
  osc.frequency.value = freq;
  gain.gain.value = volume || 0.15;
  gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + duration);
  osc.connect(gain).connect(ctx.destination);
  osc.start();
  osc.stop(ctx.currentTime + duration);
}

function sfxScore() {
  // короткий восходящий «дзынь»
  playTone(880, 0.12, "triangle", 0.12);
  setTimeout(() => playTone(1320, 0.15, "triangle", 0.10), 80);
}

function sfxWhoosh() {
  // смена сцены
  playTone(220, 0.25, "sawtooth", 0.06);
  setTimeout(() => playTone(440, 0.15, "sine", 0.08), 120);
}

function sfxSuccess() {
  // финальный аккорд
  playTone(523, 0.3, "triangle", 0.12);
  setTimeout(() => playTone(659, 0.3, "triangle", 0.12), 120);
  setTimeout(() => playTone(784, 0.5, "triangle", 0.14), 240);
}

function sfxFail() {
  playTone(220, 0.4, "sawtooth", 0.10);
}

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

/* ---------- Очки ---------- */

function addScore(points, label, worldX, worldY) {
  if (points === 0) return;
  state.score += points;
  if (!state.scoreBreakdown[label]) state.scoreBreakdown[label] = 0;
  state.scoreBreakdown[label] += points;
  updateScoreBadge();

  // Эффект: всплывающий текст в точке
  if (worldX != null && worldY != null) {
    const screen = worldToScreen(worldX, worldY);
    state.scorePopups.push({
      x: screen.sx, y: screen.sy,
      text: (points > 0 ? "+" : "") + points,
      life: 1.2,
      maxLife: 1.2,
      color: points > 0 ? "#4ade80" : "#ff6b6b",
    });
  }
  if (points > 0) sfxScore(); else sfxFail();
  console.log("[score]", (points > 0 ? "+" : "") + points, label, "total:", state.score);
}

function updateScoreBadge() {
  if (el.scoreBadge) el.scoreBadge.textContent = "Очки: " + state.score;
}

function bumpScoreBadge() {
  if (!el.scoreBadge) return;
  el.scoreBadge.classList.remove("bump");
  void el.scoreBadge.offsetWidth;
  el.scoreBadge.classList.add("bump");
  setTimeout(() => el.scoreBadge.classList.remove("bump"), 250);
}

/* ---------- Вспышки ---------- */

function addFlash(worldX, worldY, color) {
  const screen = worldToScreen(worldX, worldY);
  state.flashes.push({
    x: screen.sx, y: screen.sy,
    r: 5, maxR: 60, life: 0.8, maxLife: 0.8,
    color: color || "#4ade80",
  });
}

/* ---------- Сцены ---------- */

function setScene(scene) {
  if (state.scene === scene) return;
  state.scene = scene;
  state.sceneTransition = 0; // начнём с вспышки
  if (el.sceneLabel) {
    el.sceneLabel.textContent = scene === "interplanetary"
      ? "Сцена 1: Межпланетный перелёт"
      : "Сцена 2: Система Юпитера";
  }
  if (el.legend) {
    el.legend.innerHTML = scene === "interplanetary"
      ? '<span class="dot sun"></span> Солнце ' +
        '<span class="dot earth"></span> Земля ' +
        '<span class="dot jupiter"></span> Юпитер ' +
        '<span class="dot ship"></span> Аппарат'
      : '<span class="dot jupiter"></span> Юпитер ' +
        '<span class="dot callisto"></span> Каллисто ' +
        '<span class="dot ship"></span> Аппарат';
  }
  sfxWhoosh();
  console.log("[scene]", scene);
}

/* ---------- Таймлайн ---------- */

function setTimelineActive(phase) {
  if (!el.timeline) return;
  const order = ["start", "to-jupiter", "flyby", "callisto-approach", "orbit"];
  const idx = order.indexOf(phase);
  el.timeline.querySelectorAll(".tl-seg").forEach((seg) => {
    const p = seg.dataset.phase;
    const pi = order.indexOf(p);
    seg.classList.remove("active", "done");
    if (pi === idx) seg.classList.add("active");
    else if (pi < idx) seg.classList.add("done");
  });
}

/* ---------- Фазы ---------- */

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

  const tlPhase = name === "idle" ? null
    : name === "to-jupiter" ? "to-jupiter"
    : name === "flyby" ? "flyby"
    : name === "callisto-approach" ? "callisto-approach"
    : name === "orbit" ? "orbit"
    : "start";
  if (tlPhase) setTimelineActive(tlPhase);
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

const view = {
  cx: 0, cy: 0, scale: 1, w: 0, h: 0,
  // Для сцены 2 (система Юпитера) — свой масштаб
  jupScale: 1,
};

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
  // Сцена 1: вписываем орбиту Юпитера.
  view.scale = (size / 2 - pad) / R_JUP;
  // Сцена 2: вписываем орбиту Каллисто (1.88 млн км) — она больше радиуса
  // Юпитера в 27 раз. Но Юпитер тоже надо видеть. Компромисс: вписываем
  // орбиту Каллисто, а Юпитер рисуем крупным кружком в центре.
  view.jupScale = (size / 2 - pad) / R_CALLISTO_ORBIT;
}

function worldToScreen(x, y) {
  return { sx: view.cx + x * view.scale, sy: view.cy - y * view.scale };
}

// Сцена 2: координаты в системе «Юпитер в центре, орбита Каллисто вокруг»
function jupSystemToScreen(dx, dy) {
  return { sx: view.cx + dx * view.jupScale, sy: view.cy - dy * view.jupScale };
}

function draw() {
  const ctx = el.ctx;
  const { w, h } = view;
  if (!ctx || !w || !h) return;
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = "#070b16";
  ctx.fillRect(0, 0, w, h);

  if (state.scene === "interplanetary") drawInterplanetaryScene(ctx);
  else drawJupiterSystemScene(ctx);

  drawEffects(ctx);
}

function drawInterplanetaryScene(ctx) {
  const { w } = view;
  drawCircleOrbit(R_EARTH, "rgba(90,209,255,0.35)");
  drawCircleOrbit(R_JUP, "rgba(255,159,67,0.35)");

  // Солнце
  const s = worldToScreen(0, 0);
  ctx.beginPath();
  ctx.arc(s.sx, s.sy, Math.max(5, w * 0.01), 0, Math.PI * 2);
  ctx.fillStyle = "#ffd166";
  ctx.fill();

  // Земля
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

  // Траектория
  if (state.elHelio) drawTrajectory(state.elHelio);

  // Аппарат на траектории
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
  }
}

function drawJupiterSystemScene(ctx) {
  const { w } = view;

  // Звёзды на фоне (статичные, детерминированные)
  drawStars(ctx);

  // Орбита Каллисто (круг вокруг центра)
  ctx.beginPath();
  ctx.arc(view.cx, view.cy, R_CALLISTO_ORBIT * view.jupScale, 0, Math.PI * 2);
  ctx.strokeStyle = "rgba(165,139,255,0.35)";
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // Юпитер в центре (крупный)
  const jupRadiusPx = Math.max(20, w * 0.06);
  const grad = ctx.createRadialGradient(view.cx - jupRadiusPx * 0.3, view.cy - jupRadiusPx * 0.3,
    jupRadiusPx * 0.2, view.cx, view.cy, jupRadiusPx);
  grad.addColorStop(0, "#ffd0a0");
  grad.addColorStop(0.6, "#ff9f43");
  grad.addColorStop(1, "#a05a20");
  ctx.beginPath();
  ctx.arc(view.cx, view.cy, jupRadiusPx, 0, Math.PI * 2);
  ctx.fillStyle = grad;
  ctx.fill();
  // Полоски Юпитера
  ctx.strokeStyle = "rgba(160,90,32,0.45)";
  ctx.lineWidth = 1.5;
  for (let i = -2; i <= 2; i++) {
    const y = view.cy + i * jupRadiusPx * 0.35;
    if (Math.abs(y - view.cy) < jupRadiusPx - 2) {
      const halfW = Math.sqrt(Math.max(0, jupRadiusPx * jupRadiusPx - (y - view.cy) ** 2));
      ctx.beginPath();
      ctx.moveTo(view.cx - halfW, y);
      ctx.lineTo(view.cx + halfW, y);
      ctx.stroke();
    }
  }

  // Каллисто на орбите
  const calAng = (2 * Math.PI / CALLISTO_PERIOD_DAYS) * state.t + Math.PI * 0.3;
  const calPos = jupSystemToScreen(
    R_CALLISTO_ORBIT * Math.cos(calAng),
    R_CALLISTO_ORBIT * Math.sin(calAng)
  );
  ctx.beginPath();
  ctx.arc(calPos.sx, calPos.sy, Math.max(6, w * 0.015), 0, Math.PI * 2);
  ctx.fillStyle = "#a58bff";
  ctx.fill();
  ctx.font = "11px system-ui";
  ctx.fillStyle = "#a58bff";
  ctx.textAlign = "center";
  ctx.fillText("Каллисто", calPos.sx, calPos.sy - 12);

  // Аппарат: после прибытия к Юпитеру — на орбите перехода к Каллисто
  if (state.phase === "callisto-approach" || state.phase === "orbit") {
    // Аппарат на эллипсе перехода: перицентр у Юпитера, апоцентр у Каллисто.
    // Упрощённая анимация: 0..1 от Юпитера до Каллисто.
    const progress = Math.min(1, Math.max(0, phaseProgress()));
    const r = R_CALLISTO_ORBIT * (0.15 + 0.85 * progress);
    const ang = calAng; // летит к той же точке, где Каллисто
    const shipPos = jupSystemToScreen(r * Math.cos(ang), r * Math.sin(ang));
    ctx.beginPath();
    ctx.arc(shipPos.sx, shipPos.sy, Math.max(5, w * 0.01), 0, Math.PI * 2);
    ctx.fillStyle = "#ffffff";
    ctx.shadowBlur = 12;
    ctx.shadowColor = "#ffffff";
    ctx.fill();
    ctx.shadowBlur = 0;
  } else if (state.phase === "flyby") {
    // Аппарат проходит у Юпитера: показываем его на орбите близко к планете
    const progress = Math.min(1, Math.max(0, phaseProgress()));
    const r = 1.4 + 0.4 * progress; // в «радиусах Юпитера»
    const ang = (1 - progress) * Math.PI * 0.6;
    const shipPos = jupSystemToScreen(
      r * R_JUPITER * 1.2 * Math.cos(ang),
      r * R_JUPITER * 1.2 * Math.sin(ang)
    );
    ctx.beginPath();
    ctx.arc(shipPos.sx, shipPos.sy, Math.max(5, w * 0.01), 0, Math.PI * 2);
    ctx.fillStyle = "#ffffff";
    ctx.shadowBlur = 12;
    ctx.shadowColor = "#ffffff";
    ctx.fill();
    ctx.shadowBlur = 0;
  }

  // Вспышка-кольцо при смене сцены
  if (state.sceneTransition < 1.0) {
    const r = state.sceneTransition * w * 0.6;
    const alpha = 1 - state.sceneTransition;
    ctx.beginPath();
    ctx.arc(view.cx, view.cy, r, 0, Math.PI * 2);
    ctx.strokeStyle = `rgba(90,209,255,${alpha})`;
    ctx.lineWidth = 3;
    ctx.stroke();
  }
}

function drawStars(ctx) {
  const { w, h } = view;
  // Детерминированный «звёздный» шум — псевдослучайность
  let seed = 12345;
  const rnd = () => {
    seed = (seed * 9301 + 49297) % 233280;
    return seed / 233280;
  };
  for (let i = 0; i < 40; i++) {
    const x = rnd() * w;
    const y = rnd() * h;
    const r = 0.5 + rnd() * 1.2;
    const a = 0.2 + rnd() * 0.5;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(255,255,255,${a})`;
    ctx.fill();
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

/* ---------- Эффекты ---------- */

function drawEffects(ctx) {
  // Вспышки
  for (const f of state.flashes) {
    const t = f.life / f.maxLife;
    const r = f.r + (f.maxR - f.r) * (1 - t);
    const alpha = t;
    ctx.beginPath();
    ctx.arc(f.x, f.y, r, 0, Math.PI * 2);
    ctx.strokeStyle = f.color.replace(")", `,${alpha})`).replace("rgb(", "rgba(");
    if (!f.color.startsWith("rgb")) {
      ctx.strokeStyle = `rgba(74,222,128,${alpha})`;
    }
    ctx.lineWidth = 2;
    ctx.stroke();
  }
  // Popups
  for (const p of state.scorePopups) {
    const t = p.life / p.maxLife;
    const dy = (1 - t) * 30;
    ctx.font = "bold 18px system-ui";
    ctx.fillStyle = p.color;
    ctx.globalAlpha = t;
    ctx.textAlign = "center";
    ctx.fillText(p.text, p.x, p.y - dy);
    ctx.globalAlpha = 1;
  }
}

function updateEffects(dt) {
  // Вспышки
  for (let i = state.flashes.length - 1; i >= 0; i--) {
    state.flashes[i].life -= dt;
    if (state.flashes[i].life <= 0) state.flashes.splice(i, 1);
  }
  // Popups
  for (let i = state.scorePopups.length - 1; i >= 0; i--) {
    state.scorePopups[i].life -= dt;
    if (state.scorePopups[i].life <= 0) state.scorePopups.splice(i, 1);
  }
  // Сцена transition
  if (state.sceneTransition < 1.0) {
    state.sceneTransition = Math.min(1, state.sceneTransition + dt * 2.5);
  }
}

/* ============================ Параметры ============================ */

function readParams() {
  state.dv1 = el.dv1 ? (parseFloat(el.dv1.value) || REF_DV1) : REF_DV1;
  state.startAngle = el.angle ? (parseFloat(el.angle.value) || 0) : 0;
  state.perijove = el.perijove ? (parseFloat(el.perijove.value) || 50000) : 50000;
  state.brake = el.brake ? (parseFloat(el.brake.value) || 0) : 0;
  state.finalCorr = el.final ? (parseFloat(el.final.value) || 0) : 0;

  if (el.dv1Out) el.dv1Out.textContent = state.dv1.toFixed(2);
  if (el.angleOut) el.angleOut.textContent = state.startAngle.toFixed(0);
  if (el.perijoveOut) el.perijoveOut.textContent = Math.round(state.perijove).toLocaleString("ru-RU");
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
  if (el.brakeHint) {
    const plan = planMission();
    if (plan.ok) {
      const req = plan.brakeInfo.required;
      const needTotal = state.dv1 + state.brake + (state.finalCorr / 1000);
      el.brakeHint.classList.remove("ok", "bad");
      if (needTotal <= DV_MAX) {
        el.brakeHint.classList.add("ok");
        el.brakeHint.textContent = `Требуется ~${req.toFixed(2)}. Хватает (нужно ${needTotal.toFixed(2)} из ${DV_MAX.toFixed(2)}).`;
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
    state.score = 0;
    state.scoreBreakdown = {};
    state.scorePopups = [];
    state.flashes = [];
    state.scene = "interplanetary";
    state.sceneTransition = 1.0;
    updateScoreBadge();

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

    if (state.dv1 > DV_MAX + 1e-6) {
      state.running = false;
      if (el.statusOut) el.statusOut.textContent = "Старт невозможен";
      setPhase("idle", 0);
      showBad("Не хватает топлива",
        `Стартовый импульс ${state.dv1.toFixed(2)} км/с больше бюджета ${DV_MAX.toFixed(2)} км/с. Уменьшите Δv₁.`);
      draw();
      return;
    }
    if (!spendDv(state.dv1)) {
      state.running = false;
      if (el.statusOut) el.statusOut.textContent = "Старт невозможен";
      setPhase("idle", 0);
      showBad("Не хватает топлива",
        `Стартовый импульс израсходовал бы весь запас. Доступно ${DV_MAX.toFixed(2)} км/с.`);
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

  updateEffects(dtReal);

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
          addScore(-50, "промах у Юпитера", p.x, p.y);
          addFlash(p.x, p.y, "#ff6b6b");
          finishMission("miss-jupiter");
          return;
        }
        // Попадание в окно!
        addScore(100, "попадание в окно у Юпитера", p.x, p.y);
        addFlash(p.x, p.y, "#4ade80");
        bumpScoreBadge();
      }
      // Смена сцены!
      setScene("jupiter-system");
      setPhase("flyby", MIN_PHASE_SEC);
    }
  } else if (state.phase === "flyby") {
    if (elapsedPhase >= state.phaseDurationReal) {
      console.log("[phase] flyby done, delta =", plan.flyby.deltaDeg.toFixed(1) + "°");
      // Гравманёвр — очки
      addScore(50, "гравманёвр у Юпитера", null, null);
      bumpScoreBadge();
      setPhase("callisto-approach", Math.max(MIN_PHASE_SEC, plan.j2c.tTransferDays / 5));
    }
  } else if (state.phase === "callisto-approach") {
    if (elapsedPhase >= state.phaseDurationReal) {
      const diff = state.brake - plan.brakeInfo.required;
      console.log("[phase] at Callisto, brake =", state.brake.toFixed(2),
        "required =", plan.brakeInfo.required.toFixed(2), "diff =", diff.toFixed(3));

      if (!spendDv(state.brake)) {
        finishMission("no-fuel-brake");
        return;
      }
      state._callDiff = diff;
      const finalDv = (state.finalCorr / 1000) * FINAL_EFF;
      spendDv(finalDv);
      const effective = Math.abs(Math.abs(diff) - finalDv);
      state._effective = effective;

      // Очки за точность торможения
      const ad = Math.abs(diff);
      if (ad < 0.05) addScore(150, "точное торможение", null, null);
      else if (ad < 0.15) addScore(75, "приемлемое торможение", null, null);
      else addScore(0, "торможение вне допуска", null, null);

      state._success = effective < 0.15 && Math.abs(diff) < 1.0;
      setPhase("orbit", MIN_PHASE_SEC);
    }
  } else if (state.phase === "orbit") {
    if (elapsedPhase >= state.phaseDurationReal) {
      if (state._success) {
        // Бонусы
        addScore(100, "финальная коррекция", null, null);
        const fuelBonus = Math.round(fuelPct());
        addScore(fuelBonus, "экономия топлива", null, null);
        bumpScoreBadge();
        finishMission("success");
      } else {
        finishMission("orbit-miss");
      }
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
    }
  } else if (state._plan) {
    if (el.vOut) el.vOut.textContent = state._plan.flyby.vHelioOut.toFixed(1);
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
    sfxSuccess();
    let breakdown = "";
    for (const [k, v] of Object.entries(state.scoreBreakdown)) {
      if (v !== 0) breakdown += `${k}: ${v > 0 ? "+" : ""}${v}\n`;
    }
    showOk(`Успех! Очки: ${state.score}`,
      `Время: ${Math.floor(state.t)} сут. ΔV: ${state.dvSpent.toFixed(2)} км/с. ` +
      `Топливо: ${Math.round(fuelPct())}%. Орбита: ${CALL_ORBIT_TARGET} ± ${CALL_ORBIT_TOL} км.\n` +
      `Очки: ${state.score}\n${breakdown}`);
  } else if (kind === "miss-jupiter") {
    if (el.statusOut) el.statusOut.textContent = "Неудача";
    sfxFail();
    showBad("Неудача: промах у Юпитера",
      `Аппарат прошёл мимо Юпитера. Очки: ${state.score}. ΔV: ${state.dvSpent.toFixed(2)} км/с.`);
  } else if (kind === "no-fuel-brake") {
    if (el.statusOut) el.statusOut.textContent = "Неудача";
    sfxFail();
    showBad("Неудача: нет топлива на торможение",
      `На торможение ${state.brake.toFixed(2)} км/с не хватает топлива. Очки: ${state.score}.`);
  } else if (kind === "orbit-miss") {
    if (el.statusOut) el.statusOut.textContent = "Неудача";
    sfxFail();
    const req = plan.brakeInfo ? plan.brakeInfo.required.toFixed(2) : "?";
    showBad("Неудача: орбита вне допуска",
      `Торможение ${state.brake.toFixed(2)} км/с, требуется ${req}. ` +
      `Остаточная ошибка ${(state._effective || 0).toFixed(2)} км/с (допуск 0.15). ` +
      `Очки: ${state.score}.`);
  } else {
    if (el.statusOut) el.statusOut.textContent = "Неудача";
    sfxFail();
    showBad("Неудача", `Нажмите «Заново». Очки: ${state.score}.`);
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
  state.score = 0;
  state.scoreBreakdown = {};
  state.scorePopups = [];
  state.flashes = [];
  state.scene = "interplanetary";
  state.sceneTransition = 1.0;

  if (el.result) el.result.classList.add("hidden");
  if (el.statusOut) el.statusOut.textContent = "Ожидание запуска";
  if (el.tOut) el.tOut.textContent = "0";
  if (el.vOut) el.vOut.textContent = "—";
  if (el.dvOut) el.dvOut.textContent = "0.00";
  if (el.fuelOut) el.fuelOut.textContent = "100";
  setPhase("idle", 0);
  if (el.progressBar) el.progressBar.style.width = "0%";
  setTimelineActive(null);
  if (el.timeline) {
    el.timeline.querySelectorAll(".tl-seg").forEach(seg => seg.classList.remove("active", "done"));
  }
  updateScoreBadge();
  updateHints();
  updateBudgetDisplay();
  // Установим стартовую сцену и лейбл
  state.scene = "interplanetary";
  if (el.sceneLabel) el.sceneLabel.textContent = "Сцена 1: Межпланетный перелёт";
  if (el.legend) {
    el.legend.innerHTML =
      '<span class="dot sun"></span> Солнце ' +
      '<span class="dot earth"></span> Земля ' +
      '<span class="dot jupiter"></span> Юпитер ' +
      '<span class="dot ship"></span> Аппарат';
  }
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
if (el.brake) el.brake.addEventListener("input", updateOutputs);
if (el.final) el.final.addEventListener("input", updateOutputs);
if (el.launchBtn) el.launchBtn.addEventListener("click", launch);
if (el.resetBtn) el.resetBtn.addEventListener("click", reset);

// Кнопка звука
if (el.soundBtn) {
  el.soundBtn.addEventListener("click", () => {
    state.soundOn = !state.soundOn;
    el.soundBtn.textContent = state.soundOn ? "🔊" : "🔇";
    if (state.soundOn) ensureAudio();
  });
}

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
updateScoreBadge();
scheduleResize();
