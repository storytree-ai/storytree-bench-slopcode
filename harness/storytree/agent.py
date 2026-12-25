"""storytree run as SlopCodeBench's agent: the built-in Claude Code agent, given storytree's roles,
hooks, command and per-run library, behind the answer-key fence.

The harness imports this package through a link in its own agents folder (scripts/install-agent.mjs),
so the adapter's other parts are found from this file's real place.
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import time
import typing as tp
from datetime import datetime
from pathlib import Path

from jinja2 import Template
from pydantic import Field

from slop_code.agent_runner.agent import Agent
from slop_code.agent_runner.agents.claude_code.agent import ClaudeCodeAgent
from slop_code.agent_runner.agents.claude_code.agent import ClaudeCodeConfig
from slop_code.agent_runner.agents.utils import HOME_PATH
from slop_code.agent_runner.models import AgentError
from slop_code.agent_runner.registry import register_agent
from slop_code.common.llms import TokenUsage
from slop_code.execution import DockerEnvironmentSpec

REPO = Path(__file__).resolve().parents[2]
STORYTREE_HOME = f"{HOME_PATH}/.storytree/0.3"
SOCKET_FOLDER = "/run/storytree-library"
LIBRARY_START_SECONDS = 120
CONTAINER_START_SECONDS = 180.0
ANSWER_KEY_FOLDERS = {"tests", "solution", "solutions", ".evaluation_tests"}

CONTAINER_ENV = {
    "STORYTREE_HOME": STORYTREE_HOME,
    "STORYTREE_FACTORY": "/opt/pinned/factory",
    "GIT_AUTHOR_NAME": "storytree",
    "GIT_AUTHOR_EMAIL": "storytree@localhost",
    "GIT_COMMITTER_NAME": "storytree",
    "GIT_COMMITTER_EMAIL": "storytree@localhost",
    # Claude Code refuses to bypass permissions as root anywhere but a sandbox, which this is.
    "IS_SANDBOX": "1",
    # A review or test run moved to the background would be lost when the headless turn ends.
    "CLAUDE_CODE_DISABLE_BACKGROUND_TASKS": "1",
    "BASH_DEFAULT_TIMEOUT_MS": "600000",
    "BASH_MAX_TIMEOUT_MS": "1800000",
}


class CheckpointTimeoutError(Exception):
    """The checkpoint's time is spent. Not an AgentError, which the harness would retry."""


class WorkspaceNotReadyError(Exception):
    """The container could not be readied. Not an AgentError: a retry would start Claude Code in it."""


class StorytreeConfig(ClaudeCodeConfig, agent_type="storytree"):
    """Configuration for ``StorytreeAgent`` instances."""

    type: tp.Literal["storytree"] = "storytree"
    node_version: str
    timeout: int | None = Field(
        default=7200, description="Seconds a checkpoint may take, its retries included."
    )
    pinned: Path = REPO / "pinned"
    libraries: Path = Field(
        default=Path.home() / ".cache" / "storytree-bench",
        description="Where each run's library is kept, outside every measured folder.",
    )
    docker_template: Path = Path(__file__).resolve().parent / "docker.j2"

    def get_docker_file(self, base_image: str) -> str | None:
        return Template(self.docker_template.read_text()).render(
            base_image=base_image,
            version=self.version,
            node_version=self.node_version,
        )


def project_name(problem: str) -> str:
    """The run's storytree project, named for the problem."""
    return re.sub(r"[^a-z0-9]+", "-", problem.lower()).strip("-")[:40].strip("-")


def forbidden_folders() -> list[str]:
    """The host folders of the benchmark, its problems and its outputs."""
    folders = [
        REPO / "slop-code-bench",
        REPO / "scb-problems",
        REPO / "runs",
        # The harness this file is running in, wherever its checkout is.
        harness_checkout(),
        Path(os.environ.get("SCBENCH_HOME") or Path.home() / ".cache" / "scbench"),
    ]
    problems = os.environ.get("SCBENCH_PROBLEMS_PATH")
    if problems:
        folders.append(Path(problems))
    return [str(folder.resolve()) for folder in folders]


def harness_checkout() -> Path:
    import slop_code

    return Path(tp.cast("str", slop_code.__file__)).resolve().parents[2]


