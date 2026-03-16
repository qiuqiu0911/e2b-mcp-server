#!/usr/bin/env node
import { Sandbox } from "@e2b/code-interpreter";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ErrorCode,
  ListToolsRequestSchema,
  McpError,
} from "@modelcontextprotocol/sdk/types.js";
import dotenv from "dotenv";
import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";

dotenv.config();

const MAX_SANDBOX_TIMEOUT_MS = 86_400_000;
const DEFAULT_AUTO_RENEW_SANDBOX = true;
const EMPTY_INPUT_SCHEMA = z.object({});
const STRING_RECORD_SCHEMA = z.record(z.string());
const USERNAME_SCHEMA = z.enum(["root", "user"]);
const OPTIONAL_COMMAND_OPTIONS_SCHEMA = z.object({
  cwd: z.string().optional(),
  user: USERNAME_SCHEMA.optional(),
  envs: STRING_RECORD_SCHEMA.optional(),
  timeoutMs: z.number().int().min(1).optional(),
  requestTimeoutMs: z.number().int().min(1).optional(),
});

const runCodeSchema = z.object({
  code: z.string(),
  language: z.string().optional(),
  timeoutMs: z.number().int().min(1).optional(),
  requestTimeoutMs: z.number().int().min(1).optional(),
  envs: STRING_RECORD_SCHEMA.optional(),
});

const readFileSchema = z.object({
  path: z.string(),
  encoding: z.enum(["text", "base64"]).default("text"),
});

const writeFileSchema = z.object({
  path: z.string(),
  content: z.string(),
  encoding: z.enum(["text", "base64"]).default("text"),
});

const listFilesSchema = z.object({
  path: z.string(),
  depth: z.number().int().min(1).default(1),
});

const deleteFileSchema = z.object({
  path: z.string(),
});

const makeDirectorySchema = z.object({
  path: z.string(),
});

const renameEntrySchema = z.object({
  oldPath: z.string(),
  newPath: z.string(),
});

const pathInfoSchema = z.object({
  path: z.string(),
});

const sandboxTimeoutSchema = z.object({
  timeoutMs: z.number().int().min(1).max(MAX_SANDBOX_TIMEOUT_MS),
  requestTimeoutMs: z.number().int().min(1).optional(),
});

const createSandboxSchema = z.object({
  template: z.string().optional(),
  timeoutMs: z.number().int().min(1).max(MAX_SANDBOX_TIMEOUT_MS).optional(),
  metadata: STRING_RECORD_SCHEMA.optional(),
  envs: STRING_RECORD_SCHEMA.optional(),
  secure: z.boolean().optional(),
  allowInternetAccess: z.boolean().optional(),
  requestTimeoutMs: z.number().int().min(1).optional(),
});

const connectSandboxSchema = z.object({
  sandboxId: z.string(),
  requestTimeoutMs: z.number().int().min(1).optional(),
});

const sandboxMetricsSchema = z.object({
  start: z.string().datetime().optional(),
  end: z.string().datetime().optional(),
  requestTimeoutMs: z.number().int().min(1).optional(),
});

const listSandboxesSchema = z.object({
  metadata: STRING_RECORD_SCHEMA.optional(),
  requestTimeoutMs: z.number().int().min(1).optional(),
});

const portSchema = z.object({
  port: z.number().int().min(1).max(65535),
});

const sandboxUploadUrlSchema = z.object({
  path: z.string().optional(),
  useSignatureExpiration: z.number().int().min(1).optional(),
  user: USERNAME_SCHEMA.optional(),
});

const sandboxDownloadUrlSchema = z.object({
  path: z.string(),
  useSignatureExpiration: z.number().int().min(1).optional(),
  user: USERNAME_SCHEMA.optional(),
});

const runCommandSchema = OPTIONAL_COMMAND_OPTIONS_SCHEMA.extend({
  cmd: z.string(),
  background: z.boolean().default(false),
});

const processPidSchema = z.object({
  pid: z.number().int().positive(),
  requestTimeoutMs: z.number().int().min(1).optional(),
});

const processInputSchema = z.object({
  pid: z.number().int().positive(),
  data: z.string(),
  requestTimeoutMs: z.number().int().min(1).optional(),
});

const connectProcessSchema = z.object({
  pid: z.number().int().positive(),
  timeoutMs: z.number().int().min(1).optional(),
  requestTimeoutMs: z.number().int().min(1).optional(),
});

const createPtySchema = OPTIONAL_COMMAND_OPTIONS_SCHEMA.extend({
  cols: z.number().int().min(1),
  rows: z.number().int().min(1),
});

const resizePtySchema = z.object({
  pid: z.number().int().positive(),
  cols: z.number().int().min(1),
  rows: z.number().int().min(1),
  requestTimeoutMs: z.number().int().min(1).optional(),
});

