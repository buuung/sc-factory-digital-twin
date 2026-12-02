// OpenFab 화면. 계산은 전부 서버(기존 시뮬레이터·하네스·Agent)가 하고, 여기서는 그리기만 한다.
// 모양은 Beach-Like 디자인 시스템을 따른다: 색은 tokens.css의 CSS 변수, 문구는 명사형.
"use strict";

// ---------- 공정 견본 (configs/factory.yaml의 숫자표 v0.1) ----------
const TEMPLATES = [
  { name: "photo", label: "포토", machines: 1, process_time: 21, time_range: [16, 20, 27] },
  { name: "etch", label: "식각", machines: 2, process_time: 35, time_range: [30, 34, 41] },
  { name: "deposition", label: "증착", machines: 2, process_time: 25, time_range: [21, 25, 29] },
  { name: "cmp", label: "CMP", machines: 2, process_time: 32, time_range: [28, 32, 36] },
  { name: "inspection", label: "검사", machines: 1, process_time: 18, time_range: [14, 18, 22] },
  { name: "custom", label: "직접 정의", machines: 1, process_time: 20, time_range: [16, 20, 24] },
];
const LABELS = Object.fromEntries(TEMPLATES.map((t) => [t.name, t.label]));
const SUGGESTED = [
  ["병목 공정과 장비 추가 위치", "현재 공장에서 병목 공정은 어디이고, 장비를 한 대 추가한다면 어느 공정에 추가해야 하나요?"],
  ["15분마다 투입할 때의 생산량과 사이클타임", "Lot을 15분마다 하나씩 넣으면 생산량과 Lot 하나가 완성되는 시간은 어떻게 되나요?"],
  ["장비 고장이 잦을 때의 생산량", "장비 고장이 잦아지면 생산량이 얼마나 줄어드나요?"],
];
const STORAGE_KEY = "openfab.factory.v1";
const MODEL_KEY = "openfab.model.v1";
// 흐름도 치수(px): 상자 너비·높이, 상자 사이 연결선 길이, 왼쪽·오른쪽 끝 글자 자리, 위쪽 대기 글자 자리
const BOX_W = 136, BOX_H = 120, GAP = 40, PAD_X = 88, TOP = 40;

// ---------- 상태 ----------
const state = {
  factory: null,       // 서버로 보내는 공장 설정 그대로 (configs/factory.yaml과 같은 모양)
  selected: null,      // 선택한 공정 이름
  theory: null,        // 손계산 결과
  sim: null,           // 마지막 시뮬레이션 결과 (+ 재생용 색인)
  simFactoryKey: null, // 그 결과를 낸 설정
  time: 0,
  playing: false,
};

const $ = (id) => document.getElementById(id);
const fmt = (x, d = 2) => (x === null || x === undefined || Number.isNaN(x) ? "-" : Number(x).toFixed(d));
const num = (x) => Number(x).toLocaleString("ko-KR", { maximumFractionDigits: 0 });
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const label = (name) => LABELS[name] || name;
const store = {
  get(key) { try { return localStorage.getItem(key); } catch (e) { return null; } },
  set(key, value) { try { localStorage.setItem(key, value); } catch (e) { /* 저장이 안 돼도 화면은 동작한다 */ } },
};

