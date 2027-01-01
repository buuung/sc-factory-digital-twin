"""GUI 서버 API. 실제 API 대신 가짜 모델로 채팅·승인 흐름을 확인한다."""

import time
from types import SimpleNamespace

import pytest
import yaml

pytest.importorskip("fastapi")
from fastapi.testclient import TestClient  # noqa: E402

from openfab.gui.app import create_app, factory_id  # noqa: E402


@pytest.fixture
def base():
    with open("configs/factory.yaml", encoding="utf-8") as f:
        return yaml.safe_load(f)


def scripted_model_factory(*responses):
    def factory(base, model=None):
        factory.models.append(model)
        queue = list(responses)

        def model(messages):
            content, stop = queue.pop(0)
            return SimpleNamespace(content=content, stop_reason=stop)

        return model

    factory.models = []
    return factory


def text(value):
    return SimpleNamespace(type="text", text=value)


def tool_use(name, arguments):
    return SimpleNamespace(type="tool_use", name=name, input=arguments, id="call_1")


def client(tmp_path, model_factory=None):
    configs = tmp_path / "configs"
    configs.mkdir()
    (configs / "factory.yaml").write_text(open("configs/factory.yaml", encoding="utf-8").read(), encoding="utf-8")
    return TestClient(create_app(configs, tmp_path / "results", model_factory))


def wait_for(c, chat_id, status):
    for _ in range(200):
        chat = c.get(f"/api/chat/{chat_id}").json()
        if chat["status"] == status:
            return chat
        time.sleep(0.02)
    raise AssertionError(f"{status} 상태가 되지 않음: {chat}")


def test_index_and_static_files_are_served(tmp_path):
    c = client(tmp_path)
    assert "OpenFab" in c.get("/").text
    assert c.get("/app.js").status_code == 200


def test_validate_reports_theory_and_errors(tmp_path, base):
    c = client(tmp_path)
    res = c.post("/api/validate", json={"factory": base}).json()
    assert res["ok"] and res["theory"]["bottleneck"] == "photo" and res["theory"]["limited_by"] == "release"
    assert res["theory"]["capacity_per_hour"]["photo"] == pytest.approx(60 / 21)

    base["processes"][0]["machines"] = 0
    bad = c.post("/api/validate", json={"factory": base}).json()
    assert not bad["ok"] and "machines" in bad["error"]


def test_simulate_returns_playback_data(tmp_path, base):
    base["release"]["lots"] = 30
    res = client(tmp_path).post("/api/simulate", json={"factory": base, "seed": 2}).json()
    assert res["summary"]["completed_lots"] == 30
    assert set(res["processes"]) == {p["name"] for p in base["processes"]}
    assert sum(1 for b in res["busy"] if b[0] == "photo") == 30  # photo에서 30번 처리
    assert sum(d for _, d in res["wip"]) == 0  # 들어온 만큼 나갔다
    assert all(sum(d for _, p, d in res["queue"] if p == name) == 0 for name in res["processes"])


def test_presets_list_load_save_and_reject_bad_names(tmp_path, base):
    c = client(tmp_path)
    assert c.get("/api/presets").json() == ["factory"]
    assert c.get("/api/presets/factory").json()["release"]["interval"] == 24

    assert c.post("/api/presets", json={"name": "my_fab", "factory": base}).json() == {"name": "gui/my_fab"}
    assert (tmp_path / "configs" / "gui" / "my_fab.yaml").exists()
    assert c.get("/api/presets").json() == ["factory", "gui/my_fab"]

    assert c.post("/api/presets", json={"name": "../x", "factory": base}).status_code == 400
    assert c.get("/api/presets/..%2Fpyproject").status_code in (400, 404)


