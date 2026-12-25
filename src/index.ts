#!/usr/bin/env node

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { loadSshConfig, runSsh } from "./ssh.js";

const config = loadSshConfig(process.env);

const ssh = {
  exec: (command: string) => runSsh(config, command),
  runClpctl: (args: string) => runSsh(config, `sudo -n clpctl ${args} 2>&1`),
};

async function ensureClpctl() {
  const r = await ssh.exec("command -v clpctl");
  if (r.code !== 0) throw new Error("clpctl not found on server. Is CloudPanel installed?");
}

async function ensureDocker() {
  const r = await ssh.exec("command -v docker");
  if (r.code !== 0) throw new Error("Docker not found on server. Install it first.");
}

const server = new McpServer({
  name: "cloudpanel-mcp",
  version: "1.0.0",
  description: "Manage CloudPanel hosting — sites, databases, SSL, users, backups, Docker, and system",
});

// ──────────────────────────────────────────────
//  Sites
// ──────────────────────────────────────────────

server.tool(
  "cloudpanel_list_sites",
  "List all sites in CloudPanel",
  {},
  async () => {
    try {
      await ensureClpctl();
      const sites = (await ssh.exec("ls -1 /etc/nginx/sites-enabled")).stdout;
      return { content: [{ type: "text", text: JSON.stringify(sites, null, 2) }] };
    } catch (e: any) {
      return { content: [{ type: "text", text: `Error: ${e.message}` }], isError: true };
    }
  }
);

server.tool(
  "cloudpanel_create_php_site",
  "Create a PHP site",
  {
    domainName: z.string().describe("Domain name (e.g. example.com)"),
    phpVersion: z.string().default("8.3").describe("PHP version (8.1, 8.2, 8.3, 8.4)"),
    siteUser: z.string().optional().describe("System user for the site"),
    webTemplate: z.string().optional().describe("Vhost template (e.g. 'WordPress')"),
  },
  async ({ domainName, phpVersion, siteUser, webTemplate }) => {
    try {
      await ensureClpctl();
      let cmd = `site:add:php --domainName=${domainName} --phpVersion=${phpVersion}`;
      if (siteUser) cmd += ` --siteUser=${siteUser}`;
      if (webTemplate) cmd += ` --vhostTemplate='${webTemplate}'`;
      const result = await ssh.runClpctl(cmd);
      return { content: [{ type: "text", text: result.stdout || result.stderr || "Site created" }] };
    } catch (e: any) {
      return { content: [{ type: "text", text: `Error: ${e.message}` }], isError: true };
    }
  }
);

server.tool(
  "cloudpanel_create_nodejs_site",
  "Create a Node.js site",
  {
    domainName: z.string().describe("Domain name"),
    nodeVersion: z.string().default("22").describe("Node.js version (18, 20, 22)"),
    appPort: z.number().default(3000).describe("Application port"),
    appPath: z.string().optional().describe("Path to app directory"),
  },
  async ({ domainName, nodeVersion, appPort, appPath }) => {
    try {
      await ensureClpctl();
      let cmd = `site:add:nodejs --domainName=${domainName} --nodeVersion=${nodeVersion} --appPort=${appPort}`;
      if (appPath) cmd += ` --appPath=${appPath}`;
      const result = await ssh.runClpctl(cmd);
      return { content: [{ type: "text", text: result.stdout || result.stderr || "Node.js site created" }] };
    } catch (e: any) {
      return { content: [{ type: "text", text: `Error: ${e.message}` }], isError: true };
    }
  }
);