async function api(path, body) {
  const res = await fetch(path, body === undefined ? {} : {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(typeof data.detail === "string" ? data.detail : `요청 실패(${res.status})`);
  return data;
}

// ---------- 공장 설정 다루기 ----------
const factoryKey = () => JSON.stringify(state.factory);
const findProcess = (name) => state.factory.processes.find((p) => p.name === name);
const simIsCurrent = () => Boolean(state.sim) && state.simFactoryKey === factoryKey();

function changed() {
  store.set(STORAGE_KEY, factoryKey());
  $("stale").hidden = !state.sim || simIsCurrent();
  render();
  scheduleValidate();
}

function uniqueName(base) {
  const names = new Set(state.factory.processes.map((p) => p.name));
  if (!names.has(base)) return base;
  for (let i = 2; ; i++) if (!names.has(`${base}_${i}`)) return `${base}_${i}`;
}

function addProcess(template) {
  const { label: _, ...p } = structuredClone(template);
  p.name = uniqueName(template.name);
  state.factory.processes.push(p);
  state.selected = p.name;
  changed();
}

function moveProcess(name, toIndex) {
  const list = state.factory.processes;
  const from = list.findIndex((p) => p.name === name);
  if (from < 0 || from === toIndex) return;
  const [p] = list.splice(from, 1);
  list.splice(toIndex, 0, p);
  changed();
}

let validateTimer = null;
function scheduleValidate() {
  clearTimeout(validateTimer);
  validateTimer = setTimeout(validate, 250);
}

async function validate() {
  const box = $("validity");
  try {
    const res = await api("/api/validate", { factory: state.factory });
    state.theory = res.ok ? res.theory : null;
    box.className = res.ok ? "status" : "status bad";
    box.textContent = res.ok ? "설정 정상" : `설정 오류: ${res.error}`;
  } catch (e) {
    state.theory = null;
    box.className = "status bad";
    box.textContent = e.message;
  }
  $("btn-run").disabled = !state.theory;
  renderCanvas();
  renderReleaseHint();
}

// ---------- 공정 흐름도 (SVG) ----------
const SVG = "http://www.w3.org/2000/svg";
function el(tag, attrs = {}, text) {
  const node = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  if (text !== undefined) node.textContent = text;
  return node;
}
const stationX = (i) => PAD_X + i * (BOX_W + GAP);

function arrow(x1, x2, y) {
  const g = el("g", { "aria-hidden": "true" });
  g.append(el("line", { class: "flow", x1, y1: y, x2, y2: y }));
  g.append(el("path", { class: "flow", d: `M${x2 - 8},${y - 7} L${x2},${y} L${x2 - 8},${y + 7}` })); // 열린 화살촉
  return g;
}

function renderCanvas() {
  const svg = $("canvas");
  const procs = state.factory.processes;
  const width = Math.max(stationX(procs.length) - GAP + PAD_X, 560);
  const height = TOP + BOX_H + 16;
  svg.setAttribute("width", width);
  svg.setAttribute("height", height);
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  svg.replaceChildren();

  const midY = TOP + BOX_H / 2;
  const counts = simIsCurrent() ? countsAt(state.time) : null;
  const endX = stationX(procs.length) - GAP;
  // 연결선: 투입 → 공정들 → 완성
  const xs = [PAD_X - 30, ...procs.flatMap((_, i) => [stationX(i) - 8, stationX(i) + BOX_W + 8]), endX + 30];
  for (let i = 0; i + 1 < xs.length; i += 2) {
    if (xs[i + 1] - xs[i] > 12) svg.append(arrow(xs[i], xs[i + 1], midY));
  }

  const rate = state.factory.release.interval ? fmt(60 / state.factory.release.interval) : "제한 없음";
  endLabel(svg, PAD_X / 2 - 14, midY, counts ? ["공장 안", `${counts.wip}개`] : ["투입", `${rate} Lot/h`]);
  endLabel(svg, endX + PAD_X / 2 + 14, midY, counts ? ["완성", `${counts.done}개`] : ["완성"]);
  if (!procs.length) svg.append(el("text", { class: "end-label", x: PAD_X, y: midY - 8 }, "공정 추가에서 공정 선택"));
  procs.forEach((p, i) => svg.append(station(p, i, counts)));
}

function endLabel(svg, x, y, lines) {
  lines.forEach((line, i) => {
    svg.append(el("text", { class: "end-label", x, y: y + (i - (lines.length - 1) / 2) * 20 + 5, "text-anchor": "middle" }, line));
  });
}

function station(p, index, counts) {
  const x = stationX(index);
  // 병목 강조(sky)는 편집 중에만. 재생 중에는 장비 칸이 상태를 보여 주므로 모두 같은 색
  const isBn = !counts && state.theory && state.theory.bottleneck === p.name;
  const g = el("g", { class: `station${isBn ? " bottleneck" : ""}`, transform: `translate(${x},${TOP})`, tabindex: 0, role: "button", "aria-label": `${label(p.name)} 공정 선택` });
  g.dataset.name = p.name;
  if (state.selected === p.name) g.append(el("rect", { class: "node-ring", x: -6, y: -6, width: BOX_W + 12, height: BOX_H + 12 }));
  g.append(el("rect", { class: "node-box", width: BOX_W, height: BOX_H }));
  g.append(el("text", { class: "node-text node-name", x: BOX_W / 2, y: 36, "text-anchor": "middle" }, label(p.name)));

  if (counts) {
    // 장비 칸: 처리 중 = 채운 정사각형, 대기 = 테두리만
    const shown = Math.min(p.machines, 8), perRow = 4, cell = 16, gap = 8;
    const rowW = Math.min(shown, perRow) * (cell + gap) - gap;
    for (let m = 0; m < shown; m++) {
      const cx = (BOX_W - rowW) / 2 + (m % perRow) * (cell + gap);
      const cy = 56 + Math.floor(m / perRow) * (cell + gap);
      if (counts.busy[p.name]?.has(m)) g.append(el("rect", { class: "m-busy", x: cx, y: cy, width: cell, height: cell }));
      else g.append(el("rect", { class: "m-idle", x: cx + 3, y: cy + 3, width: cell - 6, height: cell - 6 }));
    }
    if (p.machines > shown) g.append(el("text", { class: "node-text node-sub", x: BOX_W / 2, y: 108, "text-anchor": "middle" }, `외 ${p.machines - shown}대`));
    const queued = counts.queue[p.name] || 0;
    if (queued > 0) g.append(el("text", { class: "queue", x: BOX_W / 2, y: -14, "text-anchor": "middle" }, `대기 ${queued}`));
  } else {
    g.append(el("text", { class: "node-text node-sub", x: BOX_W / 2, y: 68, "text-anchor": "middle" }, `${p.machines}대, ${fmt(p.process_time, 0)}분`));
    const cap = state.theory?.capacity_per_hour?.[p.name];
    if (cap !== undefined) g.append(el("text", { class: "node-text node-sub", x: BOX_W / 2, y: 96, "text-anchor": "middle" }, `${fmt(cap)} Lot/h`));
  }
  enableDrag(g, p.name, index);
  g.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); state.selected = p.name; render(); }
  });
  return g;
}

