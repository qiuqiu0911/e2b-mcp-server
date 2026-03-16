import base64
import os
import unittest
from datetime import datetime
from types import SimpleNamespace
from unittest.mock import patch

from e2b_mcp_server.session_manager import SandboxSessionManager


class FakeFileInfo:
    def __init__(self, name: str, path: str, type_: str = "file") -> None:
        self.name = name
        self.path = path
        self.type = SimpleNamespace(value=type_)


class FakeEntryInfo(FakeFileInfo):
    def __init__(self, name: str, path: str, type_: str = "file") -> None:
        super().__init__(name, path, type_)
        self.size = 7
        self.mode = 0o644
        self.permissions = "rw-r--r--"
        self.owner = "user"
        self.group = "group"
        self.modified_time = datetime(2026, 3, 16, 12, 0, 0)
        self.symlink_target = None


class FakeFilesystem:
    def __init__(self) -> None:
        self.write_calls: list[tuple[str, object]] = []
        self.read_calls: list[tuple[str, str]] = []
        self.list_calls: list[tuple[str, int]] = []
        self.remove_calls: list[str] = []

    def write(self, path: str, data: object) -> FakeFileInfo:
        self.write_calls.append((path, data))
        return FakeFileInfo(name=path.rsplit("/", 1)[-1], path=path)

    def read(self, path: str, format: str = "text") -> object:
        self.read_calls.append((path, format))
        if format == "bytes":
            return b"\x00\x01test"
        return "hello sandbox"

    def list(self, path: str, depth: int = 1) -> list[FakeEntryInfo]:
        self.list_calls.append((path, depth))
        return [FakeEntryInfo(name="notes.txt", path=f"{path}/notes.txt")]

    def remove(self, path: str) -> None:
        self.remove_calls.append(path)


class FakeSandbox:
    def __init__(self, sandbox_id: str, outputs: list[tuple[list[str], list[str]]]) -> None:
        self.sandbox_id = sandbox_id
        self._outputs = outputs
        self.run_code_calls: list[str] = []
        self.set_timeout_calls: list[int] = []
        self.files = FakeFilesystem()

    def run_code(self, code: str) -> SimpleNamespace:
        self.run_code_calls.append(code)
        stdout, stderr = self._outputs.pop(0)
        return SimpleNamespace(logs=SimpleNamespace(stdout=stdout, stderr=stderr))

    def set_timeout(self, timeout: int) -> None:
        self.set_timeout_calls.append(timeout)


