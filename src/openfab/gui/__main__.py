"""python -m openfab.gui [--port 8765] [--no-browser]"""

from __future__ import annotations

import argparse
import threading
import webbrowser

from openfab.agent.env import load_env_file


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description="OpenFab 공장 배치·채팅 화면")
    parser.add_argument("--host", default="127.0.0.1", help="기본은 이 컴퓨터에서만 열림")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--env-file", default=".env", help="API 키를 읽을 파일 (없으면 채팅만 꺼짐)")
    parser.add_argument("--no-browser", action="store_true", help="브라우저를 자동으로 열지 않는다")
    args = parser.parse_args(argv)

    try:
        import uvicorn

        from openfab.gui.app import create_app
    except ImportError as e:
        raise SystemExit("GUI 패키지가 없습니다. `uv sync --extra gui --extra agent`를 실행해 주세요.") from e

    loaded = load_env_file(args.env_file)
    if loaded:
        print(f"{args.env_file}에서 읽음: {', '.join(loaded)}")
    url = f"http://{args.host}:{args.port}"
    print(f"OpenFab 화면: {url}  (끄려면 Ctrl-C)")
    if not args.no_browser:
        threading.Timer(1.0, webbrowser.open, args=(url,)).start()
    uvicorn.run(create_app(), host=args.host, port=args.port, log_level="warning")


if __name__ == "__main__":
    main()