function enableDrag(g, name, index) {
  g.addEventListener("pointerdown", (down) => {
    if (down.button !== 0) return;
    const svg = $("canvas");
    const scale = svg.getBoundingClientRect().width / svg.viewBox.baseVal.width;
    const startX = down.clientX;
    let dx = 0;
    g.setPointerCapture(down.pointerId);
    const move = (ev) => {
      dx = (ev.clientX - startX) / scale;
      if (Math.abs(dx) > 4) {
        $("props-pop").hidden = true;
        g.classList.add("dragging");
        g.setAttribute("transform", `translate(${stationX(index) + dx},${TOP})`);
      }
    };
    const up = () => {
      g.removeEventListener("pointermove", move);
      g.removeEventListener("pointerup", up);
      if (Math.abs(dx) <= 4) { state.selected = name; render(); return; }
      const target = Math.round((stationX(index) + dx - PAD_X) / (BOX_W + GAP));
      const clamped = Math.max(0, Math.min(state.factory.processes.length - 1, target));
      if (clamped === index) renderCanvas();
      else moveProcess(name, clamped);
    };
    g.addEventListener("pointermove", move);
    g.addEventListener("pointerup", up);
  });
}

// 흐름도 아래 한 줄: 손계산으로 본 생산량 상한. 노란 강조는 화면에 한 곳이라, 결과 표가 있으면 빼고 쓴다
function renderReleaseHint() {
  const t = state.theory, box = $("release-hint");
  if (!t) { box.textContent = ""; return; }
  const bn = `${label(t.bottleneck)}(${fmt(t.max_throughput_per_hour)} Lot/h)`;
  const mark = (s) => (simIsCurrent() ? esc(s) : `<mark>${esc(s)}</mark>`);
  if (t.limited_by === "release") {
    box.innerHTML = `손계산 병목은 ${esc(bn)}. 투입 ${fmt(t.release_per_hour)} Lot/h가 이보다 작아 지금은 ${mark("투입이 생산량 상한")}.`;
  } else {
    const rate = t.release_per_hour === null ? "제한 없는 투입" : `투입 ${fmt(t.release_per_hour)} Lot/h`;
    box.innerHTML = `손계산 병목은 ${esc(bn)}. ${esc(rate)}가 이보다 커서 ${mark(`${label(t.limited_by)}가 생산량 상한`)}, 그 앞에 대기 누적.`;
  }
}

// ---------- 공정 추가, 공장 전체 설정 ----------
function renderPalette() {
  $("palette").replaceChildren(...TEMPLATES.map((t) => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = t.label;
    b.title = `${t.machines}대, 평균 ${t.process_time}분`;
    b.addEventListener("click", () => addProcess(t));
    return b;
  }));
}

function renderGlobals() {
  const f = state.factory;
  $("f-lots").value = f.release.lots;
  $("f-interval").value = f.release.interval;
  $("f-ptdist").value = f.randomness?.process_time || "exponential";
  $("f-ardist").value = f.randomness?.arrival || "fixed";
}

function bindGlobals() {
  const bindNumber = (id, key, parse) => $(id).addEventListener("change", () => {
    const v = parse($(id).value);
    if (!Number.isNaN(v)) { state.factory.release[key] = v; changed(); }
  });
  bindNumber("f-lots", "lots", (v) => parseInt(v, 10));
  bindNumber("f-interval", "interval", parseFloat);
  for (const [id, key] of [["f-ptdist", "process_time"], ["f-ardist", "arrival"]]) {
    $(id).addEventListener("change", () => {
      state.factory.randomness = { ...(state.factory.randomness || {}), [key]: $(id).value };
      changed();
    });
  }
}

