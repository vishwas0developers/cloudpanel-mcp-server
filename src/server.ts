import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { audit, auditPath, checkAuditLog, mask, secretsOf } from "./audit.js";
import { COMMANDS, InputError, type Command } from "./commands.js";
import { loadSshConfig, runSsh, type RunOptions } from "./ssh.js";

export interface ServerOptions {
  env: NodeJS.ProcessEnv;
  /** Test seam only. */
  run?: RunOptions;
}

const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

/** Reason the command is switched off, or undefined when it may run. Read-only unless the environment says otherwise. */
function blocked(command: Command, env: NodeJS.ProcessEnv): string | undefined {
  if (command.kind === "read") return undefined;
  if (env.CP_MODE !== "write") return "the server is read-only (CP_MODE is not 'write')";
  if (command.kind === "delete" && env.CP_ALLOW_DELETE !== "true") return "deleting is switched off (CP_ALLOW_DELETE is not 'true')";
  return undefined;
}

function inputSchema(command: Command) {
  const params = Object.entries(command.params);
  if (command.target) {
    params.push(["confirm", { schema: { type: "string", description: `Repeat ${command.target} exactly` }, parse: String }]);
  }
  return {
    type: "object" as const,
    properties: Object.fromEntries(
      params.map(([n, p]) => [n, p.default === undefined ? p.schema : { ...p.schema, default: p.default }]),
    ),
    required: params.filter(([, p]) => !p.optional && p.default === undefined).map(([n]) => n),
    additionalProperties: false,
  };
}

function parseArgs(command: Command, args: Record<string, unknown>): Record<string, string> {
  for (const key of Object.keys(args)) {
    if (!has(command.params, key) && !(command.target && key === "confirm")) throw new InputError("Unknown argument");
  }
  const values: Record<string, string> = {};
  for (const [name, param] of Object.entries(command.params)) {
    const raw = args[name] ?? param.default;
    if (raw === undefined) {
      if (!param.optional) throw new InputError(`Missing argument "${name}"`);
    } else {
      values[name] = param.parse(raw, name);
    }
  }
  if (command.target && args.confirm !== values[command.target]) {
    throw new InputError(`"confirm" must repeat ${command.target} exactly`);
  }
  return values;
}

export function createServer({ env, run }: ServerOptions): Server {
  const config = loadSshConfig(env);
  const log = auditPath(env);
  const server = new Server({ name: "cloudpanel-mcp", version: "3.0.0" }, { capabilities: { tools: {} } });
  const text = (value: string, isError = false) => ({ content: [{ type: "text" as const, text: value }], isError });

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: Object.entries(COMMANDS)
      .filter(([, c]) => !blocked(c, env))
      .map(([name, c]) => ({
        name,
        description: c.description,
        inputSchema: inputSchema(c),
        annotations: {
          readOnlyHint: c.kind === "read",
          destructiveHint: c.kind === "delete" || c.overwrites === true,
        },
      })),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name } = request.params;
    const args = request.params.arguments ?? {};
    if (!has(COMMANDS, name)) return text("Unknown tool", true);
    const command = COMMANDS[name];
    const secrets = secretsOf(command, args);

    // One audit line for every change that ran or was refused.
    const finish = (outcome: "ok" | "failed" | "refused", message: string) => {
      const safe = mask(message, secrets);
      if (command.kind !== "read") {
        try {
          audit(log, name, command, args, outcome, outcome === "ok" ? undefined : safe.slice(0, 500));
        } catch (e) {
          console.error(`Audit log write failed: ${(e as Error).message}`);
          return text(`${safe}\nWARNING: this call could not be written to the audit log`, true);
        }
      }
      return text(safe, outcome !== "ok");
    };

    const reason = blocked(command, env);
    if (reason) return finish("refused", `Refused: ${reason}`);

    let line: string;
    try {
      line = command.build(parseArgs(command, args));
      if (command.kind !== "read") checkAuditLog(log);
    } catch (e) {
      return finish("refused", `Refused: ${(e as Error).message}`);
    }

    try {
      const result = await runSsh(config, line, { timeoutMs: command.timeoutMs, ...run });
      const output = [result.stdout, result.stderr].map((s) => s.trim()).filter(Boolean).join("\n");
      if (result.code !== 0) return finish("failed", `Error (exit ${result.code}): ${output || "no output"}`);
      return finish("ok", output || "Done (no output)");
    } catch (e) {
      return finish("failed", `Error: ${(e as Error).message}`);
    }
  });

  return server;
}