type ToolSchema = z.ZodTypeAny;
type ProcessResult = {
  exitCode: number;
  error?: string;
  stdout: string;
  stderr: string;
};
type ProcessHandle = {
  pid: number;
  stdout: string;
  stderr: string;
  exitCode?: number;
  error?: string;
  wait(): Promise<ProcessResult>;
  disconnect(): Promise<void>;
  kill(): Promise<boolean>;
};
type ManagedProcess = {
  kind: "command" | "pty";
  handle: ProcessHandle;
  ptyOutput: string[];
};
type ToolDefinition = {
  name: string;
  description: string;
  inputSchema: ToolSchema;
};

const TOOL_DEFINITIONS: ToolDefinition[] = [
  {
    name: "create_sandbox",
    description: "Create a new E2B sandbox and replace the current session sandbox.",
    inputSchema: createSandboxSchema,
  },
  {
    name: "connect_sandbox",
    description: "Connect to an existing E2B sandbox and replace the current session sandbox.",
    inputSchema: connectSandboxSchema,
  },
  {
    name: "list_sandboxes",
    description: "List running E2B sandboxes.",
    inputSchema: listSandboxesSchema,
  },
  {
    name: "get_sandbox_info",
    description: "Get metadata and lifecycle information for the current E2B sandbox.",
    inputSchema: EMPTY_INPUT_SCHEMA,
  },
  {
    name: "get_sandbox_metrics",
    description: "Get CPU, memory, and disk metrics for the current E2B sandbox.",
    inputSchema: sandboxMetricsSchema,
  },
  {
    name: "is_sandbox_running",
    description: "Check whether the current E2B sandbox is still running.",
    inputSchema: EMPTY_INPUT_SCHEMA,
  },
  {
    name: "set_sandbox_timeout",
    description: "Set the timeout for the current E2B sandbox session in milliseconds.",
    inputSchema: sandboxTimeoutSchema,
  },
  {
    name: "release_sandbox",
    description: "Kill and release the current E2B sandbox session.",
    inputSchema: EMPTY_INPUT_SCHEMA,
  },
  {
    name: "get_host",
    description: "Get the externally reachable host URL for a sandbox port.",
    inputSchema: portSchema,
  },
  {
    name: "get_upload_url",
    description: "Get a signed upload URL for a sandbox file path.",
    inputSchema: sandboxUploadUrlSchema,
  },
  {
    name: "get_download_url",
    description: "Get a signed download URL for a sandbox file path.",
    inputSchema: sandboxDownloadUrlSchema,
  },
  {
    name: "run_code",
    description:
      "Run code in the E2B code interpreter sandbox. Python is used unless a language is provided.",
    inputSchema: runCodeSchema,
  },
  {
    name: "read_file",
    description: "Read a file from the current E2B sandbox session.",
    inputSchema: readFileSchema,
  },
  {
    name: "write_file",
    description: "Write a file to the current E2B sandbox session.",
    inputSchema: writeFileSchema,
  },
  {
    name: "list_files",
    description: "List files in the current E2B sandbox session.",
    inputSchema: listFilesSchema,
  },
  {
    name: "make_directory",
    description: "Create a directory in the current E2B sandbox session.",
    inputSchema: makeDirectorySchema,
  },
  {
    name: "rename_entry",
    description: "Rename a file or directory in the current E2B sandbox session.",
    inputSchema: renameEntrySchema,
  },
  {
    name: "path_exists",
    description: "Check whether a file or directory exists in the current E2B sandbox session.",
    inputSchema: pathInfoSchema,
  },
  {
    name: "get_path_info",
    description: "Get metadata for a file or directory in the current E2B sandbox session.",
    inputSchema: pathInfoSchema,
  },
  {
    name: "delete_file",
    description: "Delete a file or directory from the current E2B sandbox session.",
    inputSchema: deleteFileSchema,
  },
  {
    name: "run_command",
    description: "Run a shell command in the current E2B sandbox session.",
    inputSchema: runCommandSchema,
  },
  {
    name: "list_processes",
    description: "List running commands and PTYs in the current E2B sandbox session.",
    inputSchema: EMPTY_INPUT_SCHEMA,
  },
  {
    name: "connect_process",
    description: "Attach to a running command process in the current E2B sandbox session.",
    inputSchema: connectProcessSchema,
  },
  {
    name: "send_stdin",
    description: "Send stdin input to a running command process.",
    inputSchema: processInputSchema,
  },
  {
    name: "get_process_output",
    description: "Get buffered output for a managed command or PTY process.",
    inputSchema: processPidSchema,
  },
  {
    name: "wait_process",
    description: "Wait for a managed command or PTY process to finish.",
    inputSchema: processPidSchema,
  },
  {
    name: "disconnect_process",
    description: "Disconnect from a managed command or PTY process without killing it.",
    inputSchema: processPidSchema,
  },
  {
    name: "kill_process",
    description: "Kill a managed command or PTY process.",
    inputSchema: processPidSchema,
  },
  {
    name: "create_pty",
    description: "Create a PTY in the current E2B sandbox session.",
    inputSchema: createPtySchema,
  },
  {
    name: "send_pty_input",
    description: "Send input to a managed PTY.",
    inputSchema: processInputSchema,
  },
  {
    name: "resize_pty",
    description: "Resize a managed PTY.",
    inputSchema: resizePtySchema,
  },
];

