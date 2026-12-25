/**
 * The only place a remote command is built. Every value is checked by type and POSIX quoted.
 * Flags follow https://cloudpanel.io/docs/v2/cloudpanel-cli/root-user-commands and .../site-user-commands.
 * Commands marked "live check" have not been run against a real server.
 */

export class InputError extends Error {}

export interface Param {
  schema: Record<string, unknown>;
  parse: (value: unknown, name: string) => string;
  secret?: boolean;
  optional?: boolean;
  default?: string | number;
}

export interface Command {
  kind: "read" | "change" | "delete";
  description: string;
  params: Record<string, Param>;
  build: (v: Record<string, string>) => string;
  /** For kind "delete": the parameter the caller must repeat in `confirm`. */
  target?: string;
  /** Changes that overwrite something that exists. */
  overwrites?: boolean;
  timeoutMs?: number;
}

export const quote = (v: string): string => `'${v.replace(/'/g, `'\\''`)}'`;

const bad = (name: string): never => {
  // Never echo the value: it may be a secret typed into the wrong field.
  throw new InputError(`Invalid value for "${name}"`);
};

function text(pattern: RegExp, extra: Partial<Param> = {}): Param {
  return {
    schema: { type: "string" },
    parse: (v, n) => (typeof v === "string" && pattern.test(v) ? v : bad(n)),
    ...extra,
  };
}

function integer(min: number, max: number, extra: Partial<Param> = {}): Param {
  return {
    schema: { type: "integer", minimum: min, maximum: max },
    parse: (v, n) => (Number.isInteger(v) && (v as number) >= min && (v as number) <= max ? String(v) : bad(n)),
    ...extra,
  };
}

function oneOf(values: string[], extra: Partial<Param> = {}): Param {
  return {
    schema: { type: "string", enum: values },
    parse: (v, n) => (typeof v === "string" && values.includes(v) ? v : bad(n)),
    ...extra,
  };
}

const DOMAIN = /^(?=.{1,253}$)(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z][A-Za-z0-9-]{0,61}[A-Za-z0-9]$/;
const domain = text(DOMAIN);
const domainList: Param = {
  schema: { type: "array", items: { type: "string" }, minItems: 1 },
  parse: (v, n) =>
    Array.isArray(v) && v.length > 0 && v.length <= 100 && v.every((d) => typeof d === "string" && DOMAIN.test(d))
      ? v.join(",")
      : bad(n),
};

// System accounts a tool must never act as.
const RESERVED = new Set(["root", "daemon", "bin", "sys", "nobody", "www-data", "mysql", "clp", "deploy", "sshd"]);
const siteUser: Param = {
  schema: { type: "string" },
  parse: (v, n) => (typeof v === "string" && /^[a-z][a-z0-9_-]{0,31}$/.test(v) && !RESERVED.has(v) ? v : bad(n)),
};

const databaseName = text(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/);
const databaseUser = text(/^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/);
const userName = text(/^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/);
const email = text(/^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}@(?:[A-Za-z0-9-]{1,63}\.)+[A-Za-z]{2,63}$/);
const personName = text(/^\p{L}[\p{L} .'-]{0,49}$/u);
const password = text(/^[^\x00-\x1f\x7f]{8,128}$/, { secret: true });
const version = (def: string) => text(/^\d{1,2}(\.\d{1,2})?$/, { default: def });
const appPort = (def: number) => integer(1024, 65535, { default: def });
const templateName = text(/^[A-Za-z0-9][A-Za-z0-9 ._()+-]{0,63}$/, { default: "Generic" });
const timezone = text(/^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+){0,2}$/, { default: "UTC" });
const proxyUrl: Param = {
  schema: { type: "string", description: "http(s)://host:port" },
  parse: (v, n) => {
    const m = typeof v === "string" ? /^https?:\/\/[A-Za-z0-9][A-Za-z0-9.-]{0,252}(?::(\d{1,5}))?\/?$/.exec(v) : null;
    return m && Number(m[1] ?? 80) >= 1 && Number(m[1] ?? 80) <= 65535 ? (v as string) : bad(n);
  },
};
const purge = text(/^(all|[A-Za-z0-9][A-Za-z0-9_-]*(,[A-Za-z0-9][A-Za-z0-9_-]*)*|https?:\/\/[A-Za-z0-9][A-Za-z0-9.-]*(\/[A-Za-z0-9._~%\/-]*)?)$/, {
  default: "all",
});
const path = text(/^\/[A-Za-z0-9._\/-]{1,500}$/);

/** The path must be a file below /home/<user>/, with no "..", hidden option-like or empty part. */
function inHome(user: string, value: string, name: string, extension?: RegExp): string {
  const prefix = `/home/${user}/`;
  const parts = value.slice(prefix.length).split("/");
  const ok =
    value.startsWith(prefix) &&
    parts.every((p) => p !== "" && p !== "." && p !== ".." && !p.startsWith("-")) &&
    (!extension || extension.test(value));
  return ok ? value : bad(name);
}

const flags = (v: Record<string, string>, names: string[]): string =>
  names.filter((n) => v[n] !== undefined).map((n) => ` --${n}=${quote(v[n])}`).join("");

const clpctl = (command: string, v: Record<string, string> = {}, names: string[] = []): string =>
  `sudo -n clpctl ${command}${flags(v, names)}`;

/** Runs as the site user, so file access and symlinks are limited to what that user may touch. */
const asSiteUser = (user: string, command: string): string => `sudo -n -u ${quote(user)} ${command}`;

const LOG_FILES: Record<string, string> = {
  "nginx-access": "logs/nginx/access.log",
  "nginx-error": "logs/nginx/error.log",
  "php-error": "logs/php/error.log",
};

const SITE_BASE = { domainName: domain, siteUser, siteUserPassword: password };

function addSite(type: string, description: string, extra: Record<string, Param>): Command {
  return {
    kind: "change",
    description,
    params: { ...SITE_BASE, ...extra },
    build: (v) => clpctl(`site:add:${type}`, v, ["domainName", ...Object.keys(extra), "siteUser", "siteUserPassword"]),
    timeoutMs: 600_000,
  };
}

const DUMP = /\.sql(\.gz)?$/;

function databaseDump(action: "export" | "import", description: string): Command {
  return {
    kind: "change",
    overwrites: true,
    description,
    params: { databaseName, siteUser, file: path },
    // live check: db:export / db:import run as the site user.
    build: (v) =>
      asSiteUser(
        v.siteUser,
        `clpctl db:${action}${flags({ ...v, file: inHome(v.siteUser, v.file, "file", DUMP) }, ["databaseName", "file"])}`,
      ),
    timeoutMs: 600_000,
  };
}

export const COMMANDS: Record<string, Command> = {
  // Read
  cloudpanel_list_users: {
    kind: "read",
    description: "List CloudPanel users",
    params: {},
    build: () => clpctl("user:list"),
  },
  cloudpanel_list_vhost_templates: {
    kind: "read",
    description: "List vhost templates",
    params: {},
    build: () => clpctl("vhost-templates:list"),
  },
  cloudpanel_list_sites: {
    kind: "read",
    description: "List sites (names of the enabled nginx configs; clpctl has no site list command)",
    params: {},
    // live check
    build: () => "sudo -n ls -1 /etc/nginx/sites-enabled",
  },
  cloudpanel_list_services: {
    kind: "read",
    description: "List system services and their state",
    params: {},
    build: () => "systemctl list-units --type=service --all --no-pager --plain",
  },
  cloudpanel_system_info: {
    kind: "read",
    description: "Disk, memory and uptime",
    params: {},
    build: () => "df -h; free -h; uptime",
  },
  cloudpanel_site_logs: {
    kind: "read",
    description: "Last lines of a site log",
    params: { siteUser, log: oneOf(Object.keys(LOG_FILES)), lines: integer(1, 500, { default: 100 }) },
    // live check: log locations.
    build: (v) => asSiteUser(v.siteUser, `tail -n ${quote(v.lines)} -- ${quote(`/home/${v.siteUser}/${LOG_FILES[v.log]}`)}`),
  },
  server_firewall_status: {
    kind: "read",
    description: "UFW firewall state and rules",
    params: {},
    // live check
    build: () => "sudo -n ufw status verbose",
  },

  // Change
  cloudpanel_create_php_site: addSite("php", "Add a PHP site", { phpVersion: version("8.4"), vhostTemplate: templateName }),
  cloudpanel_create_nodejs_site: addSite("nodejs", "Add a Node.js site", { nodejsVersion: version("22"), appPort: appPort(3000) }),
  cloudpanel_create_python_site: addSite("python", "Add a Python site", { pythonVersion: version("3.12"), appPort: appPort(8080) }),
  cloudpanel_create_static_site: addSite("static", "Add a static site", {}),
  cloudpanel_create_reverse_proxy_site: addSite("reverse-proxy", "Add a reverse proxy site", { reverseProxyUrl: proxyUrl }),
  cloudpanel_create_mysql_database: {
    kind: "change",
    description: "Add a MySQL database and its user to a site",
    params: { domainName: domain, databaseName, databaseUserName: databaseUser, databaseUserPassword: password },
    build: (v) => clpctl("db:add", v, ["domainName", "databaseName", "databaseUserName", "databaseUserPassword"]),
  },
  cloudpanel_export_database: databaseDump("export", "Export a database to a .sql or .sql.gz file in the site user's home"),
  cloudpanel_import_database: databaseDump("import", "Import a .sql or .sql.gz file into a database (overwrites data)"),
  cloudpanel_install_ssl: {
    kind: "change",
    overwrites: true,
    description: "Install a Let's Encrypt certificate",
    params: { domainName: domain, subjectAlternativeName: { ...domainList, optional: true } },
    build: (v) => clpctl("lets-encrypt:install:certificate", v, ["domainName", "subjectAlternativeName"]),
    timeoutMs: 600_000,
  },
  cloudpanel_install_certificate: {
    kind: "change",
    overwrites: true,
    description: "Install your own certificate from files in the site user's home",
    params: {
      domainName: domain,
      siteUser,
      privateKey: path,
      certificate: path,
      certificateChain: { ...path, optional: true },
    },
    build: (v) => {
      const checked = { ...v };
      for (const n of ["privateKey", "certificate", "certificateChain"]) {
        if (v[n] !== undefined) checked[n] = inHome(v.siteUser, v[n], n);
      }
      return clpctl("site:install:certificate", checked, ["domainName", "privateKey", "certificate", "certificateChain"]);
    },
  },
  cloudpanel_create_user: {
    kind: "change",
    description: "Add a CloudPanel user (sites is required for role 'user' and not allowed otherwise)",
    params: {
      userName,
      email,
      firstName: personName,
      lastName: personName,
      password,
      role: oneOf(["admin", "site-manager", "user"]),
      sites: { ...domainList, optional: true },
      timezone,
      status: oneOf(["1", "0"], { default: "1" }),
    },
    build: (v) => {
      if ((v.role === "user") !== (v.sites !== undefined)) bad("sites");
      return clpctl("user:add", v, ["userName", "email", "firstName", "lastName", "password", "role", "sites", "timezone", "status"]);
    },
  },
  cloudpanel_reset_user_password: {
    kind: "change",
    overwrites: true,
    description: "Reset a CloudPanel user's password",
    params: { userName, password },
    build: (v) => clpctl("user:reset:password", v, ["userName", "password"]),
  },
  cloudpanel_purge_varnish: {
    kind: "change",
    description: "Purge the Varnish cache: 'all', comma separated tags, or one URL",
    params: { siteUser, purge },
    // live check: varnish-cache:purge is a site user command.
    build: (v) => asSiteUser(v.siteUser, `clpctl varnish-cache:purge${flags(v, ["purge"])}`),
  },

  // Delete
  cloudpanel_delete_site: {
    kind: "delete",
    target: "domainName",
    description: "Delete a site",
    params: { domainName: domain },
    build: (v) => `${clpctl("site:delete", v, ["domainName"])} --force`,
    timeoutMs: 600_000,
  },
  cloudpanel_delete_user: {
    kind: "delete",
    target: "userName",
    description: "Delete a CloudPanel user",
    params: { userName },
    build: (v) => clpctl("user:delete", v, ["userName"]),
  },
};
