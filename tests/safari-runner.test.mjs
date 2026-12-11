import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runWebDriverBenchmark } from "../benchmarks/safari-runner.mjs";

test("Safari benchmark runner drives a W3C WebDriver session and returns its result", async () => {
  const dir = mkdtempSync(join(tmpdir(), "seqloom-webdriver-"));
  const driver = join(dir, "driver.mjs");
  const log = join(dir, "requests.jsonl");
  writeFileSync(driver, `#!/usr/bin/env node
import {createServer} from 'node:http'; import {appendFileSync} from 'node:fs';
const port=Number(process.argv[process.argv.indexOf('--port')+1]);
let shouldFail = false;
createServer((req,res) => { let text=''; req.on('data',chunk=>text+=chunk); req.on('end',()=>{
  appendFileSync(${JSON.stringify(log)},JSON.stringify({method:req.method,path:req.url,body:text?JSON.parse(text):null})+'\\n');
  let value={};
  if(req.url==='/status') value={ready:true};
  else if(req.url==='/session' && req.method==='POST') value={sessionId:'sample',capabilities:{browserName:'safari'}};
  else if(req.url.endsWith('/url')) shouldFail=JSON.parse(text).url.endsWith('/failure');
  else if(req.url.endsWith('/execute/async')) value=shouldFail?{ok:false,error:'captured browser diagnostic'}:{ok:true,result:[{dataset:'sample'}]};
  res.writeHead(200,{'content-type':'application/json'}); res.end(JSON.stringify({value}));
}); }).listen(port,'127.0.0.1');
`);
  chmodSync(driver, 0o755);
  try {
    const result = await runWebDriverBenchmark("http://127.0.0.1:12345/", driver);
    assert.deepEqual(result, [{ dataset: "sample" }]);
    const requests = readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    assert.equal(requests.find((r) => r.path === "/session/sample/url").body.url, "http://127.0.0.1:12345/");
    assert.equal(requests.find((r) => r.path === "/session/sample/timeouts").body.script, 240_000);
    assert.ok(requests.some((r) => r.path === "/session/sample/execute/async" && r.body.script.includes("__runBench")));
    assert.ok(requests.some((r) => r.method === "DELETE" && r.path === "/session/sample"));
    await assert.rejects(runWebDriverBenchmark("http://127.0.0.1:12345/failure", driver), /captured browser diagnostic/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
