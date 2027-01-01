"""GUI 서버: 화면(static/)과, 화면이 부르는 API.

API는 모두 지금 화면에서 편집 중인 공장 설정(dict)을 받아 기존 코드에 그대로 넘긴다.
    POST /api/validate   설정 검사 + 손계산(처리능력·병목·생산량 상한)
    POST /api/simulate   실행 1회: 지표, 공정별 가동률·대기, 장비 상태 구간, 대기열 변화
    GET  /api/presets    configs/의 공장 설정 목록, GET /api/presets/{이름}으로 읽기
    POST /api/presets    configs/gui/<이름>.yaml로 저장
    GET  /api/status     Agent를 쓸 수 있는지 (키 값은 절대 보내지 않는다)
    POST /api/chat       질문 시작 → GET /api/chat/{id}로 진행 확인 → POST /api/chat/{id}/approve
    GET  /api/image      Agent가 그린 그래프 (results/ 안의 PNG만)
"""

from __future__ import annotations

import copy
import hashlib
import json
import os
import re
from collections.abc import Callable
from pathlib import Path
from typing import Any

import yaml
from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from openfab import theory
from openfab.agent.loop import DEFAULT_MODEL, Model
from openfab.gui.chat import ChatManager
from openfab.harness.runner import limited_by
from openfab.sim import EventKind, machine_timeline, simulate
from openfab.sim.config import ConfigError, FactoryConfig, factory_from_dict

STATIC = Path(__file__).parent / "static"
NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}")
MAX_LOTS = 2000  # 화면에서 한 번에 돌릴 Lot 수 상한 (브라우저로 보내는 기록이 너무 커지지 않게)


class FactoryRequest(BaseModel):
    factory: dict[str, Any]


class SimulateRequest(FactoryRequest):
    seed: int = 1


class SavePresetRequest(FactoryRequest):
    name: str


class ChatRequest(FactoryRequest):
    question: str
    model: str | None = None  # 화면에서 고른 모델. 없으면 기본값
    previous: str | None = None  # 이어서 묻는 경우 바로 앞 질문의 id


class ApproveRequest(BaseModel):
    approved: bool