// ---------- 공정 속성 ----------
function renderProps() {
  const box = $("props"), pop = $("props-pop");
  const p = state.selected && findProcess(state.selected);
  if (!p) { pop.hidden = true; popFor = null; return; }
  const opening = popFor !== p.name;
  const focusedId = !opening && pop.contains(document.activeElement) ? document.activeElement.id : null;
  $("props-title").textContent = `${label(p.name)} 공정`;
  const tr = p.time_range || ["", "", ""];
  const triangular = (state.factory.randomness?.process_time || "exponential") === "triangular";
  box.innerHTML = `
    <div class="props">
      <label class="field">이름(영문 소문자, 숫자, 밑줄)<input id="p-name" value="${esc(p.name)}"></label>
      <div class="grid2">
        <label class="field">장비 수<input id="p-machines" type="number" min="1" step="1" value="${p.machines}"></label>
        <label class="field">평균 처리시간(분)<input id="p-time" type="number" min="0" step="0.5" value="${p.process_time}"></label>
      </div>
      <fieldset>
        <legend>처리시간 모양(분): 최소, 최빈, 최대</legend>
        <div class="range3">
          <input id="p-tr0" type="number" min="0" step="0.5" value="${tr[0]}" aria-label="최소">
          <input id="p-tr1" type="number" min="0" step="0.5" value="${tr[1]}" aria-label="최빈">
          <input id="p-tr2" type="number" min="0" step="0.5" value="${tr[2]}" aria-label="최대">
        </div>
        <p class="caption">${triangular ? `뽑은 값은 평균이 ${fmt(p.process_time, 1)}분이 되도록 비율로 맞춤` : "처리시간 분포가 삼각분포일 때만 사용"}</p>
      </fieldset>
      <p class="caption">처리능력 = 장비 수 × 60 ÷ 평균 처리시간 = ${fmt(p.machines * 60 / p.process_time)} Lot/h</p>
      <div class="row">
        <button id="p-left" type="button" class="link">앞으로</button>
        <button id="p-right" type="button" class="link">뒤로</button>
        <button id="p-delete" type="button" class="quiet">삭제</button>
      </div>
    </div>`;

  $("p-name").addEventListener("change", (e) => {
    const name = e.target.value.trim();
    if (!/^[a-z0-9_]+$/.test(name)) { alert("이름은 영문 소문자, 숫자, 밑줄만 사용 가능"); e.target.value = p.name; return; }
    if (name !== p.name && findProcess(name)) { alert("같은 이름의 공정이 이미 있음"); e.target.value = p.name; return; }
    p.name = name; state.selected = name; changed();
  });
  $("p-machines").addEventListener("change", (e) => { const v = parseInt(e.target.value, 10); if (v >= 1) { p.machines = v; changed(); } });
  $("p-time").addEventListener("change", (e) => { const v = parseFloat(e.target.value); if (v >= 0) { p.process_time = v; changed(); } });
  ["p-tr0", "p-tr1", "p-tr2"].forEach((id) => $(id).addEventListener("change", () => {
    const vals = ["p-tr0", "p-tr1", "p-tr2"].map((i) => parseFloat($(i).value));
    if (vals.every((v) => !Number.isNaN(v))) { p.time_range = vals; changed(); }
  }));
  const index = state.factory.processes.indexOf(p);
  $("p-left").disabled = index === 0;
  $("p-right").disabled = index === state.factory.processes.length - 1;
  $("p-left").addEventListener("click", () => moveProcess(p.name, index - 1));
  $("p-right").addEventListener("click", () => moveProcess(p.name, index + 1));
  $("p-delete").addEventListener("click", () => {
    state.factory.processes = state.factory.processes.filter((q) => q !== p);
    state.selected = null;
    changed();
  });

  pop.hidden = false;
  positionPop();
  popFor = p.name;
  // 값을 고칠 때마다 다시 그려도 입력하던 칸에 그대로 머물게 하고, 처음 열 때는 첫 칸으로 이동
  const focusTarget = focusedId ? $(focusedId) : opening ? $("p-machines") : null;
  if (focusTarget) focusTarget.focus({ preventScroll: true });
  if (opening) pop.scrollIntoView({ block: "nearest", behavior: "smooth" }); // 창 아래가 화면 밖이면 보이게
}

let popFor = null; // 속성 창이 열려 있는 공정 이름

// 누른 상자 바로 아래에 창을 둔다. 작업 영역(공정 흐름 구역) 밖으로 나가지 않게 좌우를 맞춰서 채팅을 가리지 않는다
function positionPop() {
  const pop = $("props-pop");
  const node = document.querySelector(`#canvas .station[data-name="${CSS.escape(state.selected || "")}"]`);
  if (pop.hidden || !node) return;
  const area = pop.offsetParent.getBoundingClientRect();
  const rect = node.getBoundingClientRect();
  const left = Math.max(0, Math.min(rect.left - area.left, area.width - pop.offsetWidth));
  pop.style.left = `${left}px`;
  pop.style.top = `${rect.bottom - area.top + 16}px`;
}

