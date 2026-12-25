import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { COMMANDS, quote } from "../build/commands.js";
import { createServer } from "../build/server.js";
import { loadSshConfig, runSsh, SSH_BINARY, sshArgs } from "../build/ssh.js";

const dir = mkdtempSync(join(tmpdir(), "cpmcp-"));
after(() => rmSync(dir, { recursive: true, force: true }));
const fake = fileURLToPath(new URL("fake-ssh.mjs", import.meta.url));
let n = 0;

async function start(env = {}, mode = "ok", run = {}) {
  const id = ++n;
  const record = join(dir, `calls-${id}`);
  const log = join(dir, `audit-${id}`);
  const server = createServer({
    env: { CP_HOST: "panel.example.invalid", CP_AUDIT_LOG: log, ...env },
    run: { binary: { file: process.execPath, args: [fake, mode, record] }, ...run },
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "1" });
  await Promise.all([server.connect(a), client.connect(b)]);
  const lines = (f) => (existsSync(f) ? readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
  return {
    tools: async () => (await client.listTools()).tools,
    call: async (name, args = {}) => {
      const r = await client.callTool({ name, arguments: args });
      return { text: r.content[0].text, isError: r.isError };
    },
    calls: () => lines(record),
    audit: () => lines(log),
    rawAudit: () => (existsSync(log) ? readFileSync(log, "utf8") : ""),
  };
}

const WRITE = { CP_MODE: "write" };
const DELETE = { CP_MODE: "write", CP_ALLOW_DELETE: "true" };
const PW = "S3cret-pass'w $(x)";
const SITE = { domainName: "zz-test.example.com", siteUser: "zztest", siteUserPassword: PW };

// One valid argument set per tool.
const VALID = {
  cloudpanel_list_users: {},
  cloudpanel_list_vhost_templates: {},
  cloudpanel_list_sites: {},
  cloudpanel_list_services: {},
  cloudpanel_system_info: {},
  cloudpanel_site_logs: { siteUser: "zztest", log: "nginx-access", lines: 20 },
  server_firewall_status: {},
  cloudpanel_create_php_site: { ...SITE, phpVersion: "8.4", vhostTemplate: "WordPress" },
  cloudpanel_create_nodejs_site: { ...SITE, nodejsVersion: "22", appPort: 3000 },
  cloudpanel_create_python_site: { ...SITE, pythonVersion: "3.12", appPort: 8080 },
  cloudpanel_create_static_site: SITE,
  cloudpanel_create_reverse_proxy_site: { ...SITE, reverseProxyUrl: "http://127.0.0.1:8000" },
  cloudpanel_create_mysql_database: {
    domainName: "zz-test.example.com", databaseName: "zz-test", databaseUserName: "zzuser", databaseUserPassword: PW,
  },
  cloudpanel_export_database: { databaseName: "zz-test", siteUser: "zztest", file: "/home/zztest/b/dump.sql.gz" },
  cloudpanel_import_database: { databaseName: "zz-test", siteUser: "zztest", file: "/home/zztest/b/dump.sql" },
  cloudpanel_install_ssl: { domainName: "zz-test.example.com", subjectAlternativeName: ["www.zz-test.example.com"] },
  cloudpanel_install_certificate: {
    domainName: "zz-test.example.com", siteUser: "zztest",
    privateKey: "/home/zztest/c/private.key", certificate: "/home/zztest/c/site.crt", certificateChain: "/home/zztest/c/chain.crt",
  },
  cloudpanel_create_user: {
    userName: "zz.test", email: "zz@example.com", firstName: "Zz", lastName: "O'Test Name", password: PW,
    role: "user", sites: ["zz-test.example.com"],
  },
  cloudpanel_reset_user_password: { userName: "zz.test", password: PW },
  cloudpanel_purge_varnish: { siteUser: "zztest", purge: "tag1,tag2" },
  cloudpanel_delete_site: { domainName: "zz-test.example.com", confirm: "zz-test.example.com" },
  cloudpanel_delete_user: { userName: "zz.test", confirm: "zz.test" },
};

test("every tool accepts valid input and builds a command from the fixed table", async () => {
  assert.deepEqual(Object.keys(VALID).sort(), Object.keys(COMMANDS).sort());
  const s = await start(DELETE);
  for (const [name, args] of Object.entries(VALID)) {
    const r = await s.call(name, args);
    assert.equal(r.isError, false, `${name}: ${r.text}`);
  }
  const sent = s.calls().map((c) => c.stdin);
  assert.equal(sent.length, Object.keys(VALID).length);
  for (const line of sent) {
    assert.match(line, /^(sudo -n (clpctl|ufw status|-u '[a-z0-9_-]+' (clpctl|tail)) |sudo -n ls -1 \/etc|systemctl list-units|df -h;)/);
    assert.equal(line.split("\n").length, 2, "one line only");
    assert.doesNotMatch(line, /master|raw|system:update/);
  }
});

test("site list is one fixed sudo command", async () => {
  const s = await start();
  await s.call("cloudpanel_list_sites");
  assert.equal(s.calls()[0].stdin, "sudo -n ls -1 /etc/nginx/sites-enabled\n");
});

test("documented clpctl flags", async () => {
  const s = await start(DELETE);
  await s.call("cloudpanel_create_nodejs_site", VALID.cloudpanel_create_nodejs_site);
  await s.call("cloudpanel_delete_site", VALID.cloudpanel_delete_site);
  await s.call("cloudpanel_export_database", VALID.cloudpanel_export_database);
  const [add, del, dump] = s.calls().map((c) => c.stdin.trim());
  assert.equal(
    add,
    `sudo -n clpctl site:add:nodejs --domainName='zz-test.example.com' --nodejsVersion='22' --appPort='3000' --siteUser='zztest' --siteUserPassword=${quote(PW)}`,
  );
  assert.equal(del, "sudo -n clpctl site:delete --domainName='zz-test.example.com' --force");
  assert.equal(dump, "sudo -n -u 'zztest' clpctl db:export --databaseName='zz-test' --file='/home/zztest/b/dump.sql.gz'");
});

test("injection attempts are refused in every argument and never reach ssh", async () => {
  const attacks = [
    "a b;id", "x'; id; '", 'x" ; id ; "', "$(id)", "`id`", "a;id", "a\nid", "-oProxyCommand=id", "--help",
    "../../etc/passwd", "a|id", "a&&id", "a>b", "",
  ];
  const s = await start(DELETE);
  let tried = 0;
  for (const [name, command] of Object.entries(COMMANDS)) {
    for (const [param, spec] of Object.entries(command.params)) {
      // Passwords may hold any printable character (quoting is tested below).
      if (spec.secret) continue;
      for (const attack of attacks) {
        // These two read as ordinary text in a person's name and are safe once quoted.
        if ((param === "firstName" || param === "lastName") && attack === "a b;id") continue;
        const value = spec.schema.type === "array" ? [attack] : attack;
        const r = await s.call(name, { ...VALID[name], [param]: value });
        assert.equal(r.isError, true, `${name}.${param} accepted ${JSON.stringify(attack)}`);
        tried++;
      }
    }
  }
  assert.ok(tried > 500);
  assert.equal(s.calls().length, 0);
});

test("paths stay under the site user's home; reserved users refused", async () => {
  const s = await start(WRITE);
  const base = VALID.cloudpanel_export_database;
  for (const file of [
    "/etc/passwd.sql", "/home/other/a.sql", "/home/zztest/../root/a.sql", "/home/zztest//a.sql",
    "/home/zztest/-x.sql", "/home/zztest/a.txt", "a.sql",
  ]) {
    assert.equal((await s.call("cloudpanel_export_database", { ...base, file })).isError, true, file);
  }
  for (const siteUser of ["root", "clp", "deploy"]) {
    assert.equal((await s.call("cloudpanel_site_logs", { siteUser, log: "nginx-error" })).isError, true);
  }
  assert.equal((await s.call("cloudpanel_site_logs", { siteUser: "zztest", log: "nginx-error", lines: 501 })).isError, true);
  assert.equal((await s.call("cloudpanel_list_users", { command: "id" })).isError, true);
  assert.equal(s.calls().length, 0);
});

test("passwords with shell characters stay one literal word", async (t) => {
  const s = await start(WRITE);
  for (const password of ["a b c d e f", "x'; id; 'xxxx", '"$(id)`id`\\n;|&', "-rf-leading-dash"]) {
    assert.equal((await s.call("cloudpanel_reset_user_password", { userName: "zz", password })).isError, false);
    const sh = spawnSync("sh", ["-s"], { input: `printf %s ${quote(password)}\n`, encoding: "utf8" });
    if (sh.error) return t.skip("no sh on PATH");
    assert.equal(sh.stdout, password);
  }
  assert.equal((await s.call("cloudpanel_reset_user_password", { userName: "zz", password: "abcdefgh\nid" })).isError, true);
  assert.equal(s.calls().length, 4);
});

test("ssh options: strict host keys, key only, no forwarding, command on stdin", async () => {
  const s = await start(WRITE);
  await s.call("cloudpanel_reset_user_password", VALID.cloudpanel_reset_user_password);
  const [{ args, stdin }] = s.calls();
  for (const option of [
    "BatchMode=yes", "StrictHostKeyChecking=yes", "IdentitiesOnly=yes", "ClearAllForwardings=yes",
    "ConnectTimeout=15", "PasswordAuthentication=no",
  ]) {
    assert.equal(args[args.indexOf(option) - 1], "-o", option);
  }
  assert.equal(args[args.indexOf("-l") + 1], "deploy");
  assert.deepEqual(args.slice(-4), ["--", "panel.example.invalid", "/bin/sh", "-s"]);
  assert.ok(!args.join(" ").includes("S3cret"), "secret is not in the process list");
  assert.ok(stdin.includes("S3cret"));
});

test("real ssh.exe accepts the options (-G prints config, no connection)", { skip: !existsSync(SSH_BINARY) }, () => {
  const config = loadSshConfig({ CP_HOST: "panel.example.invalid", CP_SSH_KEY: "C:\\nokey" });
  const out = execFileSync(SSH_BINARY, ["-G", ...sshArgs(config)], { encoding: "utf8" });
  assert.match(out, /^stricthostkeychecking (true|yes)/m);
  assert.match(out, /^batchmode yes/m);
});

test("bad host, user or port is refused at start", () => {
  for (const env of [
    {}, { CP_HOST: "-oProxyCommand=id" }, { CP_HOST: "a b" }, { CP_HOST: "a;id" }, { CP_HOST: "user@host" },
    { CP_HOST: "h", CP_USER: "-l" }, { CP_HOST: "h", CP_USER: "a b" }, { CP_HOST: "h", CP_SSH_PORT: "22;id" },
  ]) {
    assert.throws(() => loadSshConfig(env), JSON.stringify(env));
  }
});

test("read-only by default: changes hidden and refused on call", async () => {
  for (const env of [{}, { CP_MODE: "WRITE" }, { CP_ALLOW_DELETE: "true" }]) {
    const s = await start(env);
    const tools = await s.tools();
    assert.equal(tools.length, 7);
    assert.ok(tools.every((t) => t.annotations.readOnlyHint && !t.annotations.destructiveHint));
    for (const name of ["cloudpanel_create_static_site", "cloudpanel_delete_site"]) {
      const r = await s.call(name, VALID[name]);
      assert.match(r.text, /Refused: .*read-only/);
    }
    assert.equal(s.calls().length, 0);
    assert.deepEqual(s.audit().map((l) => l.outcome), ["refused", "refused"]);
    assert.ok(!s.rawAudit().includes("S3cret"));
  }
});

test("delete needs its own switch and the exact name in confirm", async () => {
  const w = await start(WRITE);
  assert.ok(!(await w.tools()).some((t) => t.name.includes("delete")));
  assert.match((await w.call("cloudpanel_delete_site", VALID.cloudpanel_delete_site)).text, /CP_ALLOW_DELETE/);
  assert.equal(w.calls().length, 0);

  const d = await start(DELETE);
  const tool = (await d.tools()).find((t) => t.name === "cloudpanel_delete_site");
  assert.deepEqual(tool.annotations, { readOnlyHint: false, destructiveHint: true });
  assert.ok(tool.inputSchema.required.includes("confirm"));
  for (const confirm of [undefined, "", "zz-test.example.co", "ZZ-TEST.example.com", true]) {
    const r = await d.call("cloudpanel_delete_site", { domainName: "zz-test.example.com", confirm });
    assert.equal(r.isError, true, String(confirm));
  }
  assert.equal(d.calls().length, 0);
});

test("secrets are masked in output, errors and the audit log", async () => {
  for (const mode of ["ok", "fail"]) {
    const s = await start(WRITE, mode);
    const r = await s.call("cloudpanel_create_static_site", SITE);
    assert.equal(r.isError, mode === "fail");
    assert.ok(!r.text.includes("S3cret"), r.text);
    assert.match(r.text, /\*\*\*/);
    assert.ok(!s.rawAudit().includes("S3cret"), s.rawAudit());
    const [line] = s.audit();
    assert.equal(line.tool, "cloudpanel_create_static_site");
    assert.equal(line.outcome, mode === "ok" ? "ok" : "failed");
    assert.equal(line.args.siteUserPassword, "***");
  }
  const s = await start(WRITE);
  await s.call("cloudpanel_reset_user_password", { userName: "zz", password: "S3cret-pass", pass: "S3cret-pass" });
  assert.ok(!s.rawAudit().includes("S3cret"));
});

test("reads are not logged; a change does not run when the log cannot be written", async () => {
  const s = await start(WRITE);
  await s.call("cloudpanel_list_users");
  assert.equal(s.audit().length, 0);
  const bad = await start({ ...WRITE, CP_AUDIT_LOG: join(dir, "no-such-dir", "a.log") });
  assert.equal((await bad.call("cloudpanel_create_static_site", SITE)).isError, true);
  assert.equal(bad.calls().length, 0);
});

test("total timeout kills ssh; output is capped", async () => {
  const hang = await start({}, "hang", { timeoutMs: 500 });
  const began = Date.now();
  assert.match((await hang.call("cloudpanel_list_users")).text, /Timed out/);
  assert.ok(Date.now() - began < 10_000);

  const flood = await start({}, "flood", { maxBytes: 1000 });
  const r = await flood.call("cloudpanel_list_users");
  assert.match(r.text, /Output limit/);
  assert.ok(r.text.length < 200);

  await assert.rejects(
    runSsh(loadSshConfig({ CP_HOST: "h" }), "true", { binary: { file: join(dir, "missing.exe"), args: [] } }),
    /Could not start ssh/,
  );
});
