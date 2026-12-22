#!/usr/bin/env node
import { register } from "tsx/esm/api";

register();
const { runMcpMain } = await import("./mcp.ts");
process.exit(await runMcpMain());
