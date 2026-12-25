import { spawn } from "node:child_process";

export const SSH_BINARY = "C:\\Windows\\System32\\OpenSSH\\ssh.exe";

export interface SshConfig {
  host: string;
  port: number;
  user: string;
  keyPath?: string;
}

export interface RunOptions {
  /** Total time limit; the local ssh process is killed when it passes. */
  timeoutMs?: number;
  maxBytes?: number;
  /** Test seam only. Never read from the environment. */
  binary?: { file: string; args: string[] };
}

export interface RunResult {
  stdout: string;
  stderr: string;
  code: number | null;
}

// Must start with a letter or digit, so neither can be read by ssh as an option.
const HOST = /^[A-Za-z0-9][A-Za-z0-9.-]{0,252}$/;
const USER = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,31}$/;

export function loadSshConfig(env: NodeJS.ProcessEnv): SshConfig {
  const host = env.CP_HOST ?? "";
  const user = env.CP_USER || "deploy";
  const portText = env.CP_SSH_PORT || "22";
  const port = Number(portText);
  if (!HOST.test(host)) throw new Error("CP_HOST is missing or has characters that are not allowed");
  if (!USER.test(user)) throw new Error("CP_USER has characters that are not allowed");
  if (!/^\d+$/.test(portText) || port < 1 || port > 65535) throw new Error("CP_SSH_PORT is not a port number");
  return { host, port, user, keyPath: env.CP_SSH_KEY || undefined };
}

export function sshArgs(c: SshConfig): string[] {
  const options = [
    "BatchMode=yes",
    "StrictHostKeyChecking=yes",
    "IdentitiesOnly=yes",
    "ClearAllForwardings=yes",
    "ForwardAgent=no",
    "ForwardX11=no",
    "PermitLocalCommand=no",
    "PasswordAuthentication=no",
    "KbdInteractiveAuthentication=no",
    "PreferredAuthentications=publickey",
    "UpdateHostKeys=no",
    "ConnectTimeout=15",
    "ServerAliveInterval=15",
    "ServerAliveCountMax=3",
  ];
  return [
    // No ssh config file: it could add a ProxyCommand or forwarding.
    "-F", "none",
    "-T",
    ...options.flatMap((o) => ["-o", o]),
    ...(c.keyPath ? ["-i", c.keyPath] : []),
    "-p", String(c.port),
    "-l", c.user,
    "--", c.host,
    // The command itself arrives on stdin, so it never shows in this PC's process list.
    "/bin/sh", "-s",
  ];
}

export function runSsh(config: SshConfig, command: string, opts: RunOptions = {}): Promise<RunResult> {
  const { timeoutMs = 120_000, maxBytes = 1024 * 1024, binary = { file: SSH_BINARY, args: [] } } = opts;
  return new Promise((resolve, reject) => {
    const child = spawn(binary.file, [...binary.args, ...sshArgs(config)], {
      shell: false,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let size = 0;
    let failure: Error | undefined;

    const abort = (message: string) => {
      failure ??= new Error(message);
      child.kill("SIGKILL");
    };
    const timer = setTimeout(
      () => abort(`Timed out after ${timeoutMs} ms. The command may still be running on the server.`),
      timeoutMs,
    );
    const collect = (into: Buffer[]) => (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxBytes) abort(`Output limit of ${maxBytes} bytes exceeded`);
      else into.push(chunk);
    };
    child.stdout.on("data", collect(out));
    child.stderr.on("data", collect(err));
    child.stdin.on("error", () => {}); // ssh exiting early is reported through its exit code
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(new Error(`Could not start ssh: ${e.message}`));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (failure) return reject(failure);
      resolve({ stdout: Buffer.concat(out).toString("utf8"), stderr: Buffer.concat(err).toString("utf8"), code });
    });
    child.stdin.end(command + "\n");
  });
}