function closePop() {
  if (!state.selected) return;
  const name = state.selected;
  state.selected = null;
  render();
  document.querySelector(`#canvas .station[data-name="${CSS.escape(name)}"]`)?.focus();
}

// ---------- 시뮬레이션과 재생 ----------
async function runSimulation() {
  const btn = $("btn-run");
  btn.disabled = true;
  btn.textContent = "실행 중";
  try {
    const seed = parseInt($("f-seed").value, 10) || 0;
    const res = await api("/api/simulate", { factory: state.factory, seed });
    state.sim = indexSim({ ...res, seed });
    state.simFactoryKey = factoryKey();
    $("stale").hidden = true;
    $("playbar").hidden = false;
    $("time-slider").max = res.makespan;
    $("time-end").textContent = `${num(res.makespan)}분`;
    renderResult();
    setTime(0);
    renderReleaseHint();
  } catch (e) {
    alert(e.message);
  } finally {
    btn.disabled = !state.theory;
    btn.textContent = "시뮬레이션 실행";
  }
}

function indexSim(res) {
  // 재생할 때 빨리 찾도록 장비별 처리 구간과 공정별 대기열 누적을 미리 정리한다
  const busy = {};
  for (const [proc, machine, start, end] of res.busy) ((busy[proc] ||= {})[machine] ||= []).push([start, end]);
  const queue = {};
  for (const [t, proc, d] of res.queue) (queue[proc] ||= []).push([t, d]);
  for (const list of Object.values(queue)) cumulate(list);
  const wip = res.wip.map(([t, d]) => [t, d]);
  cumulate(wip);
  const done = res.wip.filter(([, d]) => d < 0).map(([t]) => t);
  return { ...res, busyIndex: busy, queueIndex: queue, wipIndex: wip, doneTimes: done };
}

function cumulate(list) {
  // 같은 시각의 사건은 들어온(+1) 것을 먼저 세어, 들어오자마자 시작한 Lot은 0으로 보이게 한다
  list.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  let total = 0;
  for (const item of list) { total += item[1]; item[1] = total; }
}