def check_mounts(volumes: dict[str, tp.Any]) -> None:
    """Refuse the container's whole mount layout when it reaches the answer key."""
    inputs = {}
    others = {}
    for host, target in volumes.items():
        bind = target if isinstance(target, str) else target["bind"]
        # The problem's own inputs, which the harness binds from the problem's folder.
        (inputs if bind.startswith("/static/") else others)[host] = target
    for host in inputs:
        if ANSWER_KEY_FOLDERS & set(Path(host).parts):
            raise AgentError(f"Refused by the answer-key fence: static input {host}")
    checked = subprocess.run(
        ["node", str(REPO / "fence" / "mounts.mjs")],
        input=json.dumps({"mounts": others, "forbidden": forbidden_folders()}),
        capture_output=True,
        text=True,
        check=False,
    )
    if checked.returncode != 0:
        raise AgentError(checked.stderr.strip() or "the mount check failed")


def attempt_usage(result: dict[str, tp.Any]) -> TokenUsage:
    """Every model's tokens in one Claude Code result, its subagents' included."""
    tokens = TokenUsage()
    for used in (result.get("modelUsage") or {}).values():
        tokens += TokenUsage(
            input=int(used.get("inputTokens") or 0),
            output=int(used.get("outputTokens") or 0),
            cache_read=int(used.get("cacheReadInputTokens") or 0),
            cache_write=int(used.get("cacheCreationInputTokens") or 0),
        )
    return tokens


def attempt_record(
    lines: list[str], started: datetime, wall_seconds: float, *, timed_out: bool
) -> dict[str, tp.Any]:
    """What one Claude Code run spent, read from its own stream."""
    result = None
    turns: dict[str, set[str]] = {"session": set(), "subagents": set()}
    for line in lines:
        try:
            payload = json.loads(line)
        except json.JSONDecodeError:
            continue
        if not isinstance(payload, dict):
            continue
        if payload.get("type") == "result":
            result = payload
        message = payload.get("message")
        if payload.get("type") == "assistant" and isinstance(message, dict):
            who = "subagents" if payload.get("parent_tool_use_id") else "session"
            turns[who].add(str(message.get("id")))
    return {
        "started": started.isoformat(),
        "wall_seconds": round(wall_seconds, 1),
        "timed_out": timed_out,
        "session_turns": len(turns["session"]),
        "subagent_turns": len(turns["subagents"]),
        # Without a result Claude Code was cut off, and what it spent is not known exactly.
        "complete": result is not None,
        "cost_usd": result.get("total_cost_usd") if result else None,
        "tokens": attempt_usage(result).model_dump() if result else None,
        "models": (result.get("modelUsage") or {}) if result else {},
    }