def test_chat_waits_for_approval_then_answers(tmp_path, base):
    base["release"]["lots"] = 20
    experiment = {"name": "photo2", "vary": {"processes.photo.machines": [1, 2]}, "seeds": [1], "reason": "비교"}
    c = client(tmp_path, scripted_model_factory(
        ([tool_use("run_experiment", experiment)], "tool_use"),
        ([text("판정: 답변\n병목은 photo입니다.")], "end_turn"),
    ))
    chat = c.post("/api/chat", json={"factory": base, "question": "병목은?"}).json()

    pending = wait_for(c, chat["id"], "awaiting_approval")
    assert "photo2" in pending["plan"]
    assert not (tmp_path / "results" / "gui" / factory_id(base) / "photo2").exists()  # 승인 전에는 실행 안 됨

    assert c.post(f"/api/chat/{chat['id']}/approve", json={"approved": True}).status_code == 200
    done = wait_for(c, chat["id"], "done")
    assert done["verdict"] == "answer" and done["tool_calls"][0]["result"]["status"] == "done"
    # 화면에서 골라 적용할 수 있게 조건은 원래 자료형으로, 대표 지표와 함께 온다
    conditions = done["tool_calls"][0]["result"]["experiments"][0]["conditions"]
    assert [x["condition"] for x in conditions] == [{"processes.photo.machines": 1}, {"processes.photo.machines": 2}]
    assert all(x["throughput_per_hour"] > 0 and x["avg_cycle_time"] > 0 for x in conditions)
    # 공장 설정마다 결과 폴더가 따로 생긴다
    assert (tmp_path / "results" / "gui" / factory_id(base) / "photo2" / "results.csv").exists()
    assert c.post(f"/api/chat/{chat['id']}/approve", json={"approved": True}).status_code == 409


def test_chat_rejection_is_passed_to_agent(tmp_path, base):
    experiment = {"name": "x", "vary": {"release.lots": [5]}, "reason": "r"}
    c = client(tmp_path, scripted_model_factory(
        ([tool_use("run_experiment", experiment)], "tool_use"),
        ([text("판정: 모른다\n실험이 거절되었습니다.")], "end_turn"),
    ))
    chat = c.post("/api/chat", json={"factory": base, "question": "?"}).json()
    wait_for(c, chat["id"], "awaiting_approval")
    c.post(f"/api/chat/{chat['id']}/approve", json={"approved": False})
    done = wait_for(c, chat["id"], "done")
    assert done["verdict"] == "unknown" and done["tool_calls"][0]["result"]["status"] == "rejected"


def test_chat_without_key_is_refused(tmp_path, base, monkeypatch):
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    monkeypatch.delenv("ANTHROPIC_AUTH_TOKEN", raising=False)
    c = client(tmp_path)
    assert c.get("/api/status").json()["agent_ready"] is False
    assert c.post("/api/chat", json={"factory": base, "question": "?"}).status_code == 400


def test_image_endpoint_only_serves_pngs_inside_results(tmp_path):
    c = client(tmp_path)
    (tmp_path / "results").mkdir(exist_ok=True)
    png = tmp_path / "results" / "a.png"
    png.write_bytes(b"\x89PNG\r\n")
    outside = tmp_path / "b.png"
    outside.write_bytes(b"\x89PNG\r\n")
    assert c.get("/api/image", params={"path": str(png)}).status_code == 200
    assert c.get("/api/image", params={"path": str(outside)}).status_code == 404


def test_model_choice_is_listed_validated_and_used(tmp_path, base, monkeypatch):
    monkeypatch.setenv("OPENFAB_AGENT_MODEL", "claude-opus-5")
    monkeypatch.setenv("OPENFAB_AGENT_MODELS", "claude-opus-5, claude-sonnet-5")
    factory = scripted_model_factory(([text("판정: 모른다\n데이터 없음")], "end_turn"))
    c = client(tmp_path, factory)
    status = c.get("/api/status").json()
    assert status["model"] == "claude-opus-5" and status["models"] == ["claude-opus-5", "claude-sonnet-5"]

    assert c.post("/api/chat", json={"factory": base, "question": "?", "model": "gpt-5"}).status_code == 400
    chat = c.post("/api/chat", json={"factory": base, "question": "?", "model": "claude-sonnet-5"}).json()
    done = wait_for(c, chat["id"], "done")
    assert done["model"] == "claude-sonnet-5" and factory.models == ["claude-sonnet-5"]


