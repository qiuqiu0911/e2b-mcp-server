import json
import logging
from collections.abc import Sequence
from typing import Any

from dotenv import load_dotenv
from mcp.server import Server
from mcp.types import (
    Tool,
    TextContent,
    ImageContent,
    EmbeddedResource,
)

from pydantic import BaseModel, ValidationError
from e2b_mcp_server.session_manager import SandboxSessionManager


# Load environment variables
load_dotenv()

# Configure logging
logging.basicConfig(level=logging.INFO)
logger = logging.getLogger("e2b-mcp-server")


class ToolSchema(BaseModel):
    code: str


class ReadFileSchema(BaseModel):
    path: str
    encoding: str = "text"


class WriteFileSchema(BaseModel):
    path: str
    content: str
    encoding: str = "text"


class ListFilesSchema(BaseModel):
    path: str
    depth: int = 1


class DeleteFileSchema(BaseModel):
    path: str


class SandboxTimeoutSchema(BaseModel):
    timeoutMs: int


app = Server("e2b-code-mcp-server")
session_manager = SandboxSessionManager()


@app.list_tools()
async def list_tools() -> list[Tool]:
    """List available tools."""
    return [
        Tool(
            name="run_code",
            description="Run python code in a secure sandbox by E2B. Using the Jupyter Notebook syntax.",
            inputSchema=ToolSchema.model_json_schema(),
        ),
        Tool(
            name="read_file",
            description="Read a file from the current E2B sandbox session.",
            inputSchema=ReadFileSchema.model_json_schema(),
        ),
        Tool(
            name="write_file",
            description="Write a file to the current E2B sandbox session.",
            inputSchema=WriteFileSchema.model_json_schema(),
        ),
        Tool(
            name="list_files",
            description="List files in the current E2B sandbox session.",
            inputSchema=ListFilesSchema.model_json_schema(),
        ),
        Tool(
            name="delete_file",
            description="Delete a file or directory from the current E2B sandbox session.",
            inputSchema=DeleteFileSchema.model_json_schema(),
        ),
        Tool(
            name="set_sandbox_timeout",
            description="Set the timeout for the current E2B sandbox session in milliseconds.",
            inputSchema=SandboxTimeoutSchema.model_json_schema(),
        ),
    ]


@app.call_tool()
async def call_tool(name: str, arguments: Any) -> Sequence[TextContent | ImageContent | EmbeddedResource]:
    """Handle tool calls."""
    try:
        if name == "run_code":
            result = session_manager.run_code(ToolSchema.model_validate(arguments).code)
        elif name == "read_file":
            validated = ReadFileSchema.model_validate(arguments)
            result = session_manager.read_file(validated.path, validated.encoding)
        elif name == "write_file":
            validated = WriteFileSchema.model_validate(arguments)
            result = session_manager.write_file(validated.path, validated.content, validated.encoding)
        elif name == "list_files":
            validated = ListFilesSchema.model_validate(arguments)
            result = session_manager.list_files(validated.path, validated.depth)
        elif name == "delete_file":
            result = session_manager.delete_file(DeleteFileSchema.model_validate(arguments).path)
        elif name == "set_sandbox_timeout":
            timeout_ms = SandboxTimeoutSchema.model_validate(arguments).timeoutMs
            result = session_manager.set_sandbox_timeout(timeout_ms)
        else:
            raise ValueError(f"Unknown tool: {name}")
    except ValidationError as e:
        raise ValueError(f"Invalid tool arguments: {e}") from e

    return [
        TextContent(
            type="text",
            text=json.dumps(result, indent=2),
        )
    ]


async def main():
    # Import here to avoid issues with event loops
    from mcp.server.stdio import stdio_server

    async with stdio_server() as (read_stream, write_stream):
        await app.run(
            read_stream,
            write_stream,
            app.create_initialization_options(),
        )