function lastAtOrBefore(list, t, pick = (x) => x[0]) {
  let lo = 0, hi = list.length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (pick(list[mid]) <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans;
}

function countsAt(t) {
  const sim = state.sim;
  const busy = {};
  for (const [proc, machines] of Object.entries(sim.busyIndex)) {
    busy[proc] = new Set();
    for (const [m, intervals] of Object.entries(machines)) {
      const i = lastAtOrBefore(intervals, t);
      if (i >= 0 && t < intervals[i][1]) busy[proc].add(Number(m));
    }
  }
  const queue = {};
  for (const [proc, list] of Object.entries(sim.queueIndex)) {
    const i = lastAtOrBefore(list, t);
    queue[proc] = i >= 0 ? list[i][1] : 0;
  }
  const w = lastAtOrBefore(sim.wipIndex, t);
  const d = lastAtOrBefore(sim.doneTimes, t, (x) => x);
  return { busy, queue, wip: w >= 0 ? sim.wipIndex[w][1] : 0, done: d + 1 };
}

function setTime(t) {
  state.time = t;
  $("time-slider").value = t;
  $("time-label").textContent = `${num(t)}분`;
  renderCanvas();
}

let lastFrame = null;
function togglePlay() {
  if (!state.sim) return;
  state.playing = !state.playing;
  $("btn-play").setAttribute("aria-label", state.playing ? "일시정지" : "재생");
  $("play-icon").setAttribute("d", state.playing ? "M6 4 H10 V20 H6 Z M14 4 H18 V20 H14 Z" : "M7 4 L19 12 L7 20 Z");
  if (state.playing) {
    if (state.time >= state.sim.makespan) setTime(0);
    lastFrame = null;
    requestAnimationFrame(frame);
  }
}

function frame(now) {
  if (!state.playing) return;
  if (lastFrame !== null) {
    const speed = parseFloat($("speed").value);
    const t = Math.min(state.sim.makespan, state.time + ((now - lastFrame) / 1000) * speed);
    setTime(t);
    if (t >= state.sim.makespan) { togglePlay(); return; }
  }
  lastFrame = now;
  requestAnimationFrame(frame);
}

function renderResult() {
  const sim = state.sim;
  $("result-block").hidden = !sim;
  if (!sim) return;
  const s = sim.summary;
  const entries = Object.entries(sim.processes);
  const maxWait = Math.max(...entries.map(([, p]) => p.avg_wait));
  const rows = entries.map(([name, p]) => `
    <tr><td>${esc(label(name))}</td><td class="num">${p.machines}</td>
    <td class="num">${fmt(p.utilization * 100, 1)}</td><td class="num">${fmt(p.expected_utilization * 100, 1)}</td>
    <td class="num${p.avg_wait === maxWait && maxWait >= 1 ? " hl" : ""}">${fmt(p.avg_wait, 1)}</td></tr>`).join("");
  const limit = s.limited_by === "release" ? "투입" : label(s.limited_by);
  const cap = state.theory ? `손계산 상한 ${fmt(state.theory.max_throughput_per_hour)} Lot/h. ` : "";
  $("result").innerHTML = `
    <div class="result-key">
      <span class="numeral">${fmt(s.throughput_per_hour)}</span>
      <p class="caption">시간당 생산량(Lot/h). ${cap}출처: OpenFab 시뮬레이션, seed ${s.seed}, Lot ${s.completed_lots}개 완료, ${num(sim.makespan)}분</p>
      <p class="lead">평균 사이클타임 ${num(s.avg_cycle_time)}분. 생산량 상한은 ${esc(limit)}.</p>
    </div>
    <div class="result-table">
      <table>
        <thead><tr><th>공정</th><th class="num">장비(대)</th><th class="num">가동률(%)</th><th class="num">손계산(%)</th><th class="num">평균 대기(분)</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>`;
}

// ---------- 채팅 ----------
function addMessage(cls, html) {
  const div = document.createElement("div");
  div.className = `msg ${cls}`;
  div.innerHTML = html;
  $("messages").append(div);
  $("messages").scrollTop = $("messages").scrollHeight;
  return div;
}

async function loadStatus() {
  const select = $("model-select");
  try {
    const s = await api("/api/status");
    const saved = store.get(MODEL_KEY);
    select.replaceChildren(...s.models.map((m) => Object.assign(document.createElement("option"), { value: m, textContent: m })));
    select.value = s.models.includes(saved) ? saved : s.model;
    select.disabled = !s.agent_ready;
    $("btn-send").disabled = !s.agent_ready;
    $("agent-status").textContent = s.agent_ready
      ? `${s.gateway ? "학교 게이트웨이 연결" : "Anthropic API 연결"}. 다음 질문부터 적용`
      : "API 키 없음. 저장소 폴더의 .env에 키를 적고 화면을 다시 켜야 채팅 가능";
  } catch (e) {
    $("agent-status").textContent = e.message;
  }
}

async function sendQuestion(question) {
  if (!question.trim()) return;
  $("chat-intro").hidden = true; // 대화가 시작되면 안내와 예시는 접어서 메시지 자리를 넓힌다
  addMessage("", `<span class="caption">질문</span><div class="msg-body"><p>${esc(question)}</p></div>`);
  $("chat-input").value = "";
  $("btn-send").disabled = true;
  const bubble = addMessage("pending", `<div class="msg-body"><p>실험 계획 중</p></div>`);
  try {
    const chat = await api("/api/chat", { factory: state.factory, question, model: $("model-select").value });
    await follow(chat.id, bubble);
  } catch (e) {
    bubble.className = "msg error";
    bubble.innerHTML = `<div class="msg-body"><p>${esc(e.message)}</p></div>`;
  } finally {
    $("btn-send").disabled = false;
  }
}

function pending(bubble, text) {
  bubble.className = "msg pending";
  bubble.innerHTML = `<div class="msg-body"><p>${esc(text)}</p></div>`;
}

async function follow(id, bubble) {
  let shownPlan = null;
  for (;;) {
    const chat = await api(`/api/chat/${id}`);
    if (chat.status === "awaiting_approval" && chat.plan !== shownPlan) {
      shownPlan = chat.plan;
      bubble.className = "msg";
      bubble.innerHTML = renderApproval(chat.plan);
      bubble.querySelectorAll("button").forEach((b) => b.addEventListener("click", async () => {
        const approved = b.dataset.ok === "1";
        bubble.querySelectorAll("button").forEach((x) => (x.disabled = true));
        try {
          await api(`/api/chat/${id}/approve`, { approved });
          pending(bubble, approved ? "실험 실행 후 결과 해석 중" : "거절됨. 답변 정리 중");
        } catch (e) { alert(e.message); }
      }));
    } else if (chat.status === "running" && shownPlan !== null && bubble.querySelector(".approval")) {
      pending(bubble, "결과 해석 중");
    } else if (chat.status === "done") {
      bubble.className = "msg";
      bubble.innerHTML = renderAnswer(chat);
      $("messages").scrollTop = $("messages").scrollHeight;
      return;
    } else if (chat.status === "error") {
      bubble.className = "msg error";
      bubble.innerHTML = `<div class="msg-body"><p>${esc(chat.error)}</p></div>`;
      return;
    }
    await new Promise((r) => setTimeout(r, 900));
  }
}

// 서버가 보내는 계획 글(이름, 이유, 바꿀 값, 실행 횟수)을 항목별로 나눠 보여 준다
function renderApproval(plan) {
  const lines = plan.split("\n").map((l) => l.trim()).filter(Boolean);
  const name = (lines[0] || "").replace(/^\[[^\]]*\]\s*/, "");
  const items = [["이름", name]];
  for (const line of lines.slice(1)) {
    const [key, ...rest] = line.split(":");
    const value = rest.join(":").trim();
    if (key.startsWith("이유")) items.push(["이유", value]);
    else if (key.startsWith("바꿀 값")) items.push(["바꿀 값", value]);
    else if (key.startsWith("seed")) items.push(["실행", `seed ${value.replace(/\s*→\s*/g, ", ")}`]);
  }
  return `<div class="approval">
    <h3>실험 실행 승인</h3>
    <dl>${items.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join("")}</dl>
    <div class="row"><button type="button" class="primary" data-ok="1">실행</button><button type="button" class="plain" data-ok="0">거절</button></div>
  </div>`;
}