class E2BServer {
  private server: Server;
  private sandbox: Sandbox | null = null;
  private defaultSandboxTimeoutMs: number | undefined;
  private currentSandboxTimeoutMs: number | undefined;
  private autoRenewSandbox: boolean;
  private managedProcesses = new Map<number, ManagedProcess>();

  constructor() {
    this.defaultSandboxTimeoutMs = this.parseDefaultSandboxTimeoutMs();
    this.currentSandboxTimeoutMs = this.defaultSandboxTimeoutMs;
    this.autoRenewSandbox = this.parseAutoRenewSandbox();
    this.server = new Server(
      {
        name: "e2b-mcp-server",
        version: "0.1.0",
      },
      {
        capabilities: {
          resources: {},
          tools: {},
        },
      }
    );

    this.setupHandlers();
    this.setupErrorHandling();
  }

  private setupErrorHandling(): void {
    this.server.onerror = (error) => {
      console.error("[MCP Error]", error);
    };

    process.on("SIGINT", async () => {
      await this.releaseSandbox();
      await this.server.close();
      process.exit(0);
    });
  }

  private setupHandlers(): void {
    this.server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: TOOL_DEFINITIONS.map((tool) => ({
        name: tool.name,
        description: tool.description,
        inputSchema: zodToJsonSchema(tool.inputSchema),
      })),
    }));

    this.server.setRequestHandler(CallToolRequestSchema, async (request) => {
      const result = await this.handleToolCall(
        request.params.name,
        request.params.arguments
      );

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(result, null, 2),
          },
        ],
      };
    });
  }

  private async handleToolCall(
    name: string,
    arguments_: unknown
  ): Promise<Record<string, unknown>> {
    switch (name) {
      case "create_sandbox":
        return await this.handleCreateSandbox(arguments_);
      case "connect_sandbox":
        return await this.handleConnectSandbox(arguments_);
      case "list_sandboxes":
        return await this.handleListSandboxes(arguments_);
      case "release_sandbox":
        return await this.handleReleaseSandbox();
      default:
        return await this.handleSandboxToolCall(name, arguments_);
    }
  }

  private async handleSandboxToolCall(
    name: string,
    arguments_: unknown
  ): Promise<Record<string, unknown>> {
    const { sandbox, created } = await this.getOrCreateSandbox();

    switch (name) {
      case "get_sandbox_info":
        return await this.handleGetSandboxInfo(sandbox, created, arguments_);
      case "get_sandbox_metrics":
        return await this.handleGetSandboxMetrics(sandbox, created, arguments_);
      case "is_sandbox_running":
        return await this.handleIsSandboxRunning(sandbox, created, arguments_);
      case "set_sandbox_timeout":
        return await this.handleSetSandboxTimeout(sandbox, created, arguments_);
      case "get_host":
        return await this.handleGetHost(sandbox, created, arguments_);
      case "get_upload_url":
        return await this.handleGetUploadUrl(sandbox, created, arguments_);
      case "get_download_url":
        return await this.handleGetDownloadUrl(sandbox, created, arguments_);
      case "run_code":
        return await this.handleRunCode(sandbox, created, arguments_);
      case "read_file":
        return await this.handleReadFile(sandbox, created, arguments_);
      case "write_file":
        return await this.handleWriteFile(sandbox, created, arguments_);
      case "list_files":
        return await this.handleListFiles(sandbox, created, arguments_);
      case "make_directory":
        return await this.handleMakeDirectory(sandbox, created, arguments_);
      case "rename_entry":
        return await this.handleRenameEntry(sandbox, created, arguments_);
      case "path_exists":
        return await this.handlePathExists(sandbox, created, arguments_);
      case "get_path_info":
        return await this.handleGetPathInfo(sandbox, created, arguments_);
      case "delete_file":
        return await this.handleDeleteFile(sandbox, created, arguments_);
      case "run_command":
        return await this.handleRunCommand(sandbox, created, arguments_);
      case "list_processes":
        return await this.handleListProcesses(sandbox, created, arguments_);
      case "connect_process":
        return await this.handleConnectProcess(sandbox, created, arguments_);
      case "send_stdin":
        return await this.handleSendStdin(sandbox, created, arguments_);
      case "get_process_output":
        return await this.handleGetProcessOutput(created, arguments_);
      case "wait_process":
        return await this.handleWaitProcess(created, arguments_);
      case "disconnect_process":
        return await this.handleDisconnectProcess(created, arguments_);
      case "kill_process":
        return await this.handleKillProcess(created, arguments_);
      case "create_pty":
        return await this.handleCreatePty(sandbox, created, arguments_);
      case "send_pty_input":
        return await this.handleSendPtyInput(sandbox, created, arguments_);
      case "resize_pty":
        return await this.handleResizePty(sandbox, created, arguments_);
      default:
        throw new McpError(ErrorCode.MethodNotFound, `Unknown tool: ${name}`);
    }
  }

  private async handleCreateSandbox(
    arguments_: unknown
  ): Promise<Record<string, unknown>> {
    const parsed = createSandboxSchema.safeParse(arguments_);
    if (!parsed.success) {
      throw new McpError(ErrorCode.InvalidParams, "Invalid create sandbox arguments");
    }

    await this.replaceSandbox(null);
    const sandbox = await this.createSandbox(parsed.data);
    await this.replaceSandbox(sandbox);
    this.currentSandboxTimeoutMs =
      parsed.data.timeoutMs ?? this.defaultSandboxTimeoutMs;

    return {
      sandboxId: sandbox.sandboxId,
      created: true,
      replaced: true,
    };
  }

  private async handleConnectSandbox(
    arguments_: unknown
  ): Promise<Record<string, unknown>> {
    const parsed = connectSandboxSchema.safeParse(arguments_);
    if (!parsed.success) {
      throw new McpError(
        ErrorCode.InvalidParams,
        "Invalid connect sandbox arguments"
      );
    }

    await this.replaceSandbox(null);
    const sandbox = await Sandbox.connect(parsed.data.sandboxId, {
      requestTimeoutMs: parsed.data.requestTimeoutMs,
    });
    await this.replaceSandbox(sandbox);
    this.currentSandboxTimeoutMs = this.defaultSandboxTimeoutMs;

    return {
      sandboxId: sandbox.sandboxId,
      connected: true,
      replaced: true,
    };
  }

  private async handleListSandboxes(
    arguments_: unknown
  ): Promise<Record<string, unknown>> {
    const parsed = listSandboxesSchema.safeParse(arguments_);
    if (!parsed.success) {
      throw new McpError(ErrorCode.InvalidParams, "Invalid list sandboxes arguments");
    }

    const sandboxes = await Sandbox.list({
      query:
        parsed.data.metadata === undefined
          ? undefined
          : { metadata: parsed.data.metadata },
      requestTimeoutMs: parsed.data.requestTimeoutMs,
    });
    return {
      sandboxes,
    };
  }

  private async handleReleaseSandbox(): Promise<Record<string, unknown>> {
    const sandboxId = this.sandbox?.sandboxId ?? null;
    const released = await this.releaseSandbox();
    return {
      sandboxId,
      released,
    };
  }

  private async handleGetSandboxInfo(
    sandbox: Sandbox,
    created: boolean,
    arguments_: unknown
  ): Promise<Record<string, unknown>> {
    this.assertEmptyInput(arguments_, "Invalid sandbox info arguments");
    const info = await sandbox.getInfo();
    return {
      sandboxId: sandbox.sandboxId,
      created,
      info,
    };
  }

  private async handleGetSandboxMetrics(
    sandbox: Sandbox,
    created: boolean,
    arguments_: unknown
  ): Promise<Record<string, unknown>> {
    const parsed = sandboxMetricsSchema.safeParse(arguments_);
    if (!parsed.success) {
      throw new McpError(
        ErrorCode.InvalidParams,
        "Invalid sandbox metrics arguments"
      );
    }

    const metrics = await sandbox.getMetrics({
      start: parsed.data.start,
      end: parsed.data.end,
      requestTimeoutMs: parsed.data.requestTimeoutMs,
    });
    return {
      sandboxId: sandbox.sandboxId,
      created,
      metrics,
    };
  }

  private async handleIsSandboxRunning(
    sandbox: Sandbox,
    created: boolean,
    arguments_: unknown
  ): Promise<Record<string, unknown>> {
    this.assertEmptyInput(arguments_, "Invalid sandbox status arguments");
    const running = await sandbox.isRunning();
    return {
      sandboxId: sandbox.sandboxId,
      created,
      running,
    };
  }

  private async handleSetSandboxTimeout(
    sandbox: Sandbox,
    created: boolean,
    arguments_: unknown
  ): Promise<Record<string, unknown>> {
    const parsed = sandboxTimeoutSchema.safeParse(arguments_);
    if (!parsed.success) {
      throw new McpError(
        ErrorCode.InvalidParams,
        "Invalid sandbox timeout arguments"
      );
    }

    await sandbox.setTimeout(parsed.data.timeoutMs, {
      requestTimeoutMs: parsed.data.requestTimeoutMs,
    });
    this.currentSandboxTimeoutMs = parsed.data.timeoutMs;
    return {
      sandboxId: sandbox.sandboxId,
      created,
      timeoutMs: parsed.data.timeoutMs,
    };
  }

  private async handleGetHost(
    sandbox: Sandbox,
    created: boolean,
    arguments_: unknown
  ): Promise<Record<string, unknown>> {
    const parsed = portSchema.safeParse(arguments_);
    if (!parsed.success) {
      throw new McpError(ErrorCode.InvalidParams, "Invalid port arguments");
    }

    return {
      sandboxId: sandbox.sandboxId,
      created,
      port: parsed.data.port,
      host: sandbox.getHost(parsed.data.port),
    };
  }

  private async handleGetUploadUrl(
    sandbox: Sandbox,
    created: boolean,
    arguments_: unknown
  ): Promise<Record<string, unknown>> {
    const parsed = sandboxUploadUrlSchema.safeParse(arguments_);
    if (!parsed.success) {
      throw new McpError(ErrorCode.InvalidParams, "Invalid upload URL arguments");
    }

    const url = await sandbox.uploadUrl(parsed.data.path, {
      useSignatureExpiration: parsed.data.useSignatureExpiration,
      user: parsed.data.user,
    });
    return {
      sandboxId: sandbox.sandboxId,
      created,
      path: parsed.data.path ?? null,
      url,
    };
  }

  private async handleGetDownloadUrl(
    sandbox: Sandbox,
    created: boolean,
    arguments_: unknown
  ): Promise<Record<string, unknown>> {
    const parsed = sandboxDownloadUrlSchema.safeParse(arguments_);
    if (!parsed.success) {
      throw new McpError(
        ErrorCode.InvalidParams,
        "Invalid download URL arguments"
      );
    }

    const url = await sandbox.downloadUrl(parsed.data.path, {
      useSignatureExpiration: parsed.data.useSignatureExpiration,
      user: parsed.data.user,
    });
    return {
      sandboxId: sandbox.sandboxId,
      created,
      path: parsed.data.path,
      url,
    };
  }

  private async handleRunCode(
    sandbox: Sandbox,
    created: boolean,
    arguments_: unknown
  ): Promise<Record<string, unknown>> {
    const parsed = runCodeSchema.safeParse(arguments_);
    if (!parsed.success) {
      throw new McpError(
        ErrorCode.InvalidParams,
        "Invalid code interpreter arguments"
      );
    }

    const { results, logs } = await sandbox.runCode(parsed.data.code, {
      language: parsed.data.language,
      envs: parsed.data.envs,
      timeoutMs: parsed.data.timeoutMs,
      requestTimeoutMs: parsed.data.requestTimeoutMs,
    });
    return {
      sandboxId: sandbox.sandboxId,
      created,
      results,
      logs,
    };
  }

  private async handleReadFile(
    sandbox: Sandbox,
    created: boolean,
    arguments_: unknown
  ): Promise<Record<string, unknown>> {
    const parsed = readFileSchema.safeParse(arguments_);
    if (!parsed.success) {
      throw new McpError(ErrorCode.InvalidParams, "Invalid read file arguments");
    }

    if (parsed.data.encoding === "text") {
      const content = await sandbox.files.read(parsed.data.path);
      return {
        sandboxId: sandbox.sandboxId,
        created,
        path: parsed.data.path,
        encoding: "text",
        content,
      };
    }

    const content = await sandbox.files.read(parsed.data.path, {
      format: "bytes",
    });
    return {
      sandboxId: sandbox.sandboxId,
      created,
      path: parsed.data.path,
      encoding: "base64",
      content: Buffer.from(content).toString("base64"),
    };
  }

  private async handleWriteFile(
    sandbox: Sandbox,
    created: boolean,
    arguments_: unknown
  ): Promise<Record<string, unknown>> {
    const parsed = writeFileSchema.safeParse(arguments_);
    if (!parsed.success) {
      throw new McpError(ErrorCode.InvalidParams, "Invalid write file arguments");
    }

    const data =
      parsed.data.encoding === "text"
        ? parsed.data.content
        : Uint8Array.from(Buffer.from(parsed.data.content, "base64")).buffer;
    const file = await sandbox.files.write(parsed.data.path, data);
    return {
      sandboxId: sandbox.sandboxId,
      created,
      file,
    };
  }

  private async handleListFiles(
    sandbox: Sandbox,
    created: boolean,
    arguments_: unknown
  ): Promise<Record<string, unknown>> {
    const parsed = listFilesSchema.safeParse(arguments_);
    if (!parsed.success) {
      throw new McpError(ErrorCode.InvalidParams, "Invalid list files arguments");
    }

    const entries = await sandbox.files.list(parsed.data.path, {
      depth: parsed.data.depth,
    });
    return {
      sandboxId: sandbox.sandboxId,
      created,
      path: parsed.data.path,
      entries,
    };
  }

  private async handleMakeDirectory(
    sandbox: Sandbox,
    created: boolean,
    arguments_: unknown
  ): Promise<Record<string, unknown>> {
    const parsed = makeDirectorySchema.safeParse(arguments_);
    if (!parsed.success) {
      throw new McpError(
        ErrorCode.InvalidParams,
        "Invalid make directory arguments"
      );
    }

    const createdDirectory = await sandbox.files.makeDir(parsed.data.path);
    return {
      sandboxId: sandbox.sandboxId,
      created,
      path: parsed.data.path,
      createdDirectory,
    };
  }

  private async handleRenameEntry(
    sandbox: Sandbox,
    created: boolean,
    arguments_: unknown
  ): Promise<Record<string, unknown>> {
    const parsed = renameEntrySchema.safeParse(arguments_);
    if (!parsed.success) {
      throw new McpError(
        ErrorCode.InvalidParams,
        "Invalid rename entry arguments"
      );
    }

    const entry = await sandbox.files.rename(
      parsed.data.oldPath,
      parsed.data.newPath
    );
    return {
      sandboxId: sandbox.sandboxId,
      created,
      entry,
    };
  }

  private async handlePathExists(
    sandbox: Sandbox,
    created: boolean,
    arguments_: unknown
  ): Promise<Record<string, unknown>> {
    const parsed = pathInfoSchema.safeParse(arguments_);
    if (!parsed.success) {
      throw new McpError(ErrorCode.InvalidParams, "Invalid path exists arguments");
    }

    const exists = await sandbox.files.exists(parsed.data.path);
    return {
      sandboxId: sandbox.sandboxId,
      created,
      path: parsed.data.path,
      exists,
    };
  }

  private async handleGetPathInfo(
    sandbox: Sandbox,
    created: boolean,
    arguments_: unknown
  ): Promise<Record<string, unknown>> {
    const parsed = pathInfoSchema.safeParse(arguments_);
    if (!parsed.success) {
      throw new McpError(
        ErrorCode.InvalidParams,
        "Invalid get path info arguments"
      );
    }

    const entry = await sandbox.files.getInfo(parsed.data.path);
    return {
      sandboxId: sandbox.sandboxId,
      created,
      entry,
    };
  }

  private async handleDeleteFile(
    sandbox: Sandbox,
    created: boolean,
    arguments_: unknown
  ): Promise<Record<string, unknown>> {
    const parsed = deleteFileSchema.safeParse(arguments_);
    if (!parsed.success) {
      throw new McpError(
        ErrorCode.InvalidParams,
        "Invalid delete file arguments"
      );
    }

    await sandbox.files.remove(parsed.data.path);
    return {
      sandboxId: sandbox.sandboxId,
      created,
      path: parsed.data.path,
      deleted: true,
    };
  }

  private async handleRunCommand(
    sandbox: Sandbox,
    created: boolean,
    arguments_: unknown
  ): Promise<Record<string, unknown>> {
    const parsed = runCommandSchema.safeParse(arguments_);
    if (!parsed.success) {
      throw new McpError(ErrorCode.InvalidParams, "Invalid run command arguments");
    }

    const result = await sandbox.commands.run(parsed.data.cmd, {
      background: parsed.data.background,
      cwd: parsed.data.cwd,
      user: parsed.data.user,
      envs: parsed.data.envs,
      timeoutMs: parsed.data.timeoutMs,
      requestTimeoutMs: parsed.data.requestTimeoutMs,
    });

    if (parsed.data.background) {
      const handle = result as ProcessHandle;
      this.rememberProcess("command", handle);
      return {
        sandboxId: sandbox.sandboxId,
        created,
        pid: handle.pid,
        background: true,
      };
    }

    return {
      sandboxId: sandbox.sandboxId,
      created,
      background: false,
      result,
    };
  }

  private async handleListProcesses(
    sandbox: Sandbox,
    created: boolean,
    arguments_: unknown
  ): Promise<Record<string, unknown>> {
    this.assertEmptyInput(arguments_, "Invalid list processes arguments");
    const processes = await sandbox.commands.list();
    return {
      sandboxId: sandbox.sandboxId,
      created,
      processes,
    };
  }

  private async handleConnectProcess(
    sandbox: Sandbox,
    created: boolean,
    arguments_: unknown
  ): Promise<Record<string, unknown>> {
    const parsed = connectProcessSchema.safeParse(arguments_);
    if (!parsed.success) {
      throw new McpError(
        ErrorCode.InvalidParams,
        "Invalid connect process arguments"
      );
    }

    const handle = (await sandbox.commands.connect(parsed.data.pid, {
      timeoutMs: parsed.data.timeoutMs,
      requestTimeoutMs: parsed.data.requestTimeoutMs,
    })) as ProcessHandle;
    this.rememberProcess("command", handle);

    return {
      sandboxId: sandbox.sandboxId,
      created,
      pid: handle.pid,
      connected: true,
    };
  }

  private async handleSendStdin(
    sandbox: Sandbox,
    created: boolean,
    arguments_: unknown
  ): Promise<Record<string, unknown>> {
    const parsed = processInputSchema.safeParse(arguments_);
    if (!parsed.success) {
      throw new McpError(ErrorCode.InvalidParams, "Invalid stdin arguments");
    }

    await sandbox.commands.sendStdin(parsed.data.pid, parsed.data.data, {
      requestTimeoutMs: parsed.data.requestTimeoutMs,
    });
    return {
      sandboxId: sandbox.sandboxId,
      created,
      pid: parsed.data.pid,
      sent: true,
    };
  }

  private async handleGetProcessOutput(
    created: boolean,
    arguments_: unknown
  ): Promise<Record<string, unknown>> {
    const parsed = processPidSchema.safeParse(arguments_);
    if (!parsed.success) {
      throw new McpError(
        ErrorCode.InvalidParams,
        "Invalid get process output arguments"
      );
    }

    const process = this.getManagedProcess(parsed.data.pid);
    return {
      sandboxId: this.sandbox?.sandboxId ?? null,
      created,
      pid: parsed.data.pid,
      kind: process.kind,
      stdout: process.handle.stdout,
      stderr: process.handle.stderr,
      ptyOutput: process.ptyOutput.join(""),
      exitCode: process.handle.exitCode ?? null,
      error: process.handle.error ?? null,
    };
  }

  private async handleWaitProcess(
    created: boolean,
    arguments_: unknown
  ): Promise<Record<string, unknown>> {
    const parsed = processPidSchema.safeParse(arguments_);
    if (!parsed.success) {
      throw new McpError(
        ErrorCode.InvalidParams,
        "Invalid wait process arguments"
      );
    }

    const process = this.getManagedProcess(parsed.data.pid);
    const result = await process.handle.wait();
    return {
      sandboxId: this.sandbox?.sandboxId ?? null,
      created,
      pid: parsed.data.pid,
      kind: process.kind,
      result,
      ptyOutput: process.kind === "pty" ? process.ptyOutput.join("") : undefined,
    };
  }

  private async handleDisconnectProcess(
    created: boolean,
    arguments_: unknown
  ): Promise<Record<string, unknown>> {
    const parsed = processPidSchema.safeParse(arguments_);
    if (!parsed.success) {
      throw new McpError(
        ErrorCode.InvalidParams,
        "Invalid disconnect process arguments"
      );
    }

    const process = this.getManagedProcess(parsed.data.pid);
    await process.handle.disconnect();
    this.managedProcesses.delete(parsed.data.pid);
    return {
      sandboxId: this.sandbox?.sandboxId ?? null,
      created,
      pid: parsed.data.pid,
      disconnected: true,
    };
  }

  private async handleKillProcess(
    created: boolean,
    arguments_: unknown
  ): Promise<Record<string, unknown>> {
    const parsed = processPidSchema.safeParse(arguments_);
    if (!parsed.success) {
      throw new McpError(ErrorCode.InvalidParams, "Invalid kill process arguments");
    }

    const process = this.getManagedProcess(parsed.data.pid);
    const killed = await process.handle.kill();
    if (killed) {
      this.managedProcesses.delete(parsed.data.pid);
    }
    return {
      sandboxId: this.sandbox?.sandboxId ?? null,
      created,
      pid: parsed.data.pid,
      killed,
    };
  }

  private async handleCreatePty(
    sandbox: Sandbox,
    created: boolean,
    arguments_: unknown
  ): Promise<Record<string, unknown>> {
    const parsed = createPtySchema.safeParse(arguments_);
    if (!parsed.success) {
      throw new McpError(ErrorCode.InvalidParams, "Invalid create PTY arguments");
    }

    const ptyOutput: string[] = [];
    const handle = (await sandbox.pty.create({
      cols: parsed.data.cols,
      rows: parsed.data.rows,
      cwd: parsed.data.cwd,
      user: parsed.data.user,
      envs: parsed.data.envs,
      timeoutMs: parsed.data.timeoutMs,
      requestTimeoutMs: parsed.data.requestTimeoutMs,
      onData: (data: Uint8Array) => {
        ptyOutput.push(Buffer.from(data).toString("utf8"));
      },
    })) as ProcessHandle;

    this.rememberProcess("pty", handle, ptyOutput);
    return {
      sandboxId: sandbox.sandboxId,
      created,
      pid: handle.pid,
      cols: parsed.data.cols,
      rows: parsed.data.rows,
    };
  }

  private async handleSendPtyInput(
    sandbox: Sandbox,
    created: boolean,
    arguments_: unknown
  ): Promise<Record<string, unknown>> {
    const parsed = processInputSchema.safeParse(arguments_);
    if (!parsed.success) {
      throw new McpError(
        ErrorCode.InvalidParams,
        "Invalid PTY input arguments"
      );
    }

    await sandbox.pty.sendInput(
      parsed.data.pid,
      Uint8Array.from(Buffer.from(parsed.data.data)),
      {
        requestTimeoutMs: parsed.data.requestTimeoutMs,
      }
    );
    return {
      sandboxId: sandbox.sandboxId,
      created,
      pid: parsed.data.pid,
      sent: true,
    };
  }

  private async handleResizePty(
    sandbox: Sandbox,
    created: boolean,
    arguments_: unknown
  ): Promise<Record<string, unknown>> {
    const parsed = resizePtySchema.safeParse(arguments_);
    if (!parsed.success) {
      throw new McpError(
        ErrorCode.InvalidParams,
        "Invalid resize PTY arguments"
      );
    }

    await sandbox.pty.resize(
      parsed.data.pid,
      {
        cols: parsed.data.cols,
        rows: parsed.data.rows,
      },
      {
        requestTimeoutMs: parsed.data.requestTimeoutMs,
      }
    );
    return {
      sandboxId: sandbox.sandboxId,
      created,
      pid: parsed.data.pid,
      cols: parsed.data.cols,
      rows: parsed.data.rows,
      resized: true,
    };
  }

  private rememberProcess(
    kind: "command" | "pty",
    handle: ProcessHandle,
    ptyOutput?: string[]
  ): void {
    this.managedProcesses.set(handle.pid, {
      kind,
      handle,
      ptyOutput: ptyOutput ?? [],
    });
  }

  private getManagedProcess(pid: number): ManagedProcess {
    const process = this.managedProcesses.get(pid);
    if (!process) {
      throw new McpError(
        ErrorCode.InvalidRequest,
        `Process ${pid} is not managed by the current MCP session`
      );
    }

    return process;
  }

  private assertEmptyInput(arguments_: unknown, message: string): void {
    const parsed = EMPTY_INPUT_SCHEMA.safeParse(arguments_ ?? {});
    if (!parsed.success) {
      throw new McpError(ErrorCode.InvalidParams, message);
    }
  }

  private async getOrCreateSandbox(): Promise<{
    sandbox: Sandbox;
    created: boolean;
  }> {
    if (this.sandbox === null) {
      this.sandbox = await this.createSandbox({
        timeoutMs: this.defaultSandboxTimeoutMs,
      });
      this.currentSandboxTimeoutMs = this.defaultSandboxTimeoutMs;
      return {
        sandbox: this.sandbox,
        created: true,
      };
    }

    await this.renewSandboxTimeoutIfNeeded(this.sandbox);

    return {
      sandbox: this.sandbox,
      created: false,
    };
  }

  private async createSandbox(
    options: z.infer<typeof createSandboxSchema>
  ): Promise<Sandbox> {
    const createOptions = {
      timeoutMs: options.timeoutMs,
      metadata: options.metadata,
      envs: options.envs,
      secure: options.secure,
      allowInternetAccess: options.allowInternetAccess,
      requestTimeoutMs: options.requestTimeoutMs,
    };

    return options.template === undefined
      ? await Sandbox.create(createOptions)
      : await Sandbox.create(options.template, createOptions);
  }

  private async replaceSandbox(sandbox: Sandbox | null): Promise<void> {
    if (this.sandbox !== null) {
      await this.releaseSandbox();
    }

    this.sandbox = sandbox;
    this.managedProcesses.clear();
  }

  private parseDefaultSandboxTimeoutMs(): number | undefined {
    const value = process.env.E2B_SANDBOX_TIMEOUT_MS;
    if (value === undefined || value.trim() === "") {
      return undefined;
    }

    const timeoutMs = Number(value);
    if (
      !Number.isInteger(timeoutMs) ||
      timeoutMs < 1 ||
      timeoutMs > MAX_SANDBOX_TIMEOUT_MS
    ) {
      throw new Error(
        `Invalid E2B_SANDBOX_TIMEOUT_MS: ${value}. It must be an integer between 1 and ${MAX_SANDBOX_TIMEOUT_MS}.`
      );
    }

    return timeoutMs;
  }

  private parseAutoRenewSandbox(): boolean {
    const value = process.env.E2B_SANDBOX_AUTO_RENEW;
    if (value === undefined || value.trim() === "") {
      return DEFAULT_AUTO_RENEW_SANDBOX;
    }

    const normalizedValue = value.trim().toLowerCase();
    if (["1", "true", "yes", "on"].includes(normalizedValue)) {
      return true;
    }

    if (["0", "false", "no", "off"].includes(normalizedValue)) {
      return false;
    }

    throw new Error(
      `Invalid E2B_SANDBOX_AUTO_RENEW: ${value}. It must be a boolean value.`
    );
  }

  private async renewSandboxTimeoutIfNeeded(sandbox: Sandbox): Promise<void> {
    if (!this.autoRenewSandbox || this.currentSandboxTimeoutMs === undefined) {
      return;
    }

    await sandbox.setTimeout(this.currentSandboxTimeoutMs);
  }

  private async releaseSandbox(): Promise<boolean> {
    if (this.sandbox === null) {
      this.currentSandboxTimeoutMs = this.defaultSandboxTimeoutMs;
      this.managedProcesses.clear();
      return false;
    }

    const sandbox = this.sandbox;
    this.sandbox = null;
    this.currentSandboxTimeoutMs = this.defaultSandboxTimeoutMs;
    this.managedProcesses.clear();
    await sandbox.kill();
    return true;
  }

  async run(): Promise<void> {
    const transport = new StdioServerTransport();
    await this.server.connect(transport);
  }
}

const server = new E2BServer();
server.run().catch(console.error);