def test_static_files_are_revalidated(tmp_path):
    # 예전 app.js가 캐시에 남아 새 화면과 섞이지 않게
    assert client(tmp_path).get("/app.js").headers["cache-control"] == "no-cache"


def test_chat_compares_saved_factories_by_short_name(tmp_path, base):
    base["release"]["lots"] = 20
    call = {"names": ["factory", "etch_4"], "seeds": [1, 2], "reason": "비교"}
    c = client(tmp_path, scripted_model_factory(
        ([tool_use("compare_factories", call)], "tool_use"),
        ([text("판정: 답변\n비교했습니다.")], "end_turn"),
    ))
    better = yaml.safe_load(yaml.safe_dump(base))
    better["processes"][0]["machines"] = 2
    c.post("/api/presets", json={"name": "etch_4", "factory": better})
    (tmp_path / "configs" / "gui" / "broken.yaml").write_text("processes: [", encoding="utf-8")  # 잘못된 파일은 무시

    chat = c.post("/api/chat", json={"factory": base, "question": "factory랑 etch_4 비교해줘"}).json()
    assert "factory, gui/etch_4" in wait_for(c, chat["id"], "awaiting_approval")["plan"]
    saved = tmp_path / "results" / "gui" / factory_id(base) / "saved"
    assert not saved.exists()  # 승인 전에는 실행 안 됨
    c.post(f"/api/chat/{chat['id']}/approve", json={"approved": True})
    result = wait_for(c, chat["id"], "done")["tool_calls"][0]["result"]
    assert [f["name"] for f in result["factories"]] == ["factory", "gui/etch_4"]
    assert all(f["throughput_per_hour"] > 0 and "photo.utilization" in f for f in result["factories"])
    assert (saved / "gui_etch_4" / "results.csv").exists()


def test_chat_remembers_previous_turns_until_a_new_conversation(tmp_path, base):
    seen = []

    def factory(_base, _model=None):
        def model(messages):
            seen.append([(m["role"], m["content"]) for m in messages])
            return SimpleNamespace(content=[text(f"판정: 답변\n답 {len(seen)}")], stop_reason="end_turn")

        return model

    c = client(tmp_path, factory)

    def ask(question, previous=None, config=base):
        chat = c.post("/api/chat", json={"factory": config, "question": question, "previous": previous}).json()
        return wait_for(c, chat["id"], "done")

    first = ask("어느 쪽을 비교할까요?")
    second = ask("1번", first["id"])
    assert seen[1] == [("user", "어느 쪽을 비교할까요?"), ("assistant", "판정: 답변\n답 1"), ("user", "1번")]
    assert second["history_turns"] == 1

    changed = {**base, "release": {"lots": 10, "interval": 15}}
    ask("지금은?", second["id"], changed)
    assert len(seen[2]) == 5 and "설정이 바뀌었습니다" in seen[2][-1][1] and seen[2][-1][1].endswith("지금은?")

    assert ask("새 질문")["history_turns"] == 0 and len(seen[3]) == 1
    assert ask("서버를 다시 켠 뒤", "unknown")["history_turns"] == 0  # 모르는 대화면 새로 시작


def test_chat_history_skips_failures_and_is_capped(tmp_path, base):
    from openfab.gui.chat import MAX_HISTORY

    calls = []

    def factory(_base, _model=None):
        def model(messages):
            calls.append(len(messages))
            if len(calls) == 2:
                raise RuntimeError("끊김")
            return SimpleNamespace(content=[text("판정: 답변\n답")], stop_reason="end_turn")

        return model

    c = client(tmp_path, factory)
    previous = None
    for i in range(MAX_HISTORY + 4):
        chat = c.post("/api/chat", json={"factory": base, "question": f"q{i}", "previous": previous}).json()
        previous = wait_for(c, chat["id"], "error" if i == 1 else "done")["id"]
    assert calls[:4] == [1, 3, 3, 5]  # 실패한 두 번째 질문은 세 번째 질문에 섞이지 않는다
    assert calls[-1] == 2 * MAX_HISTORY + 1