def create_app(
    configs_dir: str | Path = "configs",
    results_dir: str | Path = "results",
    model_factory: Callable[[dict[str, Any], str | None], Model] | None = None,
) -> FastAPI:
    """model_factory를 주지 않으면 Claude API를 쓴다(.env 또는 환경변수의 키). 테스트에서는 가짜 모델을 넣는다."""
    configs_dir, results_dir = Path(configs_dir), Path(results_dir)
    agent_ready = model_factory is not None or _api_key_present()
    if model_factory is None:
        from openfab.agent.loop import claude_model

        def model_factory(base: dict[str, Any], model: str | None) -> Model:
            return claude_model(base, model, saved=_saved_factories(configs_dir))

    chats = ChatManager(model_factory)
    app = FastAPI(title="OpenFab")

    @app.post("/api/validate")
    def validate(request: FactoryRequest) -> dict[str, Any]:
        try:
            config = factory_from_dict(copy.deepcopy(request.factory))
        except ConfigError as e:
            return {"ok": False, "error": str(e)}
        return {"ok": True, "theory": _theory(config)}

    @app.post("/api/simulate")
    def run(request: SimulateRequest) -> dict[str, Any]:
        config = _config(request.factory)
        if config.release.lots > MAX_LOTS:
            raise HTTPException(400, f"화면에서는 Lot을 {MAX_LOTS}개까지만 돌릴 수 있습니다")
        result = simulate(config, request.seed)
        return {
            "summary": {**result.summary(), "limited_by": limited_by(config)},
            "makespan": result.makespan,
            "processes": {
                name: {
                    "machines": s.machines,
                    "avg_wait": s.avg_wait,
                    "utilization": s.utilization,
                    "expected_utilization": theory.expected_utilization(
                        next(p for p in config.processes if p.name == name), config.release.interval
                    ),
                }
                for name, s in result.processes.items()
            },
            # 재생용: 장비별 처리 구간 [공정, 장비 번호, 시작, 끝, Lot]과 공정별 대기열 변화 [시각, 공정, +1/-1]
            "busy": [
                [i.process, i.machine, round(i.start, 3), round(i.end, 3), i.lot_id]
                for i in machine_timeline(result)
                if i.lot_id is not None
            ],
            "queue": [
                [round(e.time, 3), e.process, 1 if e.kind is EventKind.QUEUED else -1]
                for e in result.events
                if e.kind in (EventKind.QUEUED, EventKind.STARTED)
            ],
            "wip": [
                [round(e.time, 3), 1 if e.kind is EventKind.LOT_RELEASED else -1]
                for e in result.events
                if e.kind in (EventKind.LOT_RELEASED, EventKind.LOT_COMPLETED)
            ],
        }

    @app.get("/api/presets")
    def presets() -> list[str]:
        return _preset_names(configs_dir)

    @app.get("/api/presets/{name:path}")
    def preset(name: str) -> dict[str, Any]:
        path = _preset_path(configs_dir, name)
        if not path.is_file():
            raise HTTPException(404, f"없는 설정입니다: {name}")
        with open(path, encoding="utf-8") as f:
            data = yaml.safe_load(f)
        if not isinstance(data, dict) or "processes" not in data:
            raise HTTPException(400, f"공장 설정 파일이 아닙니다: {name}")
        return data

    @app.post("/api/presets")
    def save_preset(request: SavePresetRequest) -> dict[str, str]:
        if not NAME.fullmatch(request.name):
            raise HTTPException(400, "이름은 영문·숫자·밑줄·하이픈만 쓸 수 있습니다")
        _config(request.factory)  # 잘못된 설정은 저장하지 않는다
        folder = configs_dir / "gui"
        folder.mkdir(parents=True, exist_ok=True)
        with open(folder / f"{request.name}.yaml", "w", encoding="utf-8") as f:
            f.write("# OpenFab 화면에서 저장한 공장 설정\n")
            yaml.safe_dump(request.factory, f, allow_unicode=True, sort_keys=False)
        return {"name": f"gui/{request.name}"}

    @app.get("/api/status")
    def status() -> dict[str, Any]:
        return {
            "agent_ready": agent_ready,
            "model": default_model(),
            "models": available_models(),
            "gateway": bool(os.environ.get("ANTHROPIC_BASE_URL")),
        }

    @app.post("/api/chat")
    def start_chat(request: ChatRequest) -> dict[str, Any]:
        if not agent_ready:
            raise HTTPException(400, "API 키가 없습니다. 저장소 폴더의 .env에 키를 적고 화면을 다시 켜 주세요")
        if not request.question.strip():
            raise HTTPException(400, "질문이 비어 있습니다")
        if request.model is not None and request.model not in available_models():
            raise HTTPException(400, f"고를 수 없는 모델입니다: {request.model}")
        _config(request.factory)
        # 공장 설정마다 결과 폴더를 따로 쓴다. 그래야 Agent가 다른 공장의 실험 결과를 가져다 쓰지 않는다
        folder = results_dir / "gui" / factory_id(request.factory)
        model = request.model or default_model()
        saved = _saved_factories(configs_dir)
        return chats.start(
            request.question.strip(), copy.deepcopy(request.factory), folder, model, saved, request.previous
        ).snapshot()

    @app.get("/api/chat/{chat_id}")
    def chat(chat_id: str) -> dict[str, Any]:
        return _session(chats, chat_id).snapshot()

    @app.post("/api/chat/{chat_id}/approve")
    def approve(chat_id: str, request: ApproveRequest) -> dict[str, Any]:
        session = _session(chats, chat_id)
        if not session.decide(request.approved):
            raise HTTPException(409, "승인을 기다리는 실험이 없습니다")
        return session.snapshot()

    @app.get("/api/image")
    def image(path: str) -> FileResponse:
        root = results_dir.resolve()
        target = Path(path).resolve()
        if target.suffix != ".png" or not target.is_relative_to(root) or not target.is_file():
            raise HTTPException(404, "그래프를 찾을 수 없습니다")
        return FileResponse(target)

    @app.middleware("http")
    async def no_stale_files(request, call_next):
        # 화면 파일을 고친 뒤 브라우저가 예전 app.js를 새 index.html과 섞어 쓰지 않도록 매번 새로 확인하게 한다
        response = await call_next(request)
        response.headers.setdefault("Cache-Control", "no-cache")
        return response

    app.mount("/", StaticFiles(directory=STATIC, html=True), name="static")
    return app