server.tool(
  "cloudpanel_create_python_site",
  "Create a Python (pipenv/wsgi) site via CloudPanel",
  {
    domainName: z.string().describe("Domain name"),
    pythonVersion: z.string().default("3.12").describe("Python version (3.11, 3.12, 3.13)"),
    appPort: z.number().default(8000).describe("Application port"),
    appPath: z.string().optional().describe("Path to app directory"),
    appType: z.enum(["wsgi", "asgi"]).default("asgi").describe("Application interface: wsgi (Flask/Django) or asgi (FastAPI)"),
  },
  async ({ domainName, pythonVersion, appPort, appPath, appType }) => {
    try {
      await ensureClpctl();
      let cmd = `site:add:python --domainName=${domainName} --pythonVersion=${pythonVersion} --appPort=${appPort}`;
      if (appPath) cmd += ` --appPath=${appPath}`;
      if (appType === "asgi") cmd += ` --appType=asgi`;
      const result = await ssh.runClpctl(cmd);
      return { content: [{ type: "text", text: result.stdout || result.stderr || "Python site created" }] };
    } catch (e: any) {
      return { content: [{ type: "text", text: `Error: ${e.message}` }], isError: true };
    }
  }
);

server.tool(
  "cloudpanel_create_reverse_proxy_site",
  "Create a reverse proxy site (for Docker containers)",
  {
    domainName: z.string().describe("Domain name"),
    proxyPort: z.number().describe("Proxy port (e.g. 3000, 8000)"),
    proxyHost: z.string().default("127.0.0.1").describe("Proxy host"),
    siteUser: z.string().optional(),
  },
  async ({ domainName, proxyPort, proxyHost, siteUser }) => {
    try {
      await ensureClpctl();
      let cmd = `site:add:reverse-proxy --domainName=${domainName}`;
      cmd += ` --reverseProxyUrl=http://${proxyHost}:${proxyPort}`;
      if (siteUser) cmd += ` --siteUser=${siteUser}`;
      const result = await ssh.runClpctl(cmd);
      return { content: [{ type: "text", text: result.stdout || result.stderr || "Reverse proxy site created" }] };
    } catch (e: any) {
      return { content: [{ type: "text", text: `Error: ${e.message}` }], isError: true };
    }
  }
);

server.tool(
  "cloudpanel_create_static_site",
  "Create a static HTML site",
  {
    domainName: z.string().describe("Domain name"),
    siteUser: z.string().optional(),
  },
  async ({ domainName, siteUser }) => {
    try {
      await ensureClpctl();
      let cmd = `site:add:static --domainName=${domainName}`;
      if (siteUser) cmd += ` --siteUser=${siteUser}`;
      const result = await ssh.runClpctl(cmd);
      return { content: [{ type: "text", text: result.stdout || result.stderr || "Static site created" }] };
    } catch (e: any) {
      return { content: [{ type: "text", text: `Error: ${e.message}` }], isError: true };
    }
  }
);

server.tool(
  "cloudpanel_delete_site",
  "Delete a site from CloudPanel",
  {
    domainName: z.string().describe("Domain name to delete"),
    deleteDirectory: z.boolean().default(false).describe("Delete site directory"),
  },
  async ({ domainName, deleteDirectory }) => {
    try {
      await ensureClpctl();
      let cmd = `site:delete --domainName=${domainName}`;
      if (deleteDirectory) cmd += ` --deleteHomeDirectory`;
      const result = await ssh.runClpctl(cmd);
      return { content: [{ type: "text", text: result.stdout || result.stderr || "Site deleted" }] };
    } catch (e: any) {
      return { content: [{ type: "text", text: `Error: ${e.message}` }], isError: true };
    }
  }
);

// ──────────────────────────────────────────────
//  SSL
// ──────────────────────────────────────────────

server.tool(
  "cloudpanel_install_ssl",
  "Install Let's Encrypt SSL certificate for a domain",
  {
    domainName: z.string().describe("Domain name"),
    email: z.string().email().optional().describe("Email for Let's Encrypt notifications"),
  },
  async ({ domainName, email }) => {
    try {
      await ensureClpctl();
      let cmd = `lets-encrypt:install --domainName=${domainName}`;
      if (email) cmd += ` --email=${email}`;
      const result = await ssh.runClpctl(cmd);
      return { content: [{ type: "text", text: result.stdout || result.stderr || "SSL certificate installed" }] };
    } catch (e: any) {
      return { content: [{ type: "text", text: `Error: ${e.message}` }], isError: true };
    }
  }
);

