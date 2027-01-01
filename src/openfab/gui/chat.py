"""채팅 한 번(질문 하나)을 백그라운드 스레드에서 돌리고, 실험 승인을 화면에서 받는다.

Agent 루프는 approve(plan) 함수를 불러 사람의 결정을 기다린다(동기). 터미널에서는 input()이
그 역할을 했고, 여기서는 스레드가 Event를 기다리는 동안 화면이 /approve로 결정을 보내 준다.

    running ──approve(plan)──▶ awaiting_approval ──화면에서 승인/거절──▶ running ──▶ done | error
"""

from __future__ import annotations

import threading
import time
import uuid
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from openfab.agent.loop import Model, run_agent
from openfab.agent.tools import Toolbox

APPROVAL_TIMEOUT = 30 * 60  # 30분 동안 답이 없으면 거절로 본다
MAX_HISTORY = 8  # 이어지는 대화에서 모델에게 다시 보내는 앞 질문·답 수 (길어질수록 비용이 늘어서 제한)
FACTORY_CHANGED = "(앞 대화 뒤에 기준 공장 설정이 바뀌었습니다. 앞 답의 숫자는 바뀌기 전 공장의 결과입니다.)\n"


@dataclass
class ChatSession:
    question: str
    model: str | None = None  # 이 질문에 쓴 모델 (None이면 기본값)
    id: str = field(default_factory=lambda: uuid.uuid4().hex[:12])
    status: str = "running"  # running | awaiting_approval | done | error
    plan: str | None = None
    answer: str = ""
    verdict: str = ""
    error: str = ""
    tool_calls: list[dict[str, Any]] = field(default_factory=list)
    base: dict[str, Any] = field(default_factory=dict)  # 질문한 순간의 공장 설정
    history: list[tuple[str, str]] = field(default_factory=list)  # 이 질문보다 앞선 (질문, 답)
    created: float = field(default_factory=time.time)
    _decision: bool = False
    _decided: threading.Event = field(default_factory=threading.Event)
    _lock: threading.Lock = field(default_factory=threading.Lock)

    def approve(self, plan: str) -> bool:
        """Agent 스레드에서 불린다. 화면이 결정을 보낼 때까지 기다린다."""
        with self._lock:
            self._decided.clear()
            self.plan, self.status = plan, "awaiting_approval"
        decided = self._decided.wait(APPROVAL_TIMEOUT)
        with self._lock:
            self.plan, self.status = None, "running"
            return decided and self._decision

    def decide(self, approved: bool) -> bool:
        """화면(HTTP 요청)에서 불린다. 기다리는 승인 요청이 없으면 False."""
        with self._lock:
            if self.status != "awaiting_approval":
                return False
            self._decision = approved
            self._decided.set()
            return True

    def snapshot(self) -> dict[str, Any]:
        with self._lock:
            return {
                "id": self.id,
                "question": self.question,
                "model": self.model,
                "status": self.status,
                "plan": self.plan,
                "answer": self.answer,
                "verdict": self.verdict,
                "error": self.error,
                "tool_calls": list(self.tool_calls),
                "history_turns": len(self.history),
            }


class ChatManager:
    def __init__(self, model_factory: Callable[[dict[str, Any], str | None], Model]) -> None:
        self.model_factory = model_factory
        self.sessions: dict[str, ChatSession] = {}

    def start(
        self,
        question: str,
        base: dict[str, Any],
        results_dir: Path,
        model: str | None = None,
        saved: dict[str, dict[str, Any]] | None = None,
        previous: str | None = None,
    ) -> ChatSession:
        """previous는 바로 앞 질문의 id. 주면 그 대화를 이어 간다. 모르는 id면 새 대화로 시작한다."""
        session = ChatSession(question, model=model, base=base, history=self._history(previous))
        changed = bool(session.history) and self.sessions[previous].base != base
        self.sessions[session.id] = session
        threading.Thread(target=self._run, args=(session, base, results_dir, saved, changed), daemon=True).start()
        return session

    def _history(self, previous: str | None) -> list[tuple[str, str]]:
        before = self.sessions.get(previous) if previous else None
        if before is None:
            return []
        turns = list(before.history)
        if before.status == "done":  # 오류로 끝난 질문은 답이 없어 뺀다
            turns.append((before.question, before.answer))
        return turns[-MAX_HISTORY:]

    def get(self, chat_id: str) -> ChatSession | None:
        return self.sessions.get(chat_id)

    def _run(
        self,
        session: ChatSession,
        base: dict[str, Any],
        results_dir: Path,
        saved: dict[str, dict[str, Any]] | None,
        factory_changed: bool,
    ) -> None:
        try:
            toolbox = Toolbox(base, results_dir, approve=session.approve, saved=saved)
            question = (FACTORY_CHANGED if factory_changed else "") + session.question
            run = run_agent(question, toolbox, self.model_factory(base, session.model), history=session.history)
            with session._lock:
                session.answer = run.answer or f"(답을 끝내지 못했습니다: {run.stop_reason})"
                session.verdict = run.verdict
                session.tool_calls = [
                    {"tool": c.name, "arguments": c.arguments, "result": _short(c.result)} for c in run.tool_calls
                ]
                session.status = "done"
        except Exception as e:  # noqa: BLE001 - 어떤 오류든 화면에 보여준다
            with session._lock:
                session.error, session.status = f"{type(e).__name__}: {e}", "error"


def _short(result: dict[str, Any]) -> dict[str, Any]:
    """화면에 보낼 도구 결과. 실험은 조건과 대표 지표만 남긴다 (화면에서 골라 공장에 적용하는 데 쓴다)."""
    out = {k: v for k, v in result.items() if k not in ("experiments", "conditions")}
    if "experiments" in result:
        out["experiments"] = [
            {
                "name": e["name"],
                "conditions": [
                    {
                        "condition": {k: _typed(v, e["vary"][k]) for k, v in c["condition"].items()},
                        "throughput_per_hour": c["throughput_per_hour"],
                        "avg_cycle_time": c["avg_cycle_time"],
                    }
                    for c in e.get("conditions", [])
                ],
            }
            for e in result["experiments"]
        ]
    return out


def _typed(text: str, values: list[Any]) -> Any:
    """결과표(CSV)에서 읽은 글자를 조건표에 적힌 원래 값(숫자 등)으로 되돌린다."""
    return next((v for v in values if str(v) == text), text)
