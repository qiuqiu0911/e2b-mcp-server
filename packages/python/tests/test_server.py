import unittest
from types import SimpleNamespace

from e2b_mcp_server.session_manager import SandboxSessionManager


class FakeSandbox:
    def __init__(self, sandbox_id: str, outputs: list[tuple[list[str], list[str]]]) -> None:
        self.sandbox_id = sandbox_id
        self._outputs = outputs
        self.run_code_calls: list[str] = []

    def run_code(self, code: str) -> SimpleNamespace:
        self.run_code_calls.append(code)
        stdout, stderr = self._outputs.pop(0)
        return SimpleNamespace(logs=SimpleNamespace(stdout=stdout, stderr=stderr))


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


if __name__ == "__main__":
    unittest.main()