server.tool(
  "cloudpanel_list_ssl_certificates",
  "List SSL certificates for a domain",
  {
    domainName: z.string().describe("Domain name"),
  },
  async ({ domainName }) => {
    try {
      const result = await ssh.exec(`clpctl lets-encrypt:list --domainName=${domainName} 2>/dev/null || openssl x509 -in /etc/letsencrypt/live/${domainName}/cert.pem -text -noout 2>/dev/null || echo 'No certificate found'`);
      return { content: [{ type: "text", text: result.stdout }] };
    } catch (e: any) {
      return { content: [{ type: "text", text: `Error: ${e.message}` }], isError: true };
    }
  }
);

// ──────────────────────────────────────────────
//  Database
// ──────────────────────────────────────────────

server.tool(
  "cloudpanel_create_mysql_database",
  "Create a MySQL database",
  {
    databaseName: z.string().describe("Database name"),
  },
  async ({ databaseName }) => {
    try {
      await ensureClpctl();
      const result = await ssh.runClpctl(`database:add --databaseName=${databaseName} --databaseType=mysql`);
      return { content: [{ type: "text", text: result.stdout || result.stderr || "Database created" }] };
    } catch (e: any) {
      return { content: [{ type: "text", text: `Error: ${e.message}` }], isError: true };
    }
  }
);

server.tool(
  "cloudpanel_create_mysql_user",
  "Create a MySQL database user",
  {
    userName: z.string().describe("Username"),
    password: z.string().describe("Password"),
    databaseName: z.string().optional().describe("Database to grant access to"),
  },
  async ({ userName, password, databaseName }) => {
    try {
      await ensureClpctl();
      let cmd = `database:user:add --userName=${userName} --password=${password} --databaseType=mysql`;
      if (databaseName) cmd += ` --databaseName=${databaseName}`;
      const result = await ssh.runClpctl(cmd);
      return { content: [{ type: "text", text: result.stdout || result.stderr || "User created" }] };
    } catch (e: any) {
      return { content: [{ type: "text", text: `Error: ${e.message}` }], isError: true };
    }
  }
);

server.tool(
  "cloudpanel_delete_mysql_database",
  "Delete a MySQL database",
  {
    databaseName: z.string().describe("Database name"),
  },
  async ({ databaseName }) => {
    try {
      await ensureClpctl();
      const result = await ssh.runClpctl(`database:delete --databaseName=${databaseName} --databaseType=mysql`);
      return { content: [{ type: "text", text: result.stdout || result.stderr || "Database deleted" }] };
    } catch (e: any) {
      return { content: [{ type: "text", text: `Error: ${e.message}` }], isError: true };
    }
  }
);

server.tool(
  "cloudpanel_delete_mysql_user",
  "Delete a MySQL database user",
  {
    userName: z.string().describe("Username"),
  },
  async ({ userName }) => {
    try {
      await ensureClpctl();
      const result = await ssh.runClpctl(`database:user:delete --userName=${userName} --databaseType=mysql`);
      return { content: [{ type: "text", text: result.stdout || result.stderr || "User deleted" }] };
    } catch (e: any) {
      return { content: [{ type: "text", text: `Error: ${e.message}` }], isError: true };
    }
  }
);

server.tool(
  "cloudpanel_create_postgresql_database",
  "Create a PostgreSQL database (if available)",
  {
    databaseName: z.string().describe("Database name"),
  },
  async ({ databaseName }) => {
    try {
      await ensureClpctl();
      const result = await ssh.runClpctl(`database:add --databaseName=${databaseName} --databaseType=postgresql`);
      return { content: [{ type: "text", text: result.stdout || result.stderr || "PostgreSQL database created" }] };
    } catch (e: any) {
      return { content: [{ type: "text", text: `Error: ${e.message}` }], isError: true };
    }
  }
);

