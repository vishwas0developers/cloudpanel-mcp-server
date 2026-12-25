// Stands in for ssh.exe in tests. argv: <mode> <record file> <ssh args...>
import { appendFileSync, readFileSync } from "node:fs";

const [mode, record, ...args] = process.argv.slice(2);
const stdin = readFileSync(0, "utf8");
appendFileSync(record, JSON.stringify({ args, stdin }) + "\n");

if (mode === "hang") setTimeout(() => {}, 60_000);
else if (mode === "flood") process.stdout.write("x".repeat(100_000));
else if (mode === "fail") {
  process.stderr.write(`remote said: ${stdin}`);
  process.exitCode = 1;
} else process.stdout.write(`ran: ${stdin}`);