function renderAnswer(chat) {
  const names = { answer: "판정: 답변", unknown: "판정: 모른다", invalid: "판정 없음" };
  const text = chat.answer.replace(/^\s*[*_#>\s-]*판정\s*[:：][^\n]*\n?/, ""); // 판정 줄은 위에 따로 보여 준다
  const images = chat.tool_calls.filter((c) => c.tool === "plot" && c.result.image)
    .map((c) => `<img alt="실험 결과 그래프" src="/api/image?path=${encodeURIComponent(c.result.image)}">`).join("");
  const tools = chat.tool_calls.map((c) => {
    const status = c.result.error ? `오류: ${c.result.error}` : (c.result.status || "완료");
    const name = c.arguments.name ? ` ${c.arguments.name}` : c.arguments.query ? ` "${c.arguments.query}"` : "";
    return `<li><code>${esc(c.tool)}</code>${esc(name)}, ${esc(status)}</li>`;
  }).join("");
  return `<div class="msg-meta"><span class="caption">답변</span><span class="verdict">${esc(names[chat.verdict] || chat.verdict)}</span><span class="caption">${esc(chat.model || "")}</span></div>
    <div class="msg-body">${markdown(text)}${images}</div>
    ${tools ? `<details class="tools"><summary>도구 호출 ${chat.tool_calls.length}번</summary><ul>${tools}</ul></details>` : ""}`;
}

// 작은 마크다운 변환기: 제목, 목록, 표, 굵게, 코드. 먼저 HTML을 이스케이프해서 안전하게 만든다.
function markdown(src) {
  const inline = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/`([^`]+)`/g, "<code>$1</code>");
  const lines = src.split("\n");
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*\|.*\|\s*$/.test(line)) {
      const rows = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) rows.push(lines[i++]);
      i--;
      const cells = (r) => r.trim().slice(1, -1).split("|").map((c) => c.trim());
      const [head, ...rest] = rows.filter((r) => !/^\s*\|[\s:|-]+\|\s*$/.test(r));
      out.push(`<div class="table-wrap"><table><thead><tr>${cells(head).map((c) => `<th>${inline(c)}</th>`).join("")}</tr></thead><tbody>${
        rest.map((r) => `<tr>${cells(r).map((c) => `<td>${inline(c)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`);
    } else if (/^\s*[-*]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) items.push(lines[i++].replace(/^\s*[-*]\s+/, ""));
      i--;
      out.push(`<ul>${items.map((t) => `<li>${inline(t)}</li>`).join("")}</ul>`);
    } else if (/^#{1,6}\s/.test(line)) {
      out.push(`<h4>${inline(line.replace(/^#+\s*/, ""))}</h4>`);
    } else if (line.trim()) {
      out.push(`<p>${inline(line)}</p>`);
    }
  }
  return out.join("");
}

function renderSuggestions() {
  for (const [short, full] of SUGGESTED) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = short;
    b.addEventListener("click", () => { $("chat-input").value = full; $("chat-input").focus(); });
    $("suggestions").append(b);
  }
}

// ---------- 채팅 크기 조절 ----------
// 왼쪽 끝을 끌면 너비, 아래 끝을 끌면 높이가 바뀐다. 화살표 키로도 조절, 두 번 누르면 원래 크기
const CHAT_W = "openfab.chat.w", CHAT_H = "openfab.chat.h";
const chatLimits = {
  w: () => [320, Math.max(320, Math.min(760, window.innerWidth - 480))],
  h: () => [480, Math.max(480, window.innerHeight - 96)], // 480px 아래로 줄이면 입력창이 상자 밖으로 밀림
};
const clamp = (v, [lo, hi]) => Math.max(lo, Math.min(hi, v));

function setChatSize(kind, value) {
  const chat = $("chat");
  const prop = kind === "w" ? "--chat-w" : "--chat-h";
  if (value === null) {
    chat.style.removeProperty(prop);
    store.set(kind === "w" ? CHAT_W : CHAT_H, "");
    return;
  }
  const v = Math.round(clamp(value, chatLimits[kind]()));
  chat.style.setProperty(prop, `${v}px`);
  store.set(kind === "w" ? CHAT_W : CHAT_H, String(v));
  positionPop();
}

function bindChatResize() {
  for (const [id, kind] of [["chat-resize-x", "w"], ["chat-resize-y", "h"]]) {
    const handle = $(id);
    handle.addEventListener("pointerdown", (down) => {
      if (down.button !== 0) return;
      down.preventDefault();
      const rect = $("chat").getBoundingClientRect();
      const start = kind === "w" ? rect.width : rect.height;
      const origin = kind === "w" ? down.clientX : down.clientY;
      handle.setPointerCapture(down.pointerId);
      document.body.classList.add("resizing");
      const move = (ev) => {
        const delta = (kind === "w" ? ev.clientX : ev.clientY) - origin;
        setChatSize(kind, kind === "w" ? start - delta : start + delta); // 왼쪽으로 끌면 넓어짐
      };
      const up = () => {
        handle.removeEventListener("pointermove", move);
        handle.removeEventListener("pointerup", up);
        document.body.classList.remove("resizing");
      };
      handle.addEventListener("pointermove", move);
      handle.addEventListener("pointerup", up);
    });
    handle.addEventListener("dblclick", () => setChatSize(kind, null));
    handle.addEventListener("keydown", (e) => {
      const rect = $("chat").getBoundingClientRect();
      const step = e.shiftKey ? 96 : 24;
      const map = kind === "w"
        ? { ArrowLeft: rect.width + step, ArrowRight: rect.width - step }
        : { ArrowDown: rect.height + step, ArrowUp: rect.height - step };
      if (e.key in map) { e.preventDefault(); setChatSize(kind, map[e.key]); }
      if (e.key === "Home") { e.preventDefault(); setChatSize(kind, null); }
    });
  }
  const w = parseInt(store.get(CHAT_W) || "", 10), h = parseInt(store.get(CHAT_H) || "", 10);
  if (w) setChatSize("w", w);
  if (h) setChatSize("h", h);
}

// ---------- 불러오기, 저장 ----------
async function loadPresets(selectName) {
  const names = await api("/api/presets");
  const sel = $("preset-select");
  sel.replaceChildren(...names.map((n) => Object.assign(document.createElement("option"), { value: n, textContent: n })));
  if (selectName && names.includes(selectName)) sel.value = selectName;
}

async function openPreset(name) {
  state.factory = await api(`/api/presets/${name}`);
  state.factory.randomness ||= {};
  state.selected = null;
  renderGlobals();
  changed();
}

async function savePreset() {
  const name = $("save-name").value.trim();
  if (!name) { alert("저장할 이름 필요(영문, 숫자, 밑줄, 하이픈)"); return; }
  try {
    const res = await api("/api/presets", { name, factory: state.factory });
    await loadPresets(res.name);
    alert(`configs/${res.name}.yaml로 저장됨`);
  } catch (e) { alert(e.message); }
}

// ---------- 시작 ----------
function render() {
  renderCanvas();
  renderProps();
  renderReleaseHint();
}

async function init() {
  renderPalette();
  renderSuggestions();
  bindGlobals();
  $("btn-run").addEventListener("click", runSimulation);
  $("btn-play").addEventListener("click", togglePlay);
  $("time-slider").addEventListener("input", (e) => { if (state.playing) togglePlay(); setTime(parseFloat(e.target.value)); });
  $("btn-load").addEventListener("click", () => openPreset($("preset-select").value));
  $("btn-save").addEventListener("click", savePreset);
  $("model-select").addEventListener("change", (e) => store.set(MODEL_KEY, e.target.value));
  $("props-close").addEventListener("click", closePop);
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("props-pop").hidden) closePop(); });
  document.addEventListener("pointerdown", (e) => {
    // 창 밖(다른 공정 상자 제외)을 누르면 닫기
    if (!$("props-pop").hidden && !e.target.closest("#props-pop, #canvas .station")) closePop();
  });
  window.addEventListener("resize", positionPop);
  $("canvas-wrap").addEventListener("scroll", positionPop);
  bindChatResize();
  $("chat-form").addEventListener("submit", (e) => { e.preventDefault(); sendQuestion($("chat-input").value); });
  $("chat-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); $("chat-form").requestSubmit(); }
  });

  await Promise.all([loadPresets("factory"), loadStatus()]);
  let saved = null;
  try { saved = JSON.parse(store.get(STORAGE_KEY) || "null"); } catch (e) { saved = null; }
  if (saved && Array.isArray(saved.processes)) {
    state.factory = saved;
    state.factory.randomness ||= {};
    renderGlobals();
    changed();
  } else {
    await openPreset("factory");
  }
}

init().catch((e) => { $("validity").className = "status bad"; $("validity").textContent = e.message; });