server.tool(
  "cloudpanel_export_database",
  "Export a database dump",
  {
    databaseName: z.string().describe("Database name"),
    databaseType: z.enum(["mysql", "postgresql"]).default("mysql"),
    filePath: z.string().optional().describe("Output file path on server"),
  },
  async ({ databaseName, databaseType, filePath }) => {
    try {
      const outputFile = filePath || `/root/${databaseName}_dump.sql`;
      let cmd: string;
      if (databaseType === "mysql") {
        const { stdout: creds } = await ssh.exec("cat /root/.my.cnf 2>/dev/null || echo '[client]\nuser=root\npassword='");
        cmd = `mysqldump ${databaseName} > ${outputFile}`;
      } else {
        cmd = `pg_dump ${databaseName} > ${outputFile}`;
      }
      const result = await ssh.exec(cmd);
      return { content: [{ type: "text", text: `Database exported to ${outputFile}\n${result.stdout}` }] };
    } catch (e: any) {
      return { content: [{ type: "text", text: `Error: ${e.message}` }], isError: true };
    }
  }
);

server.tool(
  "cloudpanel_import_database",
  "Import a database from a dump file",
  {
    databaseName: z.string().describe("Target database name"),
    filePath: z.string().describe("Path to SQL dump file on server"),
    databaseType: z.enum(["mysql", "postgresql"]).default("mysql"),
  },
  async ({ databaseName, filePath, databaseType }) => {
    try {
      let cmd: string;
      if (databaseType === "mysql") {
        cmd = `mysql ${databaseName} < ${filePath}`;
      } else {
        cmd = `psql -d ${databaseName} -f ${filePath}`;
      }
      const result = await ssh.exec(cmd);
      return { content: [{ type: "text", text: `Import complete\n${result.stdout}` }] };
    } catch (e: any) {
      return { content: [{ type: "text", text: `Error: ${e.message}` }], isError: true };
    }
  }
);

// ──────────────────────────────────────────────
//  System
// ──────────────────────────────────────────────

server.tool(
  "cloudpanel_system_info",
  "Get system information (OS, memory, disk, uptime, Docker version)",
  {},
  async () => {
    try {
      const info = (await ssh.exec("df -h; free -h; uptime")).stdout;
      return { content: [{ type: "text", text: JSON.stringify(info, null, 2) }] };
    } catch (e: any) {
      return { content: [{ type: "text", text: `Error: ${e.message}` }], isError: true };
    }
  }
);

// ──────────────────────────────────────────────
//  Users
// ──────────────────────────────────────────────

server.tool(
  "cloudpanel_list_users",
  "List system users",
  {},
  async () => {
    try {
      const result = await ssh.exec("cat /etc/passwd | grep -E '/home/' | cut -d: -f1,3,6 | sort");
      return { content: [{ type: "text", text: result.stdout || "No users found" }] };
    } catch (e: any) {
      return { content: [{ type: "text", text: `Error: ${e.message}` }], isError: true };
    }
  }
);

server.tool(
  "cloudpanel_create_user",
  "Create a system user (for FTP/site access)",
  {
    userName: z.string().describe("Username"),
    password: z.string().describe("Password"),
    homeDirectory: z.string().optional().describe("Home directory path"),
  },
  async ({ userName, password, homeDirectory }) => {
    try {
      let cmd = `user:add --userName=${userName} --password=${password}`;
      if (homeDirectory) cmd += ` --homeDirectory=${homeDirectory}`;
      const result = await ssh.runClpctl(cmd);
      return { content: [{ type: "text", text: result.stdout || result.stderr || "User created" }] };
    } catch (e: any) {
      return { content: [{ type: "text", text: `Error: ${e.message}` }], isError: true };
    }
  }
);

