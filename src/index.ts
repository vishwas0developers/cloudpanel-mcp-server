#!/usr/bin/env node

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createServer } from "./server.js";

try {
  await createServer({ env: process.env }).connect(new StdioServerTransport());
  console.error("CloudPanel MCP server running over stdio");
} catch (e) {
  console.error(`Failed to start: ${(e as Error).message}`);
  process.exit(1);
}
