// 실행 결과 그래프 3개. 서버가 재생용으로 보낸 기록을 그대로 그린다.
// 색의 뜻은 세 그래프에서 같다: sky = 처리, ink = 대기.
"use strict";

const Charts = (() => {
  // ---------- 계산 (화면 없이도 돌아가며 tests/test_charts.py가 검사) ----------

  // 공정별 평균 대기와 평균 처리 시간(분). 모두 더하면 평균 사이클타임
  function timeBreakdown(sim) {
    const sums = {};
    for (const [proc, , start, end] of sim.busy) {
      const s = (sums[proc] ||= { total: 0, n: 0 });
      s.total += end - start;
      s.n += 1;
    }
    return Object.entries(sim.processes).map(([name, p]) => ({
      name, wait: p.avg_wait, work: sums[name] ? sums[name].total / sums[name].n : 0,
    }));
  }

  // 누적 대기 수 [[시각, 대기 수], ...]에서 같은 시각은 마지막 값만 남긴다
  function queueSteps(list) {
    const steps = [[0, 0]];
    for (const [t, n] of list || []) {
      if (steps[steps.length - 1][0] === t) steps[steps.length - 1][1] = n;
      else steps.push([t, n]);
    }
    return steps;
  }

  // 0부터 max까지 1·2·5 단위의 눈금. 간격이 count개를 넘지 않는다
  // 그 실행의 병목: 생산량을 막는 공정. 투입이 모자란 실행이면 가동률이 가장 높은 공정
  function bottleneckOf(sim) {
    const s = sim.summary;
    return s.limited_by && s.limited_by !== "release" ? s.limited_by : s.bottleneck;
  }

  function niceTicks(max, count, integer = false) {
    if (!(max > 0)) return [0];
    const raw = max / count;
    const base = 10 ** Math.floor(Math.log10(raw));
    let step = [1, 2, 5, 10].map((m) => m * base).find((s) => s >= raw * (1 - 1e-9));
    if (integer) step = Math.max(1, Math.round(step));
    return Array.from({ length: Math.floor(max / step + 1e-9) + 1 }, (_, i) => i * step);
  }

  // from~to를 bins칸으로 나눠 칸마다 처리 중이던 비율(0~1). list는 겹치지 않는 [시작, 끝]들
  function busyShare(list, from, to, bins) {
    const size = (to - from) / bins, out = new Array(bins).fill(0);
    if (!(size > 0)) return out;
    for (const [s, e] of list) {
      const first = Math.max(0, Math.floor((s - from) / size)), end = Math.min(bins - 1, Math.floor((e - from) / size));
      for (let i = first; i <= end; i++) out[i] += Math.max(0, Math.min(e, from + (i + 1) * size) - Math.max(s, from + i * size)) / size;
    }
    return out.map((v) => Math.min(1, v));
  }

  // ---------- 그리기 ----------
  const NS = "http://www.w3.org/2000/svg";
  const LEFT = 112, AXIS = 28; // 이름 자리, 시간축 자리(px). 두 시간 그래프가 같이 쓴다
  let RIGHT = 72; // 오른쪽 값 자리. 비교할 때는 이전 값까지 쓰도록 넓힌다
  const MAX_MACHINES = 8; // 흐름도와 같은 상한
  let view = null; // { sim, prev, label, onSeek, time }. prev는 비교할 이전 실행(없으면 null)
  let span = 1; // 시간축 길이(분). 비교할 때는 둘 중 긴 쪽
  let heads = []; // 재생 시점 세로선
  let toX = () => LEFT;

  const minutes = (t) => `${Math.round(t).toLocaleString("ko-KR")}분`;
  const fixed = (t) => `${t.toFixed(1)}분`;

  function node(tag, attrs = {}, text) {
    const n = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    if (text !== undefined) n.textContent = text;
    return n;
  }

  function surface(id, height, title) {
    const box = document.getElementById(id);
    const width = Math.max(320, box.clientWidth);
    const svg = node("svg", { width, height, viewBox: `0 0 ${width} ${height}`, role: "img", "aria-label": title });
    box.replaceChildren(svg);
    return { svg, width };
  }

  let ruler = null;
  function fit(text, room, font = "14px") {
    ruler ||= document.createElement("canvas").getContext("2d");
    ruler.font = `${font} Pretendard, 'Malgun Gothic', sans-serif`;
    if (ruler.measureText(text).width <= room) return text;
    while (text && ruler.measureText(`${text}…`).width > room) text = text.slice(0, -1);
    return `${text}…`;
  }

  function rowName(svg, name, y, suffix = "") {
    const full = view.label(name);
    const t = node("text", { class: nameClass(name), x: 0, y, "dominant-baseline": "central" }, fit(full, LEFT - 16 - (suffix ? 20 : 0)) + suffix);
    t.append(node("title", {}, full + suffix));
    svg.append(t);
  }

  // 값 안내 상자. rows는 [[값, 이름], ...]
  function tip(event, title, rows) {
    const box = document.getElementById("chart-tip");
    const head = document.createElement("div");
    head.textContent = title;
    box.replaceChildren(head, ...rows.map(([value, name]) => {
      const row = document.createElement("div");
      const strong = document.createElement("b");
      strong.textContent = value;
      row.append(strong, ` ${name}`);
      return row;
    }));
    box.hidden = false;
    const at = event.clientX === undefined || event.type === "focus" ? event.target.getBoundingClientRect() : null;
    const x = at ? at.left + 24 : event.clientX, y = at ? at.bottom : event.clientY;
    const left = x + 16 + box.offsetWidth > window.innerWidth ? x - 16 - box.offsetWidth : x + 16;
    const top = y + 16 + box.offsetHeight > window.innerHeight ? y - 16 - box.offsetHeight : y + 16;
    box.style.left = `${Math.max(0, left)}px`;
    box.style.top = `${Math.max(0, top)}px`;
  }
  function hideTip() { document.getElementById("chart-tip").hidden = true; }

  const nameClass = (name) => (name === bottleneckOf(view.sim) ? "c-name c-bn" : "c-name");

  // 공정마다 세로 막대 하나: 아래가 처리, 위가 대기. 비교할 때는 왼쪽에 이전 실행을 옅게 세운다
  function drawBreakdown() {
    const rows = timeBreakdown(view.sim);
    const before = Object.fromEntries((view.prev ? timeBreakdown(view.prev) : []).map((r) => [r.name, r]));
    const TOP = 22, PLOT = 150, AXIS_W = 52, base = TOP + PLOT;
    const { svg, width } = surface("chart-breakdown", base + 26, "공정별 평균 대기 시간과 처리 시간");
    const max = Math.max(...[...rows, ...rows.map((r) => before[r.name]).filter(Boolean)].map((r) => r.wait + r.work)) || 1;
    const scale = PLOT / max;
    for (const t of niceTicks(max, 4)) {
      const y = base - t * scale;
      svg.append(node("line", { class: "c-grid", x1: AXIS_W, x2: width, y1: y, y2: y }));
      svg.append(node("text", { class: "c-axis", x: AXIS_W - 8, y, "text-anchor": "end", "dominant-baseline": "central" }, t.toLocaleString("ko-KR")));
    }
    const band = (width - AXIS_W) / rows.length;
    const full = Math.min(96, band * 0.72);
    rows.forEach((r, i) => {
      const old = before[r.name];
      const left = AXIS_W + i * band, mid = left + band / 2;
      const w = old ? full * 0.62 : full, x = mid + full / 2 - w;
      const g = node("g", { class: "c-bar", tabindex: 0, role: "img", "aria-label": `${view.label(r.name)} 대기 ${fixed(r.wait)}, 처리 ${fixed(r.work)}${old ? `, 이전 대기 ${fixed(old.wait)}, 이전 처리 ${fixed(old.work)}` : ""}` });
      g.append(node("rect", { class: "c-hit", x: left, y: 0, width: band, height: base + 26 }));
      const column = (v, cx, cw, cls) => {
        const work = v.work * scale, wait = v.wait * scale;
        const gap = wait >= 3 && work >= 1 ? 2 : 0; // 두 칸 사이 바탕색 틈
        g.append(node("rect", { class: `c-work${cls}`, x: cx, y: base - work, width: cw, height: work }));
        if (wait >= 1) g.append(node("rect", { class: `c-wait${cls}`, x: cx, y: base - work - wait, width: cw, height: wait - gap }));
      };
      if (old) column(old, mid - full / 2, full - w - 2, " c-prev");
      column(r, x, w, "");
      g.append(node("text", { class: "c-value", x: x + w / 2, y: base - (r.wait + r.work) * scale - 8, "text-anchor": "middle" }, minutes(r.wait + r.work)));
      const name = node("text", { class: nameClass(r.name), x: mid, y: base + 18, "text-anchor": "middle" }, fit(view.label(r.name), band - 8));
      name.append(node("title", {}, view.label(r.name)));
      g.append(name);
      const show = (e) => tip(e, view.label(r.name), [
        [fixed(r.wait), "평균 대기"], [fixed(r.work), "평균 처리"],
        ...(old ? [[fixed(old.wait), "이전 평균 대기"], [fixed(old.work), "이전 평균 처리"]] : []),
      ]);
      g.addEventListener("pointermove", show);
      g.addEventListener("focus", show);
      g.addEventListener("pointerleave", hideTip);
      g.addEventListener("blur", hideTip);
      svg.append(g);
    });
  }

  // 시간축, 재생 시점 선, 누르고 끌어서 이동. describe(시각, y)는 안내 상자 내용을 돌려준다
  function timeLayer(svg, width, bottom, describe) {
    for (const t of niceTicks(span, Math.max(2, Math.floor((width - LEFT - RIGHT) / 110)))) {
      svg.append(node("text", { class: "c-axis", x: toX(t), y: bottom + 20, "text-anchor": "middle" }, minutes(t)));
    }
    const hover = node("line", { class: "c-hover", y1: 0, y2: bottom, visibility: "hidden" });
    const head = node("line", { class: "c-head", y1: 0, y2: bottom });
    heads.push(head);
    const hit = node("rect", { class: "c-hit c-seek", x: LEFT, y: 0, width: width - LEFT - RIGHT, height: bottom });
    svg.append(hover, head, hit);

    const at = (e) => {
      const r = hit.getBoundingClientRect();
      return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * span;
    };
    hit.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      hit.setPointerCapture(e.pointerId);
      view.onSeek(Math.min(at(e), view.sim.makespan));
    });
    hit.addEventListener("pointermove", (e) => {
      const t = at(e);
      if (hit.hasPointerCapture(e.pointerId)) view.onSeek(Math.min(t, view.sim.makespan));
      hover.setAttribute("x1", toX(t));
      hover.setAttribute("x2", toX(t));
      hover.setAttribute("visibility", "visible");
      const info = describe(t, e.clientY - hit.getBoundingClientRect().top);
      if (info) tip(e, info.title, info.rows); else hideTip();
    });
    hit.addEventListener("pointerleave", () => { hover.setAttribute("visibility", "hidden"); hideTip(); });
  }

  function last(list, t) {
    let lo = 0, hi = list.length - 1, ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (list[mid][0] <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return ans;
  }

  function drawQueue() {
    const names = Object.keys(view.sim.processes);
    const series = names.map((name) => queueSteps(view.sim.queueIndex[name]));
    const peaks = series.map((s) => s.reduce((m, [, n]) => Math.max(m, n), 0));
    const old = names.map((name) => (view.prev?.processes[name] ? queueSteps(view.prev.queueIndex[name]) : null));
    const oldPeaks = old.map((s) => (s ? s.reduce((m, [, n]) => Math.max(m, n), 0) : null));
    const top = Math.max(1, ...peaks, ...oldPeaks.filter((n) => n !== null));
    const ROW = 46, PLOT = 30, bottom = names.length * ROW;
    const { svg, width } = surface("chart-queue", bottom + AXIS, "시간에 따른 공정별 대기 Lot 수");
    band = node("rect", { class: "c-band", y: 0, height: bottom });
    svg.append(band);
    names.forEach((name, i) => {
      const base = (i + 1) * ROW - 6;
      const y = (n) => base - (n / top) * PLOT;
      for (const n of [0, top]) {
        svg.append(node("line", { class: "c-grid", x1: LEFT, x2: width - RIGHT, y1: y(n), y2: y(n) }));
        svg.append(node("text", { class: "c-axis", x: LEFT - 8, y: y(n), "text-anchor": "end", "dominant-baseline": "central" }, n));
      }
      const line = (steps, end) => `M${toX(0)},${y(0)}${steps.map(([t, n]) => `H${toX(t).toFixed(1)}V${y(n).toFixed(1)}`).join("")}H${toX(end).toFixed(1)}`;
      const d = line(series[i], view.sim.makespan);
      svg.append(node("path", { class: "c-area", d: `${d}V${base}H${toX(0)}Z` }));
      if (old[i]) svg.append(node("path", { class: "c-line-prev", d: line(old[i], view.prev.makespan) }));
      svg.append(node("path", { class: "c-line", d }));
      const full = view.label(name);
      const t = node("text", { class: nameClass(name), x: 0, y: base - PLOT / 2, "dominant-baseline": "central" }, fit(full, LEFT - 44));
      t.append(node("title", {}, full));
      svg.append(t);
      svg.append(node("text", { class: "c-value", x: width - RIGHT + 8, y: base - PLOT / 2, "dominant-baseline": "central" }, `최대 ${peaks[i]}${was(oldPeaks[i])}`));
    });
    timeLayer(svg, width, bottom, (t) => ({
      title: minutes(t),
      rows: names.map((name, i) => [`${series[i][last(series[i], t)][1]}개`, `${view.label(name)}${old[i] ? ` (이전 ${old[i][last(old[i], t)][1]}개)` : ""}`]),
    }));
  }

  const usage = (sim, name, machine) =>
    (sim.busyIndex[name]?.[machine] || []).reduce((sum, [s, e]) => sum + e - s, 0) / (sim.makespan || 1);
  // 오른쪽 값 뒤에 붙는 이전 값. 좁은 화면에서는 자리가 없어 뺀다
  const was = (value) => (value === null || RIGHT < 100 ? "" : ` (이전 ${value})`);

  // ---------- 장비별 가동 구간: 시간의 일부만 크게 본다 ----------
  const MIN_RANGE = 60, FIRST_RANGE = 480; // 가장 크게 확대한 범위, 처음 보여 줄 범위(분)
  let range = { from: 0, size: FIRST_RANGE }; // 보이는 구간
  let wanted = FIRST_RANGE; // 사람이 고른 범위. 짧은 실행 뒤에 긴 실행을 해도 이 범위로 돌아온다
  let gantt = null; // { rows, width, height, plot, axis, head }
  let band = null; // 위 그래프에서 보이는 구간을 나타내는 띠

  const ganttX = (t) => LEFT + ((t - range.from) / range.size) * (gantt.width - LEFT - RIGHT);

  // 보이는 구간을 바꾼다. 전체 시간을 벗어나지 않게 맞춘다
  function setRange(from, size) {
    size = Math.max(Math.min(MIN_RANGE, span), Math.min(span, size));
    range = { from: Math.max(0, Math.min(span - size, from)), size };
    paintMachines();
  }
  // at 시각을 제자리에 둔 채 범위를 factor배로
  function zoom(factor, at = range.from + range.size / 2) {
    const size = Math.max(Math.min(MIN_RANGE, span), Math.min(span, range.size * factor));
    wanted = size >= span ? Infinity : size;
    setRange(at - ((at - range.from) / range.size) * size, size);
  }

  function drawMachines() {
    const ROW = 18, BAR = 12, GROUP = 6;
    const rows = [];
    let y = 0;
    for (const [name, p] of Object.entries(view.sim.processes)) {
      const shown = Math.min(p.machines, MAX_MACHINES);
      for (let m = 0; m < shown; m++, y += ROW) rows.push({ name, machine: m, y, top: y + (ROW - BAR) / 2, list: view.sim.busyIndex[name]?.[m] || [] });
      if (p.machines > shown) { rows.push({ name, rest: p.machines - shown, y }); y += ROW; }
      y += GROUP;
    }
    const { svg, width } = surface("chart-machines", y + AXIS, "장비별 처리 중인 구간");
    for (const r of rows) {
      const mid = r.y + ROW / 2;
      if (r.rest) {
        svg.append(node("text", { class: "c-axis", x: 0, y: mid, "dominant-baseline": "central" }, `외 ${r.rest}대`));
        continue;
      }
      rowName(svg, r.name, mid, ` ${r.machine + 1}`);
      svg.append(node("line", { class: "c-grid", x1: LEFT, x2: width - RIGHT, y1: mid, y2: mid }));
      const used = usage(view.sim, r.name, r.machine);
      const usedBefore = r.machine < (view.prev?.processes[r.name]?.machines || 0) ? `${Math.round(usage(view.prev, r.name, r.machine) * 100)}%` : null;
      svg.append(node("text", { class: "c-value", x: width - RIGHT + 8, y: mid, "dominant-baseline": "central" }, `${Math.round(used * 100)}%${was(usedBefore)}`));
    }
    const plot = node("g"), axis = node("g");
    const hover = node("line", { class: "c-hover", y1: 0, y2: y, visibility: "hidden" });
    const head = node("line", { class: "c-head", y1: 0, y2: y });
    const hit = node("rect", { class: "c-hit c-pan", x: LEFT, y: 0, width: width - LEFT - RIGHT, height: y });
    svg.append(plot, axis, hover, head, hit);
    gantt = { rows, width, height: y, bar: BAR, plot, axis, head };
    bindMachines(hit, hover, ROW);
  }

  // 끌면 좌우 이동, 누르면 그 시점으로 이동, Ctrl+휠은 커서 위치를 중심으로 확대, Shift+휠이나 가로 휠은 이동
  function bindMachines(hit, hover, ROW) {
    const at = (e) => {
      const r = hit.getBoundingClientRect();
      return range.from + Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * range.size;
    };
    let drag = null;
    hit.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      hit.setPointerCapture(e.pointerId);
      drag = { x: e.clientX, from: range.from, moved: false };
    });
    hit.addEventListener("pointermove", (e) => {
      if (drag && (drag.moved || Math.abs(e.clientX - drag.x) > 4)) {
        drag.moved = true;
        hideTip();
        hover.setAttribute("visibility", "hidden");
        setRange(drag.from - ((e.clientX - drag.x) / hit.getBoundingClientRect().width) * range.size, range.size);
        return;
      }
      const t = at(e), py = e.clientY - hit.getBoundingClientRect().top;
      hover.setAttribute("x1", ganttX(t));
      hover.setAttribute("x2", ganttX(t));
      hover.setAttribute("visibility", "visible");
      const r = gantt.rows.find((q) => !q.rest && py >= q.y && py < q.y + ROW);
      if (!r) { hideTip(); return; }
      const i = last(r.list, t), busy = i >= 0 && t < r.list[i][1];
      tip(e, `${view.label(r.name)} ${r.machine + 1}, ${minutes(t)}`,
        [busy ? ["처리 중", `${minutes(r.list[i][0])}부터 ${minutes(r.list[i][1])}까지`] : ["쉬는 중", ""]]);
    });
    hit.addEventListener("pointerup", (e) => {
      if (drag && !drag.moved) view.onSeek(Math.min(at(e), view.sim.makespan));
      drag = null;
    });
    hit.addEventListener("pointercancel", () => { drag = null; });
    hit.addEventListener("pointerleave", () => { hover.setAttribute("visibility", "hidden"); hideTip(); });
    hit.addEventListener("wheel", (e) => {
      const side = e.deltaX || (e.shiftKey ? e.deltaY : 0);
      if (e.ctrlKey || e.metaKey) zoom(e.deltaY > 0 ? 1.25 : 0.8, at(e));
      else if (side) setRange(range.from + Math.sign(side) * range.size * 0.1, range.size);
      else return; // 그냥 휠은 페이지 스크롤
      e.preventDefault();
      hideTip();
    }, { passive: false });
  }

  function paintMachines() {
    if (!gantt) return;
    const { rows, width, height, bar, plot, axis, head } = gantt;
    const room = width - LEFT - RIGHT, to = range.from + range.size;
    // 처리 한 칸이 평균 8px보다 가늘면 줄무늬로 보이므로, 그래프 전체를 구간별 바쁜 비율(진하기)로 그린다
    const blocks = rows.flatMap((r) => r.list || []).map(([s, e]) => e - s).filter((d) => d > 0);
    const average = blocks.reduce((sum, d) => sum + d, 0) / (blocks.length || 1);
    const shaded = blocks.length > 0 && (average / range.size) * room < 8;
    plot.replaceChildren();
    for (const r of rows) {
      if (r.rest || !r.list.length) continue;
      if (!shaded) {
        const d = r.list.filter(([s, e]) => e > range.from && s < to).map(([s, e]) =>
          `M${ganttX(Math.max(s, range.from)).toFixed(1)},${r.top}H${ganttX(Math.min(e, to)).toFixed(1)}v${bar}H${ganttX(Math.max(s, range.from)).toFixed(1)}Z`).join("");
        plot.append(node("path", { class: "c-work c-block", d }));
      } else {
        const bins = Math.max(1, Math.floor(room / 8));
        busyShare(r.list, range.from, to, bins).forEach((share, i) => {
          const x = Math.round(LEFT + (i * room) / bins), end = Math.round(LEFT + ((i + 1) * room) / bins); // 칸 사이에 틈이 안 보이게
          if (share > 0.005) plot.append(node("rect", { class: "c-work c-bin", x, y: r.top, width: end - x, height: bar, opacity: share.toFixed(2) }));
        });
      }
    }
    document.getElementById("machines-key").textContent = shaded ? "처리 중(진할수록 바쁨)" : "처리 중";
    axis.replaceChildren();
    const step = niceTicks(range.size, Math.max(2, Math.floor(room / 110)))[1] || range.size || 1;
    for (let t = Math.ceil(range.from / step) * step; t <= to + 1e-6; t += step) {
      axis.append(node("text", { class: "c-axis", x: ganttX(t), y: height + 20, "text-anchor": "middle" }, minutes(t)));
    }
    const inside = view.time >= range.from && view.time <= to;
    head.setAttribute("visibility", inside ? "visible" : "hidden");
    head.setAttribute("x1", ganttX(view.time));
    head.setAttribute("x2", ganttX(view.time));

    const whole = range.size >= span;
    band.setAttribute("x", toX(range.from));
    band.setAttribute("width", Math.max(2, toX(to) - toX(range.from)));
    band.setAttribute("visibility", whole ? "hidden" : "visible");
    const slider = document.getElementById("range-slider");
    slider.max = Math.max(0, span - range.size);
    slider.value = range.from;
    slider.disabled = whole;
    document.getElementById("range-label").textContent = `${minutes(range.from)}부터 ${minutes(to)}까지`;
    document.getElementById("zoom-in").disabled = range.size <= Math.min(MIN_RANGE, span);
    document.getElementById("zoom-out").disabled = document.getElementById("zoom-all").disabled = whole;
  }

  function bindRangeControls() {
    document.getElementById("zoom-in").addEventListener("click", () => zoom(0.5));
    document.getElementById("zoom-out").addEventListener("click", () => zoom(2));
    document.getElementById("zoom-all").addEventListener("click", () => { wanted = Infinity; setRange(0, span); });
    document.getElementById("range-slider").addEventListener("input", (e) => setRange(Number(e.target.value), range.size));
  }

  function draw() {
    if (!view) return;
    hideTip();
    heads = [];
    const width = Math.max(320, document.getElementById("chart-queue").clientWidth);
    RIGHT = view.prev && width >= 560 ? 136 : 72;
    span = Math.max(view.sim.makespan, view.prev?.makespan || 0);
    const perMinute = span > 0 ? (width - LEFT - RIGHT) / span : 0;
    toX = (t) => LEFT + t * perMinute;
    drawBreakdown();
    drawQueue();
    drawMachines();
    setRange(range.from, wanted);
    moveHeads();
  }

  // sim은 app.js의 indexSim 결과, label은 공정 이름 표시, onSeek(분)은 재생 시점 이동
  function render(sim, { label, onSeek, prev = null, time = 0 }) {
    const first = !view;
    view = { sim, prev, label, onSeek, time };
    draw();
    setTime(time);
    if (first) {
      bindRangeControls();
      let width = 0;
      new ResizeObserver(([entry]) => {
        const w = Math.round(entry.contentRect.width);
        if (w && w !== width) { width = w; draw(); }
      }).observe(document.getElementById("chart-queue"));
    }
  }

  function moveHeads() {
    for (const h of heads) { h.setAttribute("x1", toX(view.time)); h.setAttribute("x2", toX(view.time)); }
  }

  function setTime(t) {
    if (!view) return;
    view.time = t;
    moveHeads();
    // 재생 시점이 보이는 구간을 벗어나면 따라간다. 이어서 넘어가면 다음 쪽으로, 멀리 뛰면 가운데로
    const to = range.from + range.size;
    if (t >= range.from && t <= to) paintMachines();
    else if (t > to && t - to < range.size / 2) setRange(t - range.size * 0.02, range.size);
    else setRange(t - range.size / 2, range.size);
  }

  return { render, setTime, fit, timeBreakdown, queueSteps, niceTicks, busyShare, bottleneckOf };
})();

if (typeof module !== "undefined") module.exports = Charts;
