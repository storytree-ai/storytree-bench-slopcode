"""storytree's agent class against the pinned harness: registered, mounted behind the fence, and
accounted for. The container and the library are stood in for; nothing here calls a model."""

import json
import os
import shutil
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import yaml
from slop_code.agent_runner.agent import Agent
from slop_code.agent_runner.agents.storytree import agent as storytree
from slop_code.agent_runner.credentials import CredentialType
from slop_code.agent_runner.credentials import ProviderCredential
from slop_code.agent_runner.models import AgentError
from slop_code.agent_runner.registry import build_agent_config
from slop_code.common.llms import ModelCatalog
from slop_code.entrypoints.config.loader import resolve_environment
from slop_code.execution import Session
from slop_code.execution.assets import ResolvedStaticAsset
from slop_code.execution.runtime import RuntimeEvent
from slop_code.execution.runtime import RuntimeResult

REPO = Path(__file__).resolve().parents[2]
ROLES = ("story-author", "test-writer", "builder", "code-reviewer", "test-reviewer")


def finished(*, exit_code=0, timed_out=False, stderr=""):
    result = RuntimeResult(
        exit_code=exit_code, stdout="", stderr=stderr, setup_stdout="", setup_stderr="", elapsed=1, timed_out=timed_out
    )
    return RuntimeEvent(kind="finished", result=result)


def said(*payloads):
    return RuntimeEvent(kind="stdout", text="".join(json.dumps(payload) + "\n" for payload in payloads))


def turn(message_id, parent=None):
    usage = {"input_tokens": 1, "output_tokens": 1}
    return {
        "type": "assistant",
        "parent_tool_use_id": parent,
        "message": {"id": message_id, "role": "assistant", "content": [], "usage": usage},
    }


def result(cost, *, is_error=False, **models):
    return {
        "type": "result",
        "is_error": is_error,
        "total_cost_usd": cost,
        "usage": {"input_tokens": 1, "output_tokens": 1},
        "modelUsage": {
            name: {"inputTokens": i, "outputTokens": o, "cacheReadInputTokens": r, "cacheCreationInputTokens": w}
            for name, (i, o, r, w) in models.items()
        },
    }


