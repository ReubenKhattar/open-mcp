export interface JsonSchema {
  type: "object";
  properties: Record<string, unknown>;
  required?: string[];
  additionalProperties?: boolean;
}

export interface McpAuthIdentity {
  kind: "api_key" | "oauth" | "static_token" | "admin";
  id: string;
  label: string;
  /** Directory member bound to this API key, when configured. */
  memberId?: string;
  /** Space this credential is bound to. */
  spaceId?: string;
  access?: "read" | "write";
  projectIds?: string[];
  labelNames?: string[];
  restrictionMode?: "open" | "deny_all";
}

export interface McpCallContext {
  identity: McpAuthIdentity;
  request?: Request;
  redactConflictCurrent?: (current: unknown) => Promise<unknown> | unknown;
}

export interface McpRpcError {
  code: number;
  message: string;
  data?: unknown;
}

export interface McpToolResult {
  text: string;
  isError?: boolean;
  target?: string;
  rpcError?: McpRpcError;
  rpcCode?: number;
  rpcData?: Record<string, unknown>;
}

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: JsonSchema;
  handler: (args: Record<string, unknown>, ctx: McpCallContext) => Promise<McpToolResult>;
}

export interface McpToolDescriptor {
  name: string;
  description: string;
  inputSchema: JsonSchema;
}

export interface McpToolModule {
  name: string;
  version?: string;
  description?: string;
  tools: McpToolDefinition[];
}

export function defineToolModule(module: McpToolModule): McpToolModule {
  return module;
}

export class McpToolRegistry {
  private readonly modules = new Map<string, McpToolModule>();
  private readonly tools = new Map<string, McpToolDefinition>();

  register(module: McpToolModule): this {
    if (this.modules.has(module.name)) {
      throw new Error(`Tool module "${module.name}" is already registered`);
    }
    for (const tool of module.tools) {
      if (this.tools.has(tool.name)) {
        throw new Error(`Tool "${tool.name}" is already registered by another module`);
      }
    }
    this.modules.set(module.name, module);
    for (const tool of module.tools) {
      this.tools.set(tool.name, tool);
    }
    return this;
  }

  listModules(): McpToolModule[] {
    return [...this.modules.values()];
  }

  listDescriptors(): McpToolDescriptor[] {
    return [...this.tools.values()].map(({ name, description, inputSchema }) => ({
      name,
      description,
      inputSchema,
    }));
  }

  getTool(name: string): McpToolDefinition | undefined {
    return this.tools.get(name);
  }

  hasTool(name: string): boolean {
    return this.tools.has(name);
  }

  async callTool(
    name: string,
    args: Record<string, unknown>,
    ctx: McpCallContext,
  ): Promise<McpToolResult> {
    const tool = this.tools.get(name);
    if (!tool) {
      return { text: `Unknown tool: ${name}`, isError: true };
    }
    try {
      return await tool.handler(args, ctx);
    } catch (err) {
      if (err && typeof err === "object" && "rpcCode" in err && "code" in err && err instanceof Error) {
        const scoped = err as Error & { rpcCode: number; code: string };
        return {
          text: scoped.message,
          isError: true,
          rpcCode: scoped.rpcCode,
          rpcData: { code: scoped.code },
        };
      }
      const message = err instanceof Error ? err.message : String(err);
      const code = err && typeof err === "object" ? String((err as { code?: unknown }).code ?? "") : "";
      if (code === "version_required") {
        const requiredMessage = "Version required.";
        return {
          text: requiredMessage,
          isError: true,
          rpcError: {
            code: -32602,
            message: requiredMessage,
            data: { code: "version_required" },
          },
        };
      }
      if (code === "version_conflict") {
        const rawCurrent = (err as { current?: unknown }).current ?? null;
        const current = ctx.redactConflictCurrent ? await ctx.redactConflictCurrent(rawCurrent) : rawCurrent;
        const currentVersion = Number(
          (err as { currentVersion?: unknown }).currentVersion ??
            (current && typeof current === "object" ? (current as { version?: unknown }).version : 0) ??
            0,
        );
        const conflictMessage = message || `Version conflict: current version is ${currentVersion}. Reload and retry.`;
        return {
          text: conflictMessage,
          isError: true,
          rpcError: {
            code: -32009,
            message: conflictMessage,
            data: {
              code: "version_conflict",
              current,
            },
          },
        };
      }
      return { text: message || "Tool execution failed", isError: true };
    }
  }
}
