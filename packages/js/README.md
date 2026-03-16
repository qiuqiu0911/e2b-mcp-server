# E2B MCP Server (JavaScript)

A Model Context Protocol server for running code in a secure sandbox by [E2B](https://e2b.dev).

## Sandbox Lifecycle

The server keeps a single E2B sandbox and reuses it across tool calls until it is released.

You can configure the default sandbox lifetime with the `E2B_SANDBOX_TIMEOUT_MS` environment variable.
When a timeout is configured, sandbox-backed tool calls automatically renew the current sandbox timeout by default.
Set `E2B_SANDBOX_AUTO_RENEW=false` to disable this behavior.

```json
{
  "mcpServers": {
    "e2b-server": {
      "command": "npx",
      "args": ["-y", "@e2b/mcp-server"],
      "env": {
        "E2B_API_KEY": "${e2bApiKey}",
        "E2B_SANDBOX_TIMEOUT_MS": "600000",
        "E2B_SANDBOX_AUTO_RENEW": "true"
      }
    }
  }
}
```

The server also exposes these lifecycle tools:

- `create_sandbox`: create and switch to a new sandbox
- `connect_sandbox`: connect to an existing sandbox by ID
- `list_sandboxes`: list running sandboxes
- `get_sandbox_info`: get sandbox metadata and expiration details
- `get_sandbox_metrics`: get CPU, memory, and disk metrics
- `is_sandbox_running`: check whether the current sandbox is alive
- `set_sandbox_timeout`: update the current sandbox timeout in milliseconds
- `release_sandbox`: kill and release the current sandbox immediately

## Capabilities

The MCP server now exposes the main SDK capability groups:

- Code execution: `run_code`
- Filesystem: `read_file`, `write_file`, `list_files`, `make_directory`, `rename_entry`, `path_exists`, `get_path_info`, `delete_file`
- Commands and processes: `run_command`, `list_processes`, `connect_process`, `send_stdin`, `get_process_output`, `wait_process`, `disconnect_process`, `kill_process`
- PTY: `create_pty`, `send_pty_input`, `resize_pty`
- Sandbox networking and file URLs: `get_host`, `get_upload_url`, `get_download_url`

## Process Management

Background commands, connected commands, and created PTYs are tracked in the MCP server process.

- `get_process_output`, `wait_process`, `disconnect_process`, and `kill_process` only work for processes managed by the current MCP session
- Releasing or replacing the sandbox clears all managed process handles
- PTY output is buffered as UTF-8 text in the MCP server

## Development

Install dependencies:
```
pnpm install
```

Build the server:
```
pnpm build
```

For development with auto-rebuild:
```
pnpm watch
```

## Installation

To use with Claude Desktop, add the server config:

On MacOS: `~/Library/Application Support/Claude/claude_desktop_config.json`
On Windows: `%APPDATA%/Claude/claude_desktop_config.json`

```json
{
  "mcpServers": {
    "e2b-server": {
      "command": "npx",
      "args": ["-y", "@e2b/mcp-server"],
      "env": { "E2B_API_KEY": "${e2bApiKey}" }
    }
  }
}
```

### Debugging

Since MCP servers communicate over stdio, debugging can be challenging. We recommend using the [MCP Inspector](https://github.com/modelcontextprotocol/inspector), which is available as a package script:

```
pnpm inspector
```

The Inspector will provide a URL to access debugging tools in your browser.
