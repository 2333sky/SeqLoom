#!/usr/bin/env node
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const distEntry = resolve(here, "../dist/cli/main.js");
const srcEntry = resolve(here, "../src/cli/main.ts");
const entry = existsSync(distEntry) ? distEntry : srcEntry;

const { runCli } = await import(pathToFileURL(entry).href);
const exitCode = await runCli(["mcp", ...process.argv.slice(2)]);
process.exitCode = exitCode;
