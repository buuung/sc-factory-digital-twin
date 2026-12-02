"""API 키를 .env에서 읽기. 키가 git에 올라가지 않는지도 확인한다."""

import os
import subprocess

import pytest

from openfab.agent.env import EnvFileError, load_env_file, read_env_file


def test_reads_key_values_quotes_comments_and_export(tmp_path):
    env = tmp_path / ".env"
    env.write_text(
        "# 주석\n\nANTHROPIC_API_KEY='abc 123'\nexport OPENFAB_AGENT_MODEL=claude-opus-5\nEMPTY=\n",
        encoding="utf-8",
    )
    assert read_env_file(env) == {
        "ANTHROPIC_API_KEY": "abc 123", "OPENFAB_AGENT_MODEL": "claude-opus-5", "EMPTY": "",
    }


def test_env_file_overrides_shell_and_drops_stray_token(tmp_path, monkeypatch):
    monkeypatch.setenv("ANTHROPIC_BASE_URL", "https://other-tool.example")
    monkeypatch.setenv("ANTHROPIC_AUTH_TOKEN", "token-from-another-tool")
    env = tmp_path / ".env"
    env.write_text("ANTHROPIC_API_KEY=k\nANTHROPIC_BASE_URL=https://gateway.example\n", encoding="utf-8")

    assert load_env_file(env) == ["ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL"]
    assert os.environ["ANTHROPIC_BASE_URL"] == "https://gateway.example"
    assert "ANTHROPIC_AUTH_TOKEN" not in os.environ


def test_missing_file_is_skipped(tmp_path):
    assert load_env_file(tmp_path / ".env") == []


def test_placeholder_and_bad_lines_are_rejected_without_echoing_values(tmp_path):
    env = tmp_path / ".env"
    env.write_text("ANTHROPIC_API_KEY=여기에_발급받은_키\n", encoding="utf-8")
    with pytest.raises(EnvFileError, match="예시 값"):
        load_env_file(env)

    env.write_text("sk-secret-without-key-name\n", encoding="utf-8")
    with pytest.raises(EnvFileError) as error:
        read_env_file(env)
    assert "sk-secret" not in str(error.value)


def test_env_files_are_git_ignored_but_example_is_not():
    def ignored(path):
        return subprocess.run(["git", "check-ignore", "-q", path]).returncode == 0

    assert ignored(".env") and ignored(".env.local")
    assert not ignored(".env.example")