class SandboxSessionManagerTest(unittest.TestCase):
    def test_reuses_sandbox_and_returns_same_id(self) -> None:
        created_sandboxes: list[FakeSandbox] = []

        def sandbox_factory() -> FakeSandbox:
            sandbox = FakeSandbox(
                sandbox_id="sbx-123",
                outputs=[(["first"], []), (["second"], [])],
            )
            created_sandboxes.append(sandbox)
            return sandbox

        manager = SandboxSessionManager(sandbox_factory=sandbox_factory)

        first_result = manager.run_code("print('first')")
        second_result = manager.run_code("print('second')")

        self.assertEqual(1, len(created_sandboxes))
        self.assertEqual("sbx-123", first_result["sandboxId"])
        self.assertTrue(first_result["created"])
        self.assertEqual("sbx-123", second_result["sandboxId"])
        self.assertFalse(second_result["created"])
        self.assertEqual(
            ["print('first')", "print('second')"],
            created_sandboxes[0].run_code_calls,
        )
        self.assertEqual([], created_sandboxes[0].set_timeout_calls)

    def test_auto_renews_sandbox_timeout_on_reuse(self) -> None:
        sandbox = FakeSandbox(
            sandbox_id="sbx-123",
            outputs=[(["first"], []), (["second"], [])],
        )
        manager = SandboxSessionManager(
            sandbox_factory=lambda: sandbox,
            default_timeout_ms=600_000,
            auto_renew=True,
        )

        first_result = manager.run_code("print('first')")
        second_result = manager.run_code("print('second')")

        self.assertTrue(first_result["created"])
        self.assertFalse(second_result["created"])
        self.assertEqual([600_000, 600_000], sandbox.set_timeout_calls)

    def test_set_sandbox_timeout_updates_follow_up_renewal_timeout(self) -> None:
        sandbox = FakeSandbox(
            sandbox_id="sbx-123",
            outputs=[(["done"], [])],
        )
        manager = SandboxSessionManager(
            sandbox_factory=lambda: sandbox,
            default_timeout_ms=600_000,
            auto_renew=True,
        )

        timeout_result = manager.set_sandbox_timeout(300_000)
        run_result = manager.run_code("print('done')")

        self.assertTrue(timeout_result["created"])
        self.assertFalse(run_result["created"])
        self.assertEqual(300_000, timeout_result["timeoutMs"])
        self.assertEqual([600_000, 300_000, 300_000], sandbox.set_timeout_calls)

    def test_disables_auto_renew_when_configured(self) -> None:
        sandbox = FakeSandbox(
            sandbox_id="sbx-123",
            outputs=[(["first"], []), (["second"], [])],
        )
        manager = SandboxSessionManager(
            sandbox_factory=lambda: sandbox,
            default_timeout_ms=600_000,
            auto_renew=False,
        )

        manager.run_code("print('first')")
        manager.run_code("print('second')")

        self.assertEqual([600_000], sandbox.set_timeout_calls)

    def test_reads_timeout_settings_from_environment(self) -> None:
        sandbox = FakeSandbox(
            sandbox_id="sbx-123",
            outputs=[(["first"], []), (["second"], [])],
        )

        with patch.dict(
            os.environ,
            {
                "E2B_SANDBOX_TIMEOUT_MS": "600000",
                "E2B_SANDBOX_AUTO_RENEW": "false",
            },
            clear=False,
        ):
            manager = SandboxSessionManager(sandbox_factory=lambda: sandbox)

        manager.run_code("print('first')")
        manager.run_code("print('second')")

        self.assertEqual([600_000], sandbox.set_timeout_calls)

    def test_write_file_supports_text_and_base64(self) -> None:
        sandbox = FakeSandbox(sandbox_id="sbx-123", outputs=[])
        manager = SandboxSessionManager(sandbox_factory=lambda: sandbox)

        text_result = manager.write_file("/tmp/hello.txt", "hello")
        binary_result = manager.write_file(
            "/tmp/blob.bin",
            base64.b64encode(b"\x00\x01test").decode("ascii"),
            "base64",
        )

        self.assertTrue(text_result["created"])
        self.assertEqual("/tmp/hello.txt", text_result["file"]["path"])
        self.assertEqual(
            [
                ("/tmp/hello.txt", "hello"),
                ("/tmp/blob.bin", b"\x00\x01test"),
            ],
            sandbox.files.write_calls,
        )
        self.assertFalse(binary_result["created"])

    def test_read_file_supports_text_and_base64(self) -> None:
        sandbox = FakeSandbox(sandbox_id="sbx-123", outputs=[])
        manager = SandboxSessionManager(sandbox_factory=lambda: sandbox)

        text_result = manager.read_file("/tmp/hello.txt")
        binary_result = manager.read_file("/tmp/blob.bin", "base64")

        self.assertEqual("hello sandbox", text_result["content"])
        self.assertEqual(
            base64.b64encode(b"\x00\x01test").decode("ascii"),
            binary_result["content"],
        )
        self.assertEqual(
            [
                ("/tmp/hello.txt", "text"),
                ("/tmp/blob.bin", "bytes"),
            ],
            sandbox.files.read_calls,
        )

    def test_list_and_delete_file(self) -> None:
        sandbox = FakeSandbox(sandbox_id="sbx-123", outputs=[])
        manager = SandboxSessionManager(sandbox_factory=lambda: sandbox)

        list_result = manager.list_files("/workspace", depth=2)
        delete_result = manager.delete_file("/workspace/notes.txt")

        self.assertEqual([("/workspace", 2)], sandbox.files.list_calls)
        self.assertEqual("/workspace/notes.txt", list_result["entries"][0]["path"])
        self.assertEqual("2026-03-16T12:00:00", list_result["entries"][0]["modified_time"])
        self.assertEqual(["/workspace/notes.txt"], sandbox.files.remove_calls)
        self.assertTrue(delete_result["deleted"])


if __name__ == "__main__":
    unittest.main()
