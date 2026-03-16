from __future__ import annotations

import logging
from typing import Any, Callable

from e2b_code_interpreter import Sandbox


logger = logging.getLogger("e2b-mcp-server")


class SandboxSessionManager:
    """Manage a single reusable sandbox for the current MCP server session."""

    def __init__(self, sandbox_factory: Callable[[], Sandbox] | None = None) -> None:
        self._sandbox_factory = sandbox_factory or Sandbox.create
        self._sandbox: Sandbox | None = None

    def get_or_create(self) -> tuple[Sandbox, bool]:
        if self._sandbox is None:
            self._sandbox = self._sandbox_factory()
            return self._sandbox, True

        return self._sandbox, False

    def run_code(self, code: str) -> dict[str, Any]:
        sandbox, created = self.get_or_create()
        execution = sandbox.run_code(code)
        logger.info("Execution completed in sandbox %s", sandbox.sandbox_id)

        return {
            "sandboxId": sandbox.sandbox_id,
            "created": created,
            "stdout": execution.logs.stdout,
            "stderr": execution.logs.stderr,
        }