def default_model() -> str:
    return os.environ.get("OPENFAB_AGENT_MODEL", DEFAULT_MODEL)


def available_models() -> list[str]:
    """화면의 모델 선택칸에 보일 목록. OPENFAB_AGENT_MODELS(쉼표로 구분)가 없으면 기본 모델 하나.

    게이트웨이마다 지원하는 모델이 달라서, 쓸 수 있는 이름은 .env에 직접 적는다.
    """
    names = [n.strip() for n in os.environ.get("OPENFAB_AGENT_MODELS", "").split(",") if n.strip()]
    default = default_model()
    return [default] + [n for n in names if n != default]


def factory_id(factory: dict[str, Any]) -> str:
    """같은 공장 설정이면 같은 짧은 이름."""
    return hashlib.sha1(json.dumps(factory, sort_keys=True, ensure_ascii=False).encode()).hexdigest()[:10]


def _theory(config: FactoryConfig) -> dict[str, Any]:
    return {
        "capacity_per_hour": {p.name: theory.process_capacity(p) * 60 for p in config.processes},
        "bottleneck": theory.bottleneck(config),
        "max_throughput_per_hour": theory.max_throughput(config) * 60,
        "release_per_hour": 60 / config.release.interval if config.release.interval else None,
        "limited_by": limited_by(config),
    }


def _config(factory: dict[str, Any]) -> FactoryConfig:
    try:
        return factory_from_dict(copy.deepcopy(factory))
    except ConfigError as e:
        raise HTTPException(400, str(e)) from e


def _preset_path(configs_dir: Path, name: str) -> Path:
    parts = name.split("/")
    if not (parts == [parts[0]] or (len(parts) == 2 and parts[0] == "gui")) or not NAME.fullmatch(parts[-1]):
        raise HTTPException(400, f"잘못된 설정 이름입니다: {name}")
    return configs_dir.joinpath(*parts).with_suffix(".yaml")


def _preset_names(configs_dir: Path) -> list[str]:
    names = [p.stem for p in sorted(configs_dir.glob("*.yaml"))]
    return names + [f"gui/{p.stem}" for p in sorted((configs_dir / "gui").glob("*.yaml"))]


def _saved_factories(configs_dir: Path) -> dict[str, dict[str, Any]]:
    """Agent가 이름으로 비교할 수 있는 공장 설정들. 읽을 수 없거나 잘못된 파일은 뺀다."""
    saved = {}
    for name in _preset_names(configs_dir):
        try:
            with open(configs_dir / f"{name}.yaml", encoding="utf-8") as f:
                data = yaml.safe_load(f)
            factory_from_dict(copy.deepcopy(data))
        except Exception:  # noqa: BLE001 - 파일 하나가 잘못됐다고 채팅 전체가 막히면 안 된다
            continue
        saved[name] = data
    return saved


def _session(chats: ChatManager, chat_id: str):
    session = chats.get(chat_id)
    if session is None:
        raise HTTPException(404, "없는 대화입니다")
    return session


def _api_key_present() -> bool:
    return bool(os.environ.get("ANTHROPIC_API_KEY") or os.environ.get("ANTHROPIC_AUTH_TOKEN"))
