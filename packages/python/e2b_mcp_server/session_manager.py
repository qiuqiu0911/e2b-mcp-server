from __future__ import annotations

import base64
import logging
import os
from dataclasses import asdict, is_dataclass
from typing import Any, Callable

from e2b_code_interpreter import Sandbox


logger = logging.getLogger("e2b-mcp-server")
MAX_SANDBOX_TIMEOUT_MS = 86_400_000


class SandboxSessionManager:
    """Manage a single reusable sandbox for the current MCP server session."""

    def __init__(
        self,
        sandbox_factory: Callable[[], Sandbox] | None = None,
        default_timeout_ms: int | None = None,
        auto_renew: bool | None = None,
    ) -> None:
        self._sandbox_factory = sandbox_factory
        self._sandbox: Sandbox | None = None
        self._default_timeout_ms = (
            self._parse_default_timeout_ms()
            if default_timeout_ms is None
            else default_timeout_ms
        )
        self._current_timeout_ms = self._default_timeout_ms
        self._auto_renew = self._parse_auto_renew() if auto_renew is None else auto_renew

    def get_or_create(self) -> tuple[Sandbox, bool]:
        sandbox, created = self._ensure_sandbox()
        if not created:
            self._renew_sandbox_timeout_if_needed(sandbox)

        return sandbox, created

    def set_sandbox_timeout(self, timeout_ms: int) -> dict[str, Any]:
        self._validate_timeout_ms(timeout_ms)
        sandbox, created = self._ensure_sandbox()
        sandbox.set_timeout(timeout_ms)
        self._current_timeout_ms = timeout_ms
        logger.info("Sandbox timeout updated in sandbox %s: %s", sandbox.sandbox_id, timeout_ms)

        return {
            "sandboxId": sandbox.sandbox_id,
            "created": created,
            "timeoutMs": timeout_ms,
        }

    def get_sandbox_info(self) -> dict[str, Any]:
        sandbox, created = self.get_or_create()
        info = sandbox.get_info()
        logger.info("Sandbox info fetched for sandbox %s", sandbox.sandbox_id)

        return {
            "sandboxId": sandbox.sandbox_id,
            "created": created,
            "info": self._serialize_value(info),
        }

    def _ensure_sandbox(self) -> tuple[Sandbox, bool]:
        if self._sandbox is None:
            self._sandbox = self._create_sandbox()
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

    def _create_sandbox(self) -> Sandbox:
        if self._sandbox_factory is None:
            return Sandbox.create(timeout=self._current_timeout_ms)

        sandbox = self._sandbox_factory()
        if self._current_timeout_ms is not None:
            sandbox.set_timeout(self._current_timeout_ms)
        return sandbox

    def _renew_sandbox_timeout_if_needed(self, sandbox: Sandbox) -> None:
        if not self._auto_renew or self._current_timeout_ms is None:
            return

        sandbox.set_timeout(self._current_timeout_ms)

    def _parse_default_timeout_ms(self) -> int | None:
        value = os.getenv("E2B_SANDBOX_TIMEOUT_MS")
        if value is None or value.strip() == "":
            return None

        try:
            timeout_ms = int(value)
        except ValueError as error:
            raise ValueError(
                f"Invalid E2B_SANDBOX_TIMEOUT_MS: {value}. "
                f"It must be an integer between 1 and {MAX_SANDBOX_TIMEOUT_MS}."
            ) from error

        self._validate_timeout_ms(timeout_ms)
        return timeout_ms

    def _parse_auto_renew(self) -> bool:
        value = os.getenv("E2B_SANDBOX_AUTO_RENEW")
        if value is None or value.strip() == "":
            return True

        normalized_value = value.strip().lower()
        if normalized_value in {"1", "true", "yes", "on"}:
            return True

        if normalized_value in {"0", "false", "no", "off"}:
            return False

        raise ValueError(
            f"Invalid E2B_SANDBOX_AUTO_RENEW: {value}. It must be a boolean value."
        )

    def _validate_timeout_ms(self, timeout_ms: int) -> None:
        if not 1 <= timeout_ms <= MAX_SANDBOX_TIMEOUT_MS:
            raise ValueError(
                f"Invalid sandbox timeout: {timeout_ms}. "
                f"It must be between 1 and {MAX_SANDBOX_TIMEOUT_MS}."
            )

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
