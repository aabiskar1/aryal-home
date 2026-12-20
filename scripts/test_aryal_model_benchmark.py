"""Offline tests for the optional model benchmark. No live server is required."""

import contextlib
import io
import json
from pathlib import Path
import runpy
import sys
import tempfile
import unittest
from unittest.mock import patch

import aryal_model_benchmark as benchmark


class BenchmarkTests(unittest.TestCase):
    def test_fixture_contract_and_scoring(self):
        with contextlib.redirect_stdout(io.StringIO()):
            benchmark.self_test()

    def test_explicit_and_implicit_model_tags(self):
        installed = {"example/model:latest": {}, "example/model:q4": {}}
        self.assertEqual(
            benchmark.resolve_model_tag("example/model", installed),
            "example/model:latest",
        )
        self.assertEqual(
            benchmark.resolve_model_tag("example/model:q4", installed),
            "example/model:q4",
        )
        self.assertEqual(
            benchmark.resolve_model_tag("example/model:q8", installed),
            "example/model:q8",
        )

    def test_remote_model_and_thinking_metadata(self):
        self.assertTrue(benchmark.is_remote_model("example:model-cloud", {}, {}))
        self.assertTrue(
            benchmark.is_remote_model("example:latest", {"remote_model": "remote"}, {})
        )
        self.assertFalse(benchmark.is_remote_model("example:latest", {}, {}))
        self.assertFalse(
            benchmark.think_support({"thinking": {"values": [False]}}, True)
        )
        self.assertTrue(
            benchmark.think_support({"thinking": {"values": [False]}}, False)
        )

    def test_command_line_generates_report_for_both_modes(self):
        calls = []

        def fake_urlopen(request, timeout=10):
            self.assertTrue(request.full_url.startswith("http://127.0.0.1:11434/api/"))
            endpoint = request.full_url.rsplit("/", 1)[-1]
            data = json.loads(request.data) if request.data else {}
            if endpoint == "version":
                result = {"version": "mock"}
            elif endpoint == "tags":
                result = {
                    "models": [{"name": "example/model:latest", "digest": "mock"}]
                }
            elif endpoint == "show":
                result = {
                    "capabilities": ["thinking"],
                    "thinking": {"values": [True, False]},
                }
            elif endpoint == "ps":
                result = {
                    "models": [
                        {
                            "name": "example/model:latest",
                            "size": 2000,
                            "size_vram": 1000,
                        }
                    ]
                }
            elif endpoint == "chat":
                self.assertEqual(data["model"], "example/model:latest")
                self.assertIn(
                    data["messages"][0]["content"], benchmark.PROMPTS.values()
                )
                self.assertIsInstance(data["think"], bool)
                self.assertIn("anyOf", data["format"])
                calls.append(data)
                context = json.loads(data["messages"][1]["content"])
                answer = {"outcome": "no_action", "actions": []}
                if "goal" in context:
                    answer.update(presence=context["presence"], rationale="No change.")
                else:
                    answer["summary"] = "Proposed plan: No change."
                result = {
                    "message": {
                        "content": json.dumps(answer),
                        "thinking": "mock" if data["think"] else "",
                    },
                    "done": True,
                    "done_reason": "stop",
                }
            else:
                self.fail(f"Unexpected endpoint: {endpoint}")
            return io.BytesIO(json.dumps(result).encode())

        with tempfile.TemporaryDirectory() as tmp:
            script = Path(benchmark.__file__)
            argv = [
                str(script),
                "--url",
                "http://127.0.0.1:11434",
                "--batch",
                "smoke",
                "--models",
                "example/model",
                "example/model:latest",
                "--think",
                "both",
                "--output",
                tmp,
            ]
            with (
                patch.object(sys, "argv", argv),
                patch("urllib.request.urlopen", fake_urlopen),
                contextlib.redirect_stdout(io.StringIO()),
            ):
                runpy.run_path(str(script), run_name="__main__")
            folder = next(Path(tmp).iterdir())
            summary = json.loads((folder / "summary.json").read_text(encoding="utf-8"))
            rows = [
                json.loads(line)
                for line in (folder / "results.jsonl")
                .read_text(encoding="utf-8")
                .splitlines()
            ]
            self.assertEqual(len(calls), 12)
            self.assertEqual(sum(call["think"] for call in calls), 6)
            self.assertEqual(len(rows), 12)
            self.assertTrue(all(row["status"] == "ok" for row in rows))
            self.assertEqual(len(summary["summary"]), 2)
            self.assertNotIn("url", summary["metadata"])
            self.assertTrue((folder / "report.html").is_file())
            self.assertTrue((folder / "results.csv").is_file())


if __name__ == "__main__":
    unittest.main()
