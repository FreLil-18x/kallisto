"use strict";

/* =====================================================================
   Модель (v1): плоская задача двух тел вокруг Солнца.
   - Перигелий эллипса = орбита Земли (1 а.е.).
   - Афелий подбирается из импульса отлёта dv1 (км/с).
   - Юпитер на фиксированном угле; попадание — по углу к Юпитеру
     в момент пересечения орбиты Юпитера.
   Все числа условные, но формула энергии честная:
     v_helio = V_E + sqrt((v_orb + dv1)^2 - v_esc^2)
   ===================================================================== */

// --- Константы (условные, в удобных единицах) ---
const MU_SUN = 1.32712440018e11;    // км^3/с^2
const AU = 149.6e6;                 // км
const R_EARTH = AU;                 // радиус орбиты Земли
const R_JUP = 5.2 * AU;             // радиус орбиты Юпитера
const V_EARTH = Math.sqrt(MU_SUN / R_EARTH); // ~29.8 км/с
const MU_EARTH = 398600.4418;       // км^3/с^2
const R_LEO = 6571;                 // км (низкая орбита Земли)
const V_ORB_EARTH = Math.sqrt(MU_EARTH / R_LEO); // ~7.8 км/с
const V_ESC_EARTH = Math.sqrt(2 * MU_EARTH / R_LEO); // ~11.0 км/с

// Юпитер: позиция в момент старта (для игры фиксируем)
const JUPITER_START_ANGLE = -0.9; // рад, куда поставить Юпитер на старте

// Окно попадания (по углу на орбите Юпитера)
const HIT_WINDOW_RAD = 0.09;      // ±0.09 рад ~ 5 град
const HIT_WINDOW_KM = R_JUP * HIT_WINDOW_RAD; // для текста промаха

// Ускорение времени: 1 секунда реальная = DAYS_PER_SECOND суток модели
const DAYS_PER_SECOND = 20;

// --- Состояние ---
const state = {
  running: false,
  finished: false,
  t: 0,               // сутки модели
  dv1: 8.0,           // км/с
  startAngle: 0,      // град, доп. поворот плоскости перелёта
  angleAdjust: 0,     // град, коррекция после запуска
  el: null,           // элементы орбиты на момент старта
  vHelio: 0,          // км/с на старте
  jupiterAngle0: JUPITER_START_ANGLE,
  result: null,
  lastFrame: 0,
  rafId: 0,
};

// --- DOM ---
const el = {
  canvas: document.getElementById("sky"),
  ctx: document.getElementById("sky").getContext("2d"),
  dv1: document.getElementById("dv1"),
  dv1Out: document.getElementById("dv1Out"),
  angle: document.getElementById("angle"),
  angleOut: document.getElementById("angleOut"),
  launchBtn: document.getElementById("launchBtn"),
  resetBtn: document.getElementById("resetBtn"),
  tOut: document.getElementById("tOut"),
  vOut: document.getElementById("vOut"),
  dvOut: document.getElementById("dvOut"),
  dOut: document.getElementById("dOut"),
  statusOut: document.getElementById("statusOut"),
  result: document.getElementById("result"),
  resultTitle: document.getElementById("resultTitle"),
  resultText: document.getElementById("resultText"),
};

/* ============================ Физика ============================ */

function orbitalElementsFromDv1(dv1, startAngleDeg) {
  // v_orb — скорость на низкой орбите Земли, v_esc — вторая космическая.
  // v_inf = sqrt((v_orb + dv1)^2 - v_esc^2): скорость «на бесконечности»
  // относительно Земли. Только при dv1 >= v_esc - v_orb ~ 3.2 км/с есть смысл.
  const dv = Math.max(dv1, 0);
  const a = V_ORB_EARTH + dv;
  const vInfSq = a * a - V_ESC_EARTH * V_ESC_EARTH;
  const vInf = vInfSq > 0 ? Math.sqrt(vInfSq) : 0;

  // Гелиоцентрическая скорость на выходе из сферы Земли.
  // Угол старта чуть поворачивает вектор выхода — это и есть «угол полёта».
  const theta = (startAngleDeg * Math.PI) / 180;
  // Вектор скорости: вдоль орбиты Земли + небольшой поворот.
  const vx = (V_EARTH + vInf) * Math.cos(theta);
  const vy = (V_EARTH + vInf) * Math.sin(theta);
  const vHelio = Math.hypot(vx, vy);

  // Энергия и момент импульса в гелиоцентрической системе на r=R_EARTH.
  // v_r — радиальная составляющая (у нас её задаёт поворот),
  // v_t — тангенциальная.
  // r-вектор направлен вдоль оси X (перигелий на +X).
  const r = R_EARTH;
  // Проекция скорости на радиальное и трансверсальное направления:
  const vRad = vx;                       // вдоль радиус-вектора
  const vTan = vy;                       // перпендикулярно (по орбите)
  // Удельная энергия:
  const energy = (vRad * vRad + vTan * vTan) / 2 - MU_SUN / r;
  // Большая полуось:
  const aSemi = -MU_SUN / (2 * energy);
  // Момент импульса (скаляр, 2D):
  const h = r * vTan;
  // Эксцентриситет:
  const e = Math.sqrt(Math.max(0, 1 + (2 * energy * h * h) / (MU_SUN * MU_SUN)));

  // Период по третьему закону Кеплера, в секундах → в сутках
  const periodSec = 2 * Math.PI * Math.sqrt(Math.pow(aSemi, 3) / MU_SUN);
  const periodDays = periodSec / 86400;

  return {
    aSemi, e, h, energy, vHelio,
    periodDays,
    // Перигей и апогей:
    rPeri: aSemi * (1 - e),
    rApo: aSemi * (1 + e),
    startAngle: theta,
  };
}

