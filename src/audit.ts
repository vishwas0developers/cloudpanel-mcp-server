import { appendFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { quote, type Command } from "./commands.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

export const auditPath = (env: NodeJS.ProcessEnv): string => resolve(ROOT, env.CP_AUDIT_LOG || "audit.log");

/** Replaces the call's secrets, and anything that looks like a password flag, with ***. */
export function mask(value: string, secrets: string[]): string {
  let out = value;
  for (const secret of secrets) {
    for (const form of [quote(secret).slice(1, -1), secret]) out = out.split(form).join("***");
  }
  return out.replace(/(password=)('[^']*'|"[^"]*"|[^\s'"]+)/gi, "$1***");
}

export function secretsOf(command: Command, args: Record<string, unknown>): string[] {
  return Object.entries(command.params)
    .filter(([n, p]) => p.secret && typeof args[n] === "string" && args[n] !== "")
    .map(([n]) => args[n] as string);
}

/** Arguments as logged: known names only, secrets hidden. */
function loggedArgs(command: Command, args: Record<string, unknown>): Record<string, unknown> {
  const secrets = secretsOf(command, args);
  const names = [...Object.keys(command.params), ...(command.target ? ["confirm"] : [])];
  return Object.fromEntries(
    names
      .filter((n) => args[n] !== undefined)
      .map((n) => [n, command.params[n]?.secret ? "***" : mask(JSON.stringify(args[n]), secrets).slice(0, 300)]),
  );
}

/** Throws when the log cannot be written, so that no change runs unrecorded. */
export const checkAuditLog = (path: string): void => appendFileSync(path, "");

export function audit(
  path: string,
  tool: string,
  command: Command,
  args: Record<string, unknown>,
  outcome: "ok" | "failed" | "refused",
  detail?: string,
): void {
  const line = { time: new Date().toISOString(), tool, outcome, args: loggedArgs(command, args), detail };
  appendFileSync(path, JSON.stringify(line) + "\n");
}
