"""저장소 폴더의 .env 파일에서 API 키 같은 설정을 읽는다.

키를 매번 터미널에 입력하지 않고 .env에 한 번 적어 두고 쓰기 위한 것이다.
.env는 .gitignore에 들어 있어 git에 올라가지 않는다. 형식은 .env.example을 참고한다.

    KEY=VALUE        # 한 줄에 하나. 따옴표로 감싸도 된다
    # 주석

.env에 적은 값은 터미널에 이미 설정된 같은 이름의 값보다 우선한다. 다른 프로그램이 남긴
환경변수(예: 다른 도구의 ANTHROPIC_BASE_URL) 때문에 엉뚱한 곳으로 요청이 가는 것을 막기 위해서다.
"""

from __future__ import annotations

import os
from pathlib import Path

PLACEHOLDER = "여기에_발급받은_키"


class EnvFileError(ValueError):
    """.env 파일 형식이 잘못되었거나 키가 채워지지 않았을 때 발생한다."""


def read_env_file(path: str | Path) -> dict[str, str]:
    values: dict[str, str] = {}
    for number, raw in enumerate(Path(path).read_text(encoding="utf-8").splitlines(), start=1):
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        if line.startswith("export "):
            line = line[len("export "):].lstrip()
        key, sep, value = line.partition("=")
        key, value = key.strip(), value.strip()
        if not sep or not key.replace("_", "").isalnum():
            # 값(키)이 들어 있을 수 있으므로 줄 내용은 오류 메시지에 넣지 않는다
            raise EnvFileError(f"{path} {number}번째 줄이 KEY=VALUE 형식이 아닙니다")
        if len(value) >= 2 and value[0] == value[-1] and value[0] in "'\"":
            value = value[1:-1]
        values[key] = value
    return values


def load_env_file(path: str | Path = ".env") -> list[str]:
    """.env가 있으면 읽어서 환경변수로 설정하고, 설정한 이름 목록을 돌려준다. 없으면 아무것도 안 한다."""
    path = Path(path)
    if not path.is_file():
        return []
    values = read_env_file(path)
    if values.get("ANTHROPIC_API_KEY") == PLACEHOLDER:
        raise EnvFileError(f"{path}의 ANTHROPIC_API_KEY가 아직 예시 값입니다. 발급받은 키로 바꿔 주세요")
    if "ANTHROPIC_API_KEY" in values and "ANTHROPIC_AUTH_TOKEN" not in values:
        # 다른 도구가 남긴 토큰이 있으면 SDK가 그것도 같이 보내므로, .env의 키만 쓰도록 지운다
        os.environ.pop("ANTHROPIC_AUTH_TOKEN", None)
    os.environ.update(values)
    return sorted(values)