server.tool(
  "cloudpanel_delete_user",
  "Delete a system user",
  {
    userName: z.string().describe("Username"),
  },
  async ({ userName }) => {
    try {
      const result = await ssh.runClpctl(`user:delete --userName=${userName}`);
      return { content: [{ type: "text", text: result.stdout || result.stderr || "User deleted" }] };
    } catch (e: any) {
      return { content: [{ type: "text", text: `Error: ${e.message}` }], isError: true };
    }
  }
);

// ──────────────────────────────────────────────
//  Backups
// ──────────────────────────────────────────────

server.tool(
  "cloudpanel_create_backup",
  "Create a CloudPanel backup",
  {
    backupDirectory: z.string().default("/root/backups").describe("Backup directory"),
  },
  async ({ backupDirectory }) => {
    try {
      const result = await ssh.runClpctl(`backup:add --backupDirectory=${backupDirectory}`);
      return { content: [{ type: "text", text: result.stdout || result.stderr || "Backup created" }] };
    } catch (e: any) {
      return { content: [{ type: "text", text: `Error: ${e.message}` }], isError: true };
    }
  }
);

server.tool(
  "cloudpanel_list_backups",
  "List CloudPanel backups",
  {},
  async () => {
    try {
      const result = await ssh.exec("ls -lh /root/backups/ 2>/dev/null || echo 'No backups directory found'");
      return { content: [{ type: "text", text: result.stdout }] };
    } catch (e: any) {
      return { content: [{ type: "text", text: `Error: ${e.message}` }], isError: true };
    }
  }
);

server.tool(
  "cloudpanel_delete_backup",
  "Delete a CloudPanel backup",
  {
    fileName: z.string().describe("Backup filename to delete"),
  },
  async ({ fileName }) => {
    try {
      const result = await ssh.exec(`rm -f /root/backups/${fileName}`);
      return { content: [{ type: "text", text: `Backup ${fileName} deleted` }] };
    } catch (e: any) {
      return { content: [{ type: "text", text: `Error: ${e.message}` }], isError: true };
    }
  }
);

// ──────────────────────────────────────────────
//  Docker
// ──────────────────────────────────────────────

// ──────────────────────────────────────────────
//  Server Install Tools
// ──────────────────────────────────────────────

// ──────────────────────────────────────────────
//  Deploy — Project
// ──────────────────────────────────────────────

// ──────────────────────────────────────────────
//  Firewall & Network
// ──────────────────────────────────────────────

server.tool(
  "server_firewall_status",
  "Check firewall status and rules (UFW or iptables).",
  {
    detailed: z.boolean().default(false).describe("Show full rule list"),
  },
  async ({ detailed }) => {
    const results: string[] = [];
    const { stdout: ufwStatus } = await ssh.exec("ufw status verbose 2>/dev/null || echo 'UFW not active'");
    results.push(`🛡️ UFW:\n${ufwStatus.trim()}`);
    if (detailed) {
      const { stdout: iptables } = await ssh.exec("iptables -L -n --line-numbers 2>/dev/null | head -60 || echo 'no iptables'");
      results.push(`\n📋 IPTABLES:\n${iptables.trim()}`);
    }
    const { stdout: listening } = await ssh.exec("ss -tlnp 2>/dev/null | head -30 || netstat -tlnp 2>/dev/null | head -30");
    results.push(`\n🔌 Listening ports:\n${listening.trim()}`);
    return { content: [{ type: "text", text: results.join("\n") }] };
  }
);

// ──────────────────────────────────────────────
//  Escape Hatch: Raw command
// ──────────────────────────────────────────────

// ──────────────────────────────────────────────
//  Start
// ──────────────────────────────────────────────

async function main() {
  try {
    const transport = new StdioServerTransport();
    await server.connect(transport);
    console.error("CloudPanel MCP Server running over stdio");
    console.error(`Connecting to ${config.user}@${config.host}:${config.port}`);
  } catch (e) {
    console.error("Failed to start MCP server:", e);
    process.exit(1);
  }
}

main();