class StorytreeAgent(ClaudeCodeAgent):
    """Claude Code working as storytree, one library for all of a problem's checkpoints."""

    ACCOUNTING_FILENAME = "accounting.json"
    clock = staticmethod(time.monotonic)

    config: StorytreeConfig

    @classmethod
    def _from_config(cls, config, *args, **kwargs) -> Agent:
        if not isinstance(config, StorytreeConfig):
            raise TypeError(f"Expected StorytreeConfig, got {type(config).__name__}")
        agent = tp.cast("StorytreeAgent", super()._from_config(config, *args, **kwargs))
        agent.config = config
        agent.env = {**CONTAINER_ENV, **agent.env}
        agent._library = None
        agent._library_folder = None
        agent._library_port = None
        agent._checkpoint = 0
        agent._attempts = []
        return agent

    # --- The library ---------------------------------------------------------

    def _start_library(self) -> None:
        stamp = datetime.now().strftime("%Y%m%dT%H%M%S")
        folder = self.config.libraries / f"{stamp}-{project_name(self.problem_name)}-{os.getpid()}"
        folder.mkdir(parents=True)
        self._library_folder = folder
        loader = self.config.pinned / "storytree/node_modules/tsx/dist/loader.mjs"
        log_path = folder / "library.log"
        with log_path.open("w") as errors:
            self._library = subprocess.Popen(
                ["node", "--import", str(loader), str(REPO / "host/library.mjs"), str(self.config.pinned), str(folder)],
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=errors,
                text=True,
            )
        line = tp.cast("tp.IO[str]", self._library.stdout).readline()
        if not line:
            raise AgentError(f"The run's library did not start: {log_path.read_text()[-2000:]}")
        self._library_port = json.loads(line)["port"]

    def _stop_library(self) -> None:
        library, self._library = self._library, None
        if library is None:
            return
        tp.cast("tp.IO[str]", library.stdin).close()
        try:
            library.wait(timeout=LIBRARY_START_SECONDS)
        except subprocess.TimeoutExpired:
            library.kill()
            self.log.warning("agent.storytree.library.killed", folder=str(self._library_folder))

    # --- The container -------------------------------------------------------

    def _prepare_mounts(self) -> dict[str, dict[str, str] | str]:
        mounts = super()._prepare_mounts()
        subprocess.run(
            ["node", str(REPO / "host/claude-home.mjs"), str(self.config.pinned), str(self._trace_dir)],
            check=True,
        )
        library = tp.cast("Path", self._library_folder)
        return {
            **mounts,
            str(self.config.pinned.resolve()): {"bind": "/opt/pinned", "mode": "ro"},
            str(REPO / "adapter"): {"bind": "/opt/adapter", "mode": "ro"},
            str(REPO / "fence"): {"bind": "/opt/fence", "mode": "ro"},
            str(library / "home"): {"bind": STORYTREE_HOME, "mode": "rw"},
            str(library / "socket"): {"bind": SOCKET_FOLDER, "mode": "rw"},
        }

    def setup(self, session) -> None:
        if not isinstance(session.spec, DockerEnvironmentSpec):
            raise AgentError("Refused by the answer-key fence: storytree runs only in a Docker environment")
        leaked = [key for key in session.spec.get_full_env({}) if "SCBENCH" in key.upper()]
        if leaked:
            raise AgentError(f"Refused by the answer-key fence: the container would get {', '.join(leaked)}")
        self._start_library()
        try:
            super().setup(session)
            # No container exists until the first command, so this is before anything can be read.
            check_mounts(self.runtime._build_volumes())
        except BaseException:
            self._stop_library()
            raise

    def _start_checkpoint(self) -> None:
        command = (
            f"node /opt/adapter/start.mjs {self._checkpoint} {project_name(self.problem_name)}"
            f" {self._library_port} {SOCKET_FOLDER}/library.sock"
        )
        result = None
        for event in self.runtime.stream(command=command, env=self.env, timeout=CONTAINER_START_SECONDS):
            if event.kind == "finished":
                result = event.result
                break
        if result is None or result.exit_code != 0:
            said = f"{result.stdout}\n{result.stderr}"[-2000:] if result else "no result"
            raise WorkspaceNotReadyError(f"The checkpoint's workspace could not be readied: {said}")

    # --- A checkpoint --------------------------------------------------------

    def run(self, task: str) -> None:
        self._checkpoint += 1
        self._attempts = []
        self._had_error = False
        self._got_successful_result = False
        self._start_checkpoint()
        super().run(task)

    def _run(self, command, env_overrides):
        # The base agent asks for background tasks, which end with the headless turn.
        env = {
            key: value
            for key, value in env_overrides.items()
            if key not in {"FORCE_AUTO_BACKGROUND_TASKS", "ENABLE_BACKGROUND_TASKS"}
        }
        spent = sum(attempt["wall_seconds"] for attempt in self._attempts)
        self.timeout = None if self.config.timeout is None else max(1, int(self.config.timeout - spent))
        before = len(self._stream_lines)
        started = datetime.now()
        began = self.clock()
        result = None
        try:
            result = super()._run(command, env)
        finally:
            timed_out = bool(result is not None and result.timed_out)
            self._attempts.append(
                attempt_record(self._stream_lines[before:], started, self.clock() - began, timed_out=timed_out)
            )
            self._total_usage()
        if timed_out:
            raise CheckpointTimeoutError(f"The checkpoint's {self.config.timeout}s are spent")
        return result

    def _total_usage(self) -> None:
        """Give the harness the checkpoint's whole spend: each result reports only its own run."""
        if not all(attempt["complete"] for attempt in self._attempts):
            return
        self.usage.cost = sum(attempt["cost_usd"] or 0 for attempt in self._attempts)
        self.usage.net_tokens = sum(
            (TokenUsage(**attempt["tokens"]) for attempt in self._attempts), TokenUsage()
        )

    def accounting(self) -> dict[str, tp.Any]:
        """The checkpoint's tokens, turns and wall clock, retries and subagents included."""
        complete = all(attempt["complete"] for attempt in self._attempts)
        return {
            "problem": self.problem_name,
            "checkpoint": self._checkpoint,
            "model": self.model,
            "library": str(self._library_folder),
            # False when a run was cut off: cost and tokens are then the harness's estimate.
            "complete": complete,
            "cost_usd": self.usage.cost,
            "tokens": self.usage.net_tokens.model_dump(),
            "session_turns": sum(attempt["session_turns"] for attempt in self._attempts),
            "subagent_turns": sum(attempt["subagent_turns"] for attempt in self._attempts),
            "wall_seconds": round(sum(attempt["wall_seconds"] for attempt in self._attempts), 1),
            "attempts": self._attempts,
        }

    def save_artifacts(self, path: Path) -> None:
        super().save_artifacts(path)
        (path / self.ACCOUNTING_FILENAME).write_text(json.dumps(self.accounting(), indent=2) + "\n")

    def cleanup(self) -> None:
        super().cleanup()
        self._stop_library()


register_agent("storytree", StorytreeAgent)
