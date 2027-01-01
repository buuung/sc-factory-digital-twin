// 공장 설정 두 개의 차이를 글로 쓰고, 실험 조건을 공장 설정에 적용한다.
// 화면 없이도 돌아가는 함수만 두며 tests/test_charts.py가 검사한다.
"use strict";

const Compare = (() => {
  const DISTS = { fixed: "고정", exponential: "지수분포", triangular: "삼각분포" };
  // 키 이름은 하네스의 VARY_KEYS와 같다: [보여 줄 이름, 단위]
  const KEYS = {
    machines: ["장비", "대"], process_time: ["처리시간", "분"],
    "release.lots": ["Lot", "개"], "release.interval": ["투입 간격", "분"],
    "randomness.process_time": ["처리시간 분포", ""], "randomness.arrival": ["투입 간격 분포", ""],
  };

  function parts(key, label) {
    const [group, name, field] = key.split(".");
    if (group !== "processes") return KEYS[key] || [key, ""];
    const [text, unit] = KEYS[field] || [field, ""];
    return [`${label(name)} ${text}`, unit];
  }
  const show = (value, unit) => `${DISTS[value] || value}${unit}`;

  // {"processes.photo.machines": 2} → "포토 장비 2대"
  function describeCondition(condition, label) {
    const items = Object.entries(condition).map(([key, value]) => {
      const [name, unit] = parts(key, label);
      return `${name} ${show(value, unit)}`;
    });
    return items.length ? items.join(", ") : "설정 그대로";
  }

  function settings(run) {
    const f = run.factory, out = {};
    for (const p of f.processes) {
      out[`processes.${p.name}.machines`] = p.machines;
      out[`processes.${p.name}.process_time`] = p.process_time;
    }
    out["release.lots"] = f.release.lots;
    out["release.interval"] = f.release.interval;
    out["randomness.process_time"] = f.randomness?.process_time || "exponential";
    out["randomness.arrival"] = f.randomness?.arrival || "fixed";
    return out;
  }

  // 실행 기록 { factory, seed } 두 개에서 달라진 점. 예: ["포토 장비 1대 → 2대"]
  function changes(before, after, label) {
    const a = before.factory.processes, b = after.factory.processes;
    const has = (list, name) => list.some((p) => p.name === name);
    const out = [];
    for (const p of b) if (!has(a, p.name)) out.push(`${label(p.name)} 공정 추가`);
    for (const p of a) if (!has(b, p.name)) out.push(`${label(p.name)} 공정 삭제`);
    const order = (list, other) => list.filter((p) => has(other, p.name)).map((p) => p.name).join();
    if (order(a, b) !== order(b, a)) out.push("공정 순서 변경");
    const old = settings(before);
    for (const [key, value] of Object.entries(settings(after))) {
      if (!(key in old) || old[key] === value) continue;
      const [name, unit] = parts(key, label);
      out.push(`${name} ${show(old[key], unit)} → ${show(value, unit)}`);
    }
    for (const p of b) {
      const q = a.find((x) => x.name === p.name);
      if (q && JSON.stringify(q.time_range) !== JSON.stringify(p.time_range)) out.push(`${label(p.name)} 처리시간 모양 변경`);
    }
    if (before.seed !== after.seed) out.push(`seed ${before.seed} → ${after.seed}`);
    return out;
  }

  // 조건을 적용한 새 설정. 원래 설정은 바꾸지 않는다
  function applyCondition(factory, condition) {
    const next = JSON.parse(JSON.stringify(factory));
    for (const [key, value] of Object.entries(condition)) {
      const [group, name, field] = key.split(".");
      if (group === "processes") {
        const p = next.processes.find((x) => x.name === name);
        if (!p) throw new Error(`지금 공장에 없는 공정이라 적용할 수 없음: ${name}`);
        p[field] = value;
      } else {
        next[group] = { ...(next[group] || {}), [name]: value };
      }
    }
    return next;
  }

  return { describeCondition, changes, applyCondition };
})();

if (typeof module !== "undefined") module.exports = Compare;