class StorytreeAgentTest(unittest.TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.dir, ignore_errors=True)
        claude = self.dir / "pinned/storytree/.claude"
        (claude / "agents").mkdir(parents=True)
        (claude / "skills/review-slice").mkdir(parents=True)
        for role in ROLES:
            (claude / f"agents/{role}.md").write_text(f"---\nname: {role}\n---\nx\n")
        (claude / "skills/review-slice/SKILL.md").write_text("x\n")
        # The fence reads where this machine keeps the benchmark: a place of the test's own.
        environment = mock.patch.dict(os.environ, {"SCBENCH_HOME": str(self.dir / "scbench-home")})
        environment.start()
        self.addCleanup(environment.stop)
        os.environ.pop("SCBENCH_PROBLEMS_PATH", None)
        self.commands = []
        self.answers = []
        self.start_exit = 0

    def agent(self):
        data = yaml.safe_load((REPO / "harness/agent.yaml").read_text())
        config = build_agent_config({**data, "pinned": str(self.dir / "pinned"), "libraries": str(self.dir / "libraries")})
        credential = ProviderCredential(
            provider="claude_code_oauth",
            credential_type=CredentialType.ENV_VAR,
            value="token",
            source="CLAUDE_CODE_OAUTH_TOKEN",
            destination_key="CLAUDE_CODE_OAUTH_TOKEN",
        )
        return Agent.from_config(config, ModelCatalog.get("opus-5.5"), credential, "file_backup", False, "image", "high")

    def session(self, static_assets=None, environment=None):
        spec = environment or resolve_environment(REPO / "harness/environment.yaml")
        session = Session.from_environment_spec(spec, None, static_assets, is_agent_infer=True)
        session.prepare()
        self.addCleanup(session.cleanup)
        return session

    def set_up(self, **session):
        agent = self.agent()

        def library():
            agent._library_folder = self.dir / "library"
            agent._library_port = 5599

        agent._start_library = library
        agent.setup(self.session(**session))

        def stream(command, env, timeout=None):
            self.commands.append((command, env, timeout))
            if "claude --output-format" in command:
                yield from self.answers.pop(0)
            elif "start.mjs" in command:
                yield finished(exit_code=self.start_exit, stderr="no library")
            else:
                yield finished()

        agent.runtime.stream = stream
        return agent

    def test_the_container_gets_the_workspace_storytree_and_nothing_else(self):
        agent = self.set_up()
        volumes = agent.runtime._build_volumes()
        self.assertEqual(
            {target["bind"]: target["mode"] for target in volumes.values()},
            {
                "/workspace": "rw",
                "/tmp/agent_home/.claude": "rw",
                "/tmp/agent_home/.storytree/0.3": "rw",
                "/run/storytree-library": "rw",
                "/opt/pinned": "ro",
                "/opt/adapter": "ro",
                "/opt/fence": "ro",
            },
        )
        self.assertNotIn(str(self.dir / "library"), volumes)
        settings = json.loads((agent._trace_dir / "settings.json").read_text())
        self.assertIn("node /opt/fence/hook.mjs", json.dumps(settings["hooks"]))
        self.assertEqual(agent.runtime.user, "0:0")

    def test_a_mount_that_reaches_the_answer_key_stops_the_run_before_any_command(self):
        with mock.patch.dict(os.environ, {"SCBENCH_PROBLEMS_PATH": str(self.dir)}):
            with self.assertRaisesRegex(AgentError, "answer-key fence"):
                self.set_up()
        self.assertEqual(self.commands, [])

    def test_a_static_input_is_let_in_unless_it_is_the_problems_tests(self):
        def asset(folder):
            path = self.dir / "scbench/problems/file_backup" / folder
            path.mkdir(parents=True)
            return {"static_assets": {"a": ResolvedStaticAsset(name="a", absolute_path=path, save_path=Path("files"))}}

        self.set_up(**asset("files"))
        with self.assertRaisesRegex(AgentError, "static input"):
            self.set_up(**asset("tests"))

    def test_a_local_environment_is_refused(self):
        with self.assertRaisesRegex(AgentError, "only in a Docker environment"):
            self.set_up(environment=resolve_environment("local-py"))

    def test_an_environment_naming_the_catalog_is_refused(self):
        spec = resolve_environment(REPO / "harness/environment.yaml")
        env = spec.environment.model_copy(update={"env": {"SCBENCH_HOME": "/x"}})
        with self.assertRaisesRegex(AgentError, "SCBENCH_HOME"):
            self.set_up(environment=spec.model_copy(update={"environment": env}))

    def test_each_checkpoint_is_readied_then_run_in_the_foreground_with_the_token(self):
        agent = self.set_up()
        for number in (1, 2):
            self.commands.clear()
            self.answers = [[said(turn("m"), result(0.5, opus=(1, 1, 1, 1))), finished()]]
            self.assertFalse(agent.run_checkpoint("the task").had_error)
            agent.finish_checkpoint()
            (start, _, _), (claude, env, timeout) = self.commands[:2]
            self.assertEqual(
                start, f"node /opt/adapter/start.mjs {number} file-backup 5599 /run/storytree-library/library.sock"
            )
            self.assertIn("--model claude-opus-5-5", claude)
            self.assertNotIn("--max-turns", claude)
            self.assertEqual(env["CLAUDE_CODE_OAUTH_TOKEN"], "token")
            self.assertEqual(env["CLAUDE_CODE_EFFORT_LEVEL"], "high")
            self.assertEqual(env["CLAUDE_CODE_DISABLE_BACKGROUND_TASKS"], "1")
            self.assertNotIn("FORCE_AUTO_BACKGROUND_TASKS", env)
            self.assertEqual(timeout, 7200.0)

    def test_a_retrys_spend_is_added_to_the_first_attempts_and_subagents_are_counted(self):
        agent = self.set_up()
        self.answers = [
            [said(turn("a"), result(1.0, is_error=True, opus=(10, 20, 30, 40))), finished()],
            [said(turn("b"), turn("c", "tool"), turn("c", "tool"), result(0.5, opus=(1, 2, 3, 4), sonnet=(5, 6, 7, 8))), finished()],
        ]
        outcome = agent.run_checkpoint("the task")
        self.assertFalse(outcome.had_error, outcome.error_message)
        self.assertEqual(outcome.usage.cost, 1.5)
        self.assertEqual(outcome.usage.net_tokens.input, 16)
        agent.save_artifacts(self.dir / "artifacts")
        kept = json.loads((self.dir / "artifacts/accounting.json").read_text())
        self.assertEqual((kept["checkpoint"], kept["complete"], kept["cost_usd"]), (1, True, 1.5))
        tokens = {key: kept["tokens"][key] for key in ("input", "output", "cache_read", "cache_write")}
        self.assertEqual(tokens, {"input": 16, "output": 28, "cache_read": 40, "cache_write": 52})
        self.assertEqual((kept["session_turns"], kept["subagent_turns"], len(kept["attempts"])), (2, 1, 2))
        self.assertEqual(set(kept["attempts"][1]["models"]), {"opus", "sonnet"})

    def test_a_spent_checkpoint_is_not_retried_and_its_accounting_says_it_is_an_estimate(self):
        agent = self.set_up()
        self.answers = [[said(turn("a")), finished(timed_out=True)]]
        outcome = agent.run_checkpoint("the task")
        self.assertTrue(outcome.had_error)
        self.assertEqual(sum("claude --output-format" in command for command, _, _ in self.commands), 1)
        kept = agent.accounting()
        self.assertFalse(kept["complete"])
        self.assertTrue(kept["attempts"][0]["timed_out"])
        # One input token and one output token, at the model's $4 and $20 a million.
        self.assertAlmostEqual(kept["cost_usd"], 24e-6, places=9)

    def test_a_retry_gets_only_the_time_the_first_attempt_left(self):
        agent = self.set_up()
        self.answers = [
            [said(result(1.0, is_error=True, opus=(1, 1, 1, 1))), finished()],
            [said(result(1.0, opus=(1, 1, 1, 1))), finished()],
        ]
        # The clock moves only while Claude Code runs: 5000 seconds an attempt.
        now = 0
        stream = agent.runtime.stream

        def running(command, env, timeout=None):
            nonlocal now
            now += 5000 if "claude --output-format" in command else 0
            yield from stream(command, env, timeout)

        agent.clock = lambda: now
        agent.runtime.stream = running
        self.assertFalse(agent.run_checkpoint("the task").had_error)
        timeouts = [timeout for command, _, timeout in self.commands if "claude --output-format" in command]
        self.assertEqual(timeouts, [7200, 2200])

    def test_a_workspace_that_could_not_be_readied_fails_the_checkpoint_before_claude_runs(self):
        agent = self.set_up()
        self.start_exit = 1
        outcome = agent.run_checkpoint("the task")
        self.assertTrue(outcome.had_error)
        self.assertRegex(outcome.error_message, "(?s)could not be readied.*no library")
        self.assertFalse(any("claude --output-format" in command for command, _, _ in self.commands))

    def pin_library(self, start):
        """A pinned storytree whose Postgres is `start`, so the real host/library.mjs runs."""
        for path, text in {
            "node_modules/tsx/dist/loader.mjs": "",
            "packages/keys/src/index.ts": "export const saveKey = () => {};",
            "packages/local-postgres/src/index.ts": f"export const start = async () => {{ {start} }};",
        }.items():
            file = self.dir / "pinned/storytree" / path
            file.parent.mkdir(parents=True)
            file.write_text(text)

    def test_the_library_starts_with_a_run_and_stops_when_the_run_is_cleaned_up(self):
        self.pin_library("return { url: 'postgres://u:p@127.0.0.1:5599/d', port: 5599, stop: async () => {} };")
        agent = self.agent()
        agent.setup(self.session())
        library = agent._library
        self.assertIsNone(library.poll())
        self.assertEqual(agent._library_port, 5599)
        settings = json.loads((agent._library_folder / "home/settings.json").read_text())
        self.assertEqual(settings, {"library": {"location": "postgres", "address": "postgres://u@127.0.0.1:5599/d"}})
        agent.cleanup()
        self.assertEqual(library.returncode, 0)

    def test_a_run_refused_after_its_library_started_stops_the_library(self):
        self.pin_library("return { url: 'postgres://u:p@127.0.0.1:5599/d', port: 5599, stop: async () => {} };")
        agent = self.agent()
        started = []
        start = agent._start_library

        def kept():
            start()
            started.append(agent._library)

        agent._start_library = kept
        with mock.patch.dict(os.environ, {"SCBENCH_PROBLEMS_PATH": str(self.dir)}):
            with self.assertRaisesRegex(AgentError, "answer-key fence"):
                agent.setup(self.session())
        self.assertEqual(started[0].returncode, 0)

    def test_a_library_that_will_not_start_stops_the_run_and_says_why(self):
        self.pin_library("throw new Error('no room');")
        with self.assertRaisesRegex(AgentError, "(?s)library did not start.*no room"):
            self.agent().setup(self.session())

    def test_a_library_that_will_not_stop_is_killed(self):
        self.pin_library(
            "return { url: 'postgres://u:p@127.0.0.1:5599/d', port: 5599, stop: () => new Promise(() => {}) };"
        )
        agent = self.agent()
        agent.setup(self.session())
        library = agent._library
        with mock.patch.object(storytree, "LIBRARY_START_SECONDS", 0.5):
            agent.cleanup()
        self.assertEqual(library.wait(5), -9)

    def test_the_environment_is_the_harnesss_own_but_for_the_user(self):
        ours = yaml.safe_load((REPO / "harness/environment.yaml").read_text())
        theirs = yaml.safe_load((REPO / "slop-code-bench/configs/environments/docker-python3.12-uv.yaml").read_text())
        self.assertEqual(ours["docker"].pop("user"), "0:0")
        self.assertEqual(ours, theirs)

    def test_the_brief_holds_the_specification_and_tells_a_first_checkpoint_from_a_later_one(self):
        from jinja2 import Template

        brief = Template((REPO / "harness/brief.jinja").read_text())
        first = brief.render(spec="Copy the {{ files }}.", is_continuation=False)
        later = brief.render(spec="Copy the {{ files }}.", is_continuation=True)
        for text in (first, later):
            self.assertTrue(text.rstrip().endswith("# Specification\n\nCopy the {{ files }}."))
        self.assertIn("Make one arc for the program", first)
        self.assertNotIn("Make one arc", later)
        self.assertIn("Queue this checkpoint as a new increment", later)

    def test_the_image_adds_node_24_and_the_pinned_claude_code(self):
        docker_file = self.agent().config.get_docker_file("slop-code:python3.12")
        self.assertTrue(docker_file.startswith("FROM slop-code:python3.12\n"))
        self.assertRegex(docker_file, r"nvm install 24\.\d+\.\d+")
        self.assertIn("@anthropic-ai/claude-code@2.1.355", docker_file)


if __name__ == "__main__":
    unittest.main()
