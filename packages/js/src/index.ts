#!/usr/bin/env node
import { Sandbox } from "@e2b/code-interpreter";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  ListToolsRequestSchema,
  CallToolRequestSchema,
  ErrorCode,
  McpError,
} from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import dotenv from "dotenv";

dotenv.config();

const toolSchema = z.object({
  code: z.string(),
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

class E2BServer {
  private server: Server;
  private sandbox: Sandbox | null = null;

  constructor() {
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
      await this.server.close();
      process.exit(0);
    });
  }

  private setupHandlers(): void {
    this.setupToolHandlers();
  }

  private setupToolHandlers(): void {
    this.server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: [
        {
          name: "run_code",
          description:
            "Run python code in a secure sandbox by E2B. Using the Jupyter Notebook syntax.",
          inputSchema: zodToJsonSchema(toolSchema),
        },
        {
          name: "read_file",
          description: "Read a file from the current E2B sandbox session.",
          inputSchema: zodToJsonSchema(readFileSchema),
        },
        {
          name: "write_file",
          description: "Write a file to the current E2B sandbox session.",
          inputSchema: zodToJsonSchema(writeFileSchema),
        },
        {
          name: "list_files",
          description: "List files in the current E2B sandbox session.",
          inputSchema: zodToJsonSchema(listFilesSchema),
        },
        {
          name: "delete_file",
          description: "Delete a file or directory from the current E2B sandbox session.",
          inputSchema: zodToJsonSchema(deleteFileSchema),
        },
      ],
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
    const { sandbox, created } = await this.getOrCreateSandbox();

    switch (name) {
      case "run_code": {
        const parsed = toolSchema.safeParse(arguments_);
        if (!parsed.success) {
          throw new McpError(
            ErrorCode.InvalidParams,
            "Invalid code interpreter arguments"
          );
        }

        const { results, logs } = await sandbox.runCode(parsed.data.code);
        return {
          sandboxId: sandbox.sandboxId,
          created,
          results,
          logs,
        };
      }
      case "read_file": {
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
      case "write_file": {
        const parsed = writeFileSchema.safeParse(arguments_);
        if (!parsed.success) {
          throw new McpError(
            ErrorCode.InvalidParams,
            "Invalid write file arguments"
          );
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
      case "list_files": {
        const parsed = listFilesSchema.safeParse(arguments_);
        if (!parsed.success) {
          throw new McpError(
            ErrorCode.InvalidParams,
            "Invalid list files arguments"
          );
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
      case "delete_file": {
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
      default:
        throw new McpError(ErrorCode.MethodNotFound, `Unknown tool: ${name}`);
    }
  }

  private async getOrCreateSandbox(): Promise<{
    sandbox: Sandbox;
    created: boolean;
  }> {
    if (this.sandbox === null) {
      this.sandbox = await Sandbox.create();
      return {
        sandbox: this.sandbox,
        created: true,
      };
    }

    return {
      sandbox: this.sandbox,
      created: false,
    };
  }

  async run(): Promise<void> {
    const transport = new StdioServerTransport();
    await this.server.connect(transport);

    // Although this is just an informative message, we must log to stderr,
    // to avoid interfering with MCP communication that happens on stdout
    // console.error("E2B MCP server running on stdio");
  }
}

const server = new E2BServer();
server.run().catch(console.error);
