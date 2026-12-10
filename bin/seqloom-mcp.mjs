#!/usr/bin/env node
import { runCli } from "../src/cli/main.ts";

const exitCode = await runCli(["mcp", ...process.argv.slice(2)]);
process.exitCode = exitCode;