// Решаем уравнение Кеплера M = E - e*sin(E) методом Ньютона.
function solveKepler(M, e) {
  let E = M;
  for (let i = 0; i < 8; i++) {
    const f = E - e * Math.sin(E) - M;
    const fp = 1 - e * Math.cos(E);
    E -= f / fp;
    if (Math.abs(f) < 1e-10) break;
  }
  return E;
}

// Положение на эллипсе (гелиоцентрическом) по времени t (сутки).
// Возвращает {x, y, r, v, trueAnomaly}.
function positionAtTime(el, tDays) {
  const n = (2 * Math.PI) / el.periodDays; // среднее движение, рад/сутки
  let M = n * tDays;
  M = ((M % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  const E = solveKepler(M, el.e);

  // Истинная аномалия
  const cosNu = (Math.cos(E) - el.e) / (1 - el.e * Math.cos(E));
  const sinNu = (Math.sqrt(1 - el.e * el.e) * Math.sin(E)) / (1 - el.e * Math.cos(E));
  const nu = Math.atan2(sinNu, cosNu);

  const r = el.aSemi * (1 - el.e * Math.cos(E));
  // В этой модели перигелий на +X, но мы повернём на startAngle:
  const ang = nu + el.startAngle;
  const x = r * Math.cos(ang);
  const y = r * Math.sin(ang);

  // Скорость: из интеграла энергии и момента
  const v = Math.sqrt(Math.max(0, 2 * (MU_SUN / r + el.energy)));
  return { x, y, r, v, nu: ang };
}

// Положение Юпитера (крутовая орбита, условно движется с постоянной угловой скоростью)
function jupiterPositionAtTime(tDays) {
  // Период Юпитера ~ 11.86 лет = 4332.6 суток
  const TJ = 4332.6;
  const w = (2 * Math.PI) / TJ;
  const ang = state.jupiterAngle0 + w * tDays;
  return {
    x: R_JUP * Math.cos(ang),
    y: R_JUP * Math.sin(ang),
    angle: ang,
  };
}

// Момент пересечения орбиты Юпитера (r = R_JUP) по радиусу.
// Ищем корень r(t) - R_JUP = 0 в диапазоне t ∈ [0, periodDays/2]
// (первое достижение афелия, если апогей >= R_JUP).
function timeToJupiterOrbit(el) {
  if (el.rApo < R_JUP) return -1; // не долетаем
  // Границы: t=0 (r=rPeri < R_JUP) ... t=period/2 (r=rApo).
  // На этом интервале r(t) монотонно растёт.
  let lo = 0;
  let hi = el.periodDays / 2;
  const f = (t) => positionAtTime(el, t).r - R_JUP;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (f(mid) > 0) hi = mid;
    else lo = mid;
  }
  return (lo + hi) / 2;
}

/* ============================ Отрисовка ============================ */

const view = {
  cx: 0, cy: 0, scale: 1,
};

function resizeCanvas() {
  const c = el.canvas;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const rect = c.getBoundingClientRect();
  const w = Math.max(280, Math.floor(rect.width));
  const h = Math.max(280, Math.floor(rect.width)); // квадрат
  c.width = w * dpr;
  c.height = h * dpr;
  c.style.height = h + "px";
  el.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  view.cx = w / 2;
  view.cy = h / 2;
  // Вписываем орбиту Юпитера с отступом
  const pad = 20;
  view.scale = (w / 2 - pad) / R_JUP;
}

function worldToScreen(x, y) {
  return {
    sx: view.cx + x * view.scale,
    sy: view.cy - y * view.scale,
  };
}

function draw() {
  const ctx = el.ctx;
  const c = el.canvas;
  const w = c.width / (window.devicePixelRatio > 1 ? 2 : 1);
  const h = c.height / (window.devicePixelRatio > 1 ? 2 : 1);
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = "#070b16";
  ctx.fillRect(0, 0, w, h);

  // Орбиты
  drawCircleOrbit(R_EARTH, "rgba(90,209,255,0.35)");
  drawCircleOrbit(R_JUP, "rgba(255,159,67,0.35)");

  // Солнце
  const s = worldToScreen(0, 0);
  ctx.beginPath();
  ctx.arc(s.sx, s.sy, 8, 0, Math.PI * 2);
  ctx.fillStyle = "#ffd166";
  ctx.fill();
  ctx.shadowBlur = 0;

  // Земля (стартовая точка)
  const earth = worldToScreen(R_EARTH, 0);
  ctx.beginPath();
  ctx.arc(earth.sx, earth.sy, 6, 0, Math.PI * 2);
  ctx.fillStyle = "#5ad1ff";
  ctx.fill();

  // Юпитер
  const jp = jupiterPositionAtTime(state.t);
  const jps = worldToScreen(jp.x, jp.y);
  ctx.beginPath();
  ctx.arc(jps.sx, jps.sy, 9, 0, Math.PI * 2);
  ctx.fillStyle = "#ff9f43";
  ctx.fill();

  // Траектория (эллипс) — если есть элементы
  if (state.el) {
    drawTrajectory(state.el);
    // Аппарат
    const p = positionAtTime(state.el, state.t);
    const ps = worldToScreen(p.x, p.y);
    ctx.beginPath();
    ctx.arc(ps.sx, ps.sy, 5, 0, Math.PI * 2);
    ctx.fillStyle = "#ffffff";
    ctx.shadowBlur = 10;
    ctx.shadowColor = "#ffffff";
    ctx.fill();
    ctx.shadowBlur = 0;

    // «Окно» у Юпитера — угол
    const win = 0.09;
    ctx.beginPath();
    const rr = R_JUP;
    const p0 = worldToScreen(rr * Math.cos(jp.angle - win), rr * Math.sin(jp.angle - win));
    const p1 = worldToScreen(rr * Math.cos(jp.angle + win), rr * Math.sin(jp.angle + win));
    ctx.strokeStyle = "rgba(74,222,128,0.7)";
    ctx.lineWidth = 3;
    // просто рисуем дугу через canvas в мировых координатах
    const segs = 24;
    ctx.beginPath();
    for (let i = 0; i <= segs; i++) {
      const a = jp.angle - win + (2 * win) * (i / segs);
      const pt = worldToScreen(rr * Math.cos(a), rr * Math.sin(a));
      if (i === 0) ctx.moveTo(pt.sx, pt.sy);
      else ctx.lineTo(pt.sx, pt.sy);
    }
    ctx.stroke();
  }
}

function drawCircleOrbit(r, color) {
  const ctx = el.ctx;
  const c = el.canvas;
  const w = c.width / (window.devicePixelRatio > 1 ? 2 : 1);
  const h = c.height / (window.devicePixelRatio > 1 ? 2 : 1);
  const { sx, sy } = worldToScreen(0, 0);
  const radius = r * view.scale;
  ctx.beginPath();
  ctx.arc(sx, sy, radius, 0, Math.PI * 2);
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.5;
  ctx.stroke();
}

function drawTrajectory(el) {
  const ctx = el.ctx;
  // Эллипс: r(nu) = a(1-e^2)/(1+e cos nu). Рисуем по точкам, nu от 0 до 2π.
  const steps = 240;
  ctx.beginPath();
  for (let i = 0; i <= steps; i++) {
    const nu = (2 * Math.PI * i) / steps;
    const r = (el.aSemi * (1 - el.e * el.e)) / (1 + el.e * Math.cos(nu));
    if (r < 0 || !isFinite(r)) continue;
    const ang = nu + el.startAngle;
    const x = r * Math.cos(ang);
    const y = r * Math.sin(ang);
    const { sx, sy } = worldToScreen(x, y);
    if (i === 0) ctx.moveTo(sx, sy);
    else ctx.lineTo(sx, sy);
  }
  ctx.strokeStyle = "rgba(255,255,255,0.6)";
  ctx.lineWidth = 1.5;
  ctx.stroke();
}

/* ============================ Логика игры ============================ */

function readParams() {
  state.dv1 = parseFloat(el.dv1.value);
  state.startAngle = parseFloat(el.angle.value);
  el.dv1Out.textContent = state.dv1.toFixed(1);
  el.angleOut.textContent = state.startAngle.toFixed(0);
}

function launch() {
  readParams();
  cancelAnimationFrame(state.rafId);
  state.running = true;
  state.finished = false;
  state.result = null;
  state.t = 0;
  state.jupiterAngle0 = JUPITER_START_ANGLE;

  // Пересчёт орбиты с учётом коррекции угла
  state.el = orbitalElementsFromDv1(state.dv1, state.startAngle + state.angleAdjust);
  state.vHelio = state.el.vHelio;

  el.result.classList.add("hidden");
  el.statusOut.textContent = "Полёт";

  state.lastFrame = performance.now();
  state.rafId = requestAnimationFrame(loop);
}

function loop(now) {
  if (!state.running) return;
  const dtReal = Math.min((now - state.lastFrame) / 1000, 0.1); // сек
  state.lastFrame = now;

  state.t += dtReal * DAYS_PER_SECOND;

  // Проверка прибытия к орбите Юпитера
  if (!state.finished && state.el && state.el.rApo >= R_JUP) {
    const tCross = timeToJupiterOrbit(state.el);
    if (tCross >= 0 && state.t >= tCross) {
      finishMission(tCross);
    }
  }

  // Если апогей меньше орбиты Юпитера — фиксируем неудачу раньше
  if (!state.finished && state.el && state.el.rApo < R_JUP) {
    // Ждём пол-периода, потом сообщаем «не долетели»
    if (state.t >= state.el.periodDays / 2) {
      finishMission(state.t);
    }
  }

  // Обновление телеметрии
  if (state.el) {
    const p = positionAtTime(state.el, state.t);
    el.tOut.textContent = Math.floor(state.t).toString();
    el.vOut.textContent = p.v.toFixed(1);
    el.dvOut.textContent = state.dv1.toFixed(1);
    // Расстояние до Юпитера
    const jp = jupiterPositionAtTime(state.t);
    const d = Math.hypot(p.x - jp.x, p.y - jp.y) / 1e6;
    el.dOut.textContent = d.toFixed(1);
  }

  draw();
  state.rafId = requestAnimationFrame(loop);
}

function finishMission(tCross) {
  state.finished = true;
  state.running = false;
  cancelAnimationFrame(state.rafId);

  const elOrb = state.el;
  let success = false;
  let missKm = 0;
  let missRad = 0;

  if (elOrb && elOrb.rApo >= R_JUP) {
    // Угол аппарата на орбите Юпитера в момент пересечения
    const p = positionAtTime(elOrb, tCross);
    const jp = jupiterPositionAtTime(tCross);
    // Угловая разница
    let dAng = Math.atan2(
      Math.sin(p.nu - jp.angle),
      Math.cos(p.nu - jp.angle)
    );
    missRad = Math.abs(dAng);
    missKm = R_JUP * missRad;
    success = missRad <= HIT_WINDOW_RAD;
  } else {
    // Не долетели до орбиты Юпитера
    missKm = (R_JUP - elOrb.rApo) / 1e3; // тыс. км, для текста
    missRad = Infinity;
    success = false;
  }

  state.result = { success, missKm, missRad };

  el.statusOut.textContent = success ? "Успех" : "Неудача";
  el.result.classList.remove("hidden");
  el.result.classList.toggle("ok", success);
  el.result.classList.toggle("bad", !success);

  if (success) {
    el.resultTitle.textContent = "Успех: аппарат в окне у Юпитера";
    el.resultText.textContent =
      `Время перелёта: ${Math.floor(tCross)} сут. ` +
      `Промах по углу: ${(missRad * 180 / Math.PI).toFixed(1)}° ` +
      `(${Math.round(missKm).toLocaleString("ru-RU")} км). ` +
      `Суммарный ΔV: ${state.dv1.toFixed(1)} км/с. ` +
      `Следующие этапы (гравманёвр, Каллисто) — в разработке.`;
  } else if (!isFinite(missRad)) {
    el.resultTitle.textContent = "Неудача: не долетели до орбиты Юпитера";
    el.resultText.textContent =
      `Апогей орбиты: ${Math.round(elOrb.rApo / AU * 100) / 100} а.е. ` +
      `(нужно ≥ 5.2 а.е.). Увеличьте импульс отлёта Δv₁. ` +
      `Суммарный ΔV: ${state.dv1.toFixed(1)} км/с.`;
  } else {
    el.resultTitle.textContent = "Неудача: промах мимо окна Юпитера";
    el.resultText.textContent =
      `Время перелёта: ${Math.floor(tCross)} сут. ` +
      `Промах по углу: ${(missRad * 180 / Math.PI).toFixed(1)}° ` +
      `(${Math.round(missKm).toLocaleString("ru-RU")} км при окне ` +
      `±${(HIT_WINDOW_RAD * 180 / Math.PI).toFixed(0)}° / ` +
      `${Math.round(HIT_WINDOW_KM).toLocaleString("ru-RU")} км). ` +
      `Попробуйте изменить угол старта или импульс, а также угол ` +
      `после запуска стрелками.`;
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
  state.jupiterAngle0 = JUPITER_START_ANGLE;

  el.result.classList.add("hidden");
  el.statusOut.textContent = "Ожидание запуска";
  el.tOut.textContent = "0";
  el.vOut.textContent = "0.0";
  el.dvOut.textContent = parseFloat(el.dv1.value).toFixed(1);
  el.dOut.textContent = "—";

  draw();
}

/* ============================ Управление ============================ */

function updateOutputs() {
  readParams();
}

// Стрелки: правят угол до запуска и во время полёта (коррекция)
document.addEventListener("keydown", (e) => {
  if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
    const delta = e.key === "ArrowLeft" ? -1 : 1;
    if (state.running || state.finished) {
      // Коррекция после запуска: меняем угол и пересчитываем орбиту
      state.angleAdjust += delta;
      // Ограничим, чтобы не улететь в странные орбиты
      state.angleAdjust = Math.max(-30, Math.min(30, state.angleAdjust));
      if (state.el) {
        state.el = orbitalElementsFromDv1(state.dv1, state.startAngle + state.angleAdjust);
        state.vHelio = state.el.vHelio;
      }
      el.statusOut.textContent = state.finished
        ? el.statusOut.textContent
        : `Полёт (коррекция угла ${state.angleAdjust >= 0 ? "+" : ""}${state.angleAdjust}°)`;
      e.preventDefault();
    } else {
      // До запуска: правим ползунок угла
      const a = parseFloat(el.angle.value) + delta;
      el.angle.value = String(Math.max(-30, Math.min(30, a)));
      updateOutputs();
      e.preventDefault();
    }
    draw();
  }
});

// Кнопки-степперы
document.querySelectorAll("button.step").forEach((btn) => {
  btn.addEventListener("click", () => {
    const target = btn.dataset.target;
    const delta = parseFloat(btn.dataset.delta);
    const input = document.getElementById(target);
    const val = parseFloat(input.value) + delta;
    const min = parseFloat(input.min);
    const max = parseFloat(input.max);
    input.value = String(Math.max(min, Math.min(max, val)));
    updateOutputs();
    if (state.running || state.finished) {
      // Если уже летим — применяем как коррекцию
      if (target === "dv1") state.dv1 = parseFloat(input.value);
      if (target === "angle") state.startAngle = parseFloat(input.value);
      if (state.el) {
        state.el = orbitalElementsFromDv1(state.dv1, state.startAngle + state.angleAdjust);
      }
    }
    draw();
  });
});

el.dv1.addEventListener("input", updateOutputs);
el.angle.addEventListener("input", updateOutputs);
el.launchBtn.addEventListener("click", launch);
el.resetBtn.addEventListener("click", reset);

// Свайп по canvas на телефоне — тоже коррекция угла после запуска
let touchStartX = null;
el.canvas.addEventListener("touchstart", (e) => {
  if (!state.running && !state.finished) return;
  touchStartX = e.touches[0].clientX;
}, { passive: true });
el.canvas.addEventListener("touchmove", (e) => {
  if (touchStartX == null) return;
  const dx = e.touches[0].clientX - touchStartX;
  if (Math.abs(dx) < 12) return;
  const delta = dx > 0 ? 1 : -1;
  state.angleAdjust = Math.max(-30, Math.min(30, state.angleAdjust + delta));
  if (state.el) {
    state.el = orbitalElementsFromDv1(state.dv1, state.startAngle + state.angleAdjust);
  }
  touchStartX = e.touches[0].clientX;
  draw();
  e.preventDefault();
}, { passive: false });
el.canvas.addEventListener("touchend", () => { touchStartX = null; });

// Адаптив канваса
window.addEventListener("resize", () => {
  resizeCanvas();
  draw();
});

/* ============================ Старт ============================ */

resizeCanvas();
readParams();
draw();
