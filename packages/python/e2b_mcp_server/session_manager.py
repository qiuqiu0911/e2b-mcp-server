from __future__ import annotations

import base64
import logging
from dataclasses import asdict, is_dataclass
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

    def write_file(self, path: str, content: str, encoding: str = "text") -> dict[str, Any]:
        sandbox, created = self.get_or_create()
        data = content if encoding == "text" else base64.b64decode(content)
        info = sandbox.files.write(path, data)
        logger.info("File written in sandbox %s: %s", sandbox.sandbox_id, path)

        return {
            "sandboxId": sandbox.sandbox_id,
            "created": created,
            "file": self._serialize_value(info),
        }

    def read_file(self, path: str, encoding: str = "text") -> dict[str, Any]:
        sandbox, created = self.get_or_create()
        if encoding == "text":
            content = sandbox.files.read(path, format="text")
        else:
            content = base64.b64encode(sandbox.files.read(path, format="bytes")).decode("ascii")

        logger.info("File read in sandbox %s: %s", sandbox.sandbox_id, path)
        return {
            "sandboxId": sandbox.sandbox_id,
            "created": created,
            "path": path,
            "encoding": encoding,
            "content": content,
        }

    def list_files(self, path: str, depth: int = 1) -> dict[str, Any]:
        sandbox, created = self.get_or_create()
        entries = sandbox.files.list(path, depth=depth)
        logger.info("Files listed in sandbox %s: %s", sandbox.sandbox_id, path)

        return {
            "sandboxId": sandbox.sandbox_id,
            "created": created,
            "path": path,
            "entries": [self._serialize_value(entry) for entry in entries],
        }

    def delete_file(self, path: str) -> dict[str, Any]:
        sandbox, created = self.get_or_create()
        sandbox.files.remove(path)
        logger.info("File removed in sandbox %s: %s", sandbox.sandbox_id, path)

        return {
            "sandboxId": sandbox.sandbox_id,
            "created": created,
            "path": path,
            "deleted": True,
        }

    def _serialize_value(self, value: Any) -> Any:
        if isinstance(value, dict):
            return {key: self._serialize_value(item) for key, item in value.items()}

        if is_dataclass(value):
            return self._serialize_value(asdict(value))

        if isinstance(value, list):
            return [self._serialize_value(item) for item in value]

        if hasattr(value, "value"):
            return value.value

        if hasattr(value, "isoformat"):
            return value.isoformat()

        if hasattr(value, "__dict__"):
            return {
                key: self._serialize_value(item)
                for key, item in vars(value).items()
                if not key.startswith("_")
            }

        return value
