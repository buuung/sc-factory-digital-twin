"""결과 그래프(charts.js)와 실행 비교·조건 적용(compare.js)의 계산 함수를 Node로 확인한다."""

import json
import shutil
import subprocess
from pathlib import Path

import pytest
import yaml

pytest.importorskip("fastapi")
from fastapi.testclient import TestClient  # noqa: E402

from openfab.gui.app import create_app  # noqa: E402

STATIC = Path("src/openfab/gui/static").resolve()
pytestmark = pytest.mark.skipif(shutil.which("node") is None, reason="Node가 없음")


def run_js(expression, data=None, module="charts.js"):
    code = (
        f"const c = require({json.dumps(str(STATIC / module))});"
        "const data = JSON.parse(require('fs').readFileSync(0, 'utf8'));"
        f"console.log(JSON.stringify({expression}));"
    )
    out = subprocess.run(
        ["node", "-e", code], input=json.dumps(data), capture_output=True, text=True, encoding="utf-8", check=True
    )
    return json.loads(out.stdout)


def test_time_breakdown_adds_up_to_cycle_time(tmp_path):
    with open("configs/factory.yaml", encoding="utf-8") as f:
        factory = yaml.safe_load(f)
    factory["release"].update(lots=40, interval=15)
    res = TestClient(create_app("configs", tmp_path)).post("/api/simulate", json={"factory": factory}).json()

    rows = run_js("c.timeBreakdown(data)", res)
    assert [r["name"] for r in rows] == [p["name"] for p in factory["processes"]]
    total = sum(r["wait"] + r["work"] for r in rows)
    assert total == pytest.approx(res["summary"]["avg_cycle_time"], abs=0.05)


def test_queue_steps_keep_only_the_final_value_at_each_time():
    # 들어오자마자 시작한 Lot(0→1→0)은 대기로 그리지 않는다
    assert run_js("c.queueSteps(data)", [[0, 1], [0, 0], [5, 1], [8, 2], [8, 1]]) == [[0, 0], [5, 1], [8, 1]]
    assert run_js("c.queueSteps(undefined)") == [[0, 0]]


def test_ticks_are_round_and_stay_in_range():
    assert run_js("c.niceTicks(4909, 6)") == [0, 1000, 2000, 3000, 4000]
    assert run_js("c.niceTicks(3, 2, true)") == [0, 2]
    assert run_js("c.niceTicks(1, 2, true)") == [0, 1]
    assert run_js("c.niceTicks(0, 6)") == [0]


def factory(**photo):
    return {
        "processes": [{"name": "photo", "machines": 1, "process_time": 21, **photo}, {"name": "etch", "machines": 2, "process_time": 35}],
        "release": {"lots": 20, "interval": 24},
        "randomness": {"process_time": "fixed"},
    }


def test_changes_lists_what_differs_between_two_runs():
    after = factory(machines=2)
    after["processes"][1]["name"] = "cmp"
    after["release"]["interval"] = 15
    data = [{"factory": factory(), "seed": 1}, {"factory": after, "seed": 2}]
    assert run_js("c.changes(data[0], data[1], (n) => n)", data, "compare.js") == [
        "cmp 공정 추가", "etch 공정 삭제", "photo 장비 1대 → 2대", "투입 간격 24분 → 15분", "seed 1 → 2",
    ]
    assert run_js("c.changes(data[0], data[0], (n) => n)", data, "compare.js") == []


def test_apply_condition_changes_a_copy_and_rejects_missing_process():
    condition = {"processes.photo.machines": 3, "release.interval": 15, "randomness.arrival": "exponential"}
    before, after = run_js("[data[0], c.applyCondition(data[0], data[1])]", [factory(), condition], "compare.js")
    assert before == factory()
    assert after["processes"][0]["machines"] == 3 and after["release"] == {"lots": 20, "interval": 15}
    assert after["randomness"] == {"process_time": "fixed", "arrival": "exponential"}
    missing = "(() => { try { c.applyCondition(data, {'processes.cmp.machines': 2}); } catch (e) { return e.message; } })()"
    assert "cmp" in run_js(missing, factory(), "compare.js")


def test_busy_share_is_the_busy_fraction_of_each_bin():
    assert run_js("c.busyShare(data, 0, 40, 4)", [[0, 10], [10, 15], [25, 40]]) == [1, 0.5, 0.5, 1]
    assert run_js("c.busyShare(data, 20, 40, 2)", [[0, 25], [38, 90]]) == [0.5, 0.2]


@pytest.mark.parametrize(
    "summary, expected",
    [
        ({"limited_by": "inspection", "bottleneck": "etch"}, "inspection"),
        ({"limited_by": "release", "bottleneck": "photo"}, "photo"),  # 투입이 모자라면 가장 바쁜 공정
    ],
)
def test_bottleneck_is_the_process_that_limits_throughput(summary, expected):
    assert run_js("c.bottleneckOf(data)", {"summary": summary}) == expected
