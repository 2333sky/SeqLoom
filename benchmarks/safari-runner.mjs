/** Run the same browser workload through Apple's actual Safari WebDriver on macOS. */
import { spawn } from "node:child_process";
import { createServer } from "node:net";

async function freePort() {
  const probe = createServer();
  await new Promise((resolve, reject) => { probe.once("error", reject); probe.listen(0, "127.0.0.1", resolve); });
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

export async function runWebDriverBenchmark(url, driverPath) {
  const port = await freePort();
  const driver = spawn(driverPath, ["--port", String(port)], { stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  let spawnError;
  driver.on("error", (error) => { spawnError = error; });
  driver.stdout.on("data", (chunk) => { log += chunk; });
  driver.stderr.on("data", (chunk) => { log += chunk; });
  const base = `http://127.0.0.1:${port}`;
  let sessionId;
  const request = async (method, path, body, timeout = 300_000) => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(timeout),
    });
    const payload = await res.json();
    if (!res.ok || payload.value?.error) throw new Error(`Safari WebDriver ${method} ${path}: ${JSON.stringify(payload.value)}`);
    return payload.value ?? payload;
  };
  try {
    let ready = false;
    for (let i = 0; i < 100 && !ready; i++) {
      if (spawnError) throw spawnError;
      if (driver.exitCode !== null) throw new Error(`safaridriver exited (${driver.exitCode}): ${log}`);
      try { await request("GET", "/status", undefined, 1000); ready = true; }
      catch { await new Promise((resolve) => setTimeout(resolve, 100)); }
    }
    if (!ready) throw new Error(`safaridriver startup timed out: ${log}`);
    const session = await request("POST", "/session", { capabilities: { alwaysMatch: { browserName: "safari" } } });
    sessionId = session.sessionId;
    if (!sessionId) throw new Error(`Safari returned no WebDriver session: ${JSON.stringify(session)}`);
    const prefix = `/session/${encodeURIComponent(sessionId)}`;
    await request("POST", `${prefix}/timeouts`, { script: 240_000, pageLoad: 60_000, implicit: 0 });
    await request("POST", `${prefix}/window/rect`, { width: 1280, height: 800 });
    await request("POST", `${prefix}/url`, { url });
    const response = await request("POST", `${prefix}/execute/async`, {
      script: `const done = arguments[arguments.length - 1]; Promise.resolve().then(() => window.__runBench()).then(result => done({ok:true,result}), error => done({ok:false,error:String(error) + (error && error.stack ? "\\n" + error.stack : "")}));`,
      args: [],
    });
    if (!response?.ok || !Array.isArray(response.result)) throw new Error(`Safari benchmark failed: ${response?.error ?? JSON.stringify(response)}`);
    return response.result;
  } finally {
    if (sessionId) await request("DELETE", `/session/${encodeURIComponent(sessionId)}`, undefined, 5000).catch(() => {});
    const exited = new Promise((resolve) => { if (driver.exitCode !== null || driver.signalCode !== null) resolve(); else driver.once("exit", resolve); });
    driver.kill("SIGTERM");
    await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 1500))]);
  }
}

export async function runSafariBenchmark(url) {
  if (process.platform !== "darwin") throw new Error("Safari benchmark requires macOS and safaridriver");
  return runWebDriverBenchmark(url, process.env.SAFARIDRIVER_PATH ?? "/usr/bin/safaridriver");
}
