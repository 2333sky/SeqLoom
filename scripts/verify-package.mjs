/** Build a tarball, install it into an empty project, and exercise its public Node entry points. */
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const temp = mkdtempSync(join(tmpdir(), 'seqloom-package-'));
const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
async function checkInstalledBrowser(temp, chromePath) {
  const html = `<!doctype html><html><body><div id="a"></div><div id="b"></div><div id="c"></div><script type="module">
    import {createViewer, registerSeqLoomViewer} from '/node_modules/seqloom/dist/viewer/index.js';
    import {parseAlignment, buildProjection} from '/node_modules/seqloom/dist/index.js';
    import {MatrixCanvasRenderer, MonochromeGlyphAtlas, ViewportGeometry} from '/node_modules/seqloom/dist/renderer/index.js';
    import {ViewerController} from '/node_modules/seqloom/dist/viewer/headless.js';
    import {mountAlignmentMatrix} from '/node_modules/seqloom/dist/viewer/matrix.js';
    import {mountMsa} from '/node_modules/seqloom/dist/viewer/host.js';
    import {mountColumnFilter} from '/node_modules/seqloom/dist/viewer/components.js';
    import {Component, createRoot, React, mountStudioTools} from '/react-bundle.js';
    const source = '>a\\nAAAA\\n>b\\nAAAA\\n';
    try {
      {
        const host=document.createElement("div");
        host.style.cssText="width:1100px;height:580px";document.body.append(host);
        const text=">ref OS=Species A\\nACgg-D\\n>second\\nACED\\n";
        const local=parseAlignment(text,{format:"a3m",computeSha256:true});
        let receive, sent, status, emitted=0;
        const abort=new AbortController();
        const msa=mountMsa(host,{
          format:"a3m",source:async()=>new TextEncoder().encode(text).buffer,signal:abort.signal,
          link:{rowId:"r0",anchorSha256:local.getRowSequenceIdentity(0).sha256,sourceSha256:local.source.sha256,
            emitAnchorSelection:event=>{sent=event;emitted++},subscribeMappedSelection:fn=>{receive=fn;return ()=>receive=null},
            reportMapping:result=>status=result.status}
        });
        await msa.ready;
        await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
        const click=(canvas,x,y)=>{
          const rect=canvas.getBoundingClientRect();
          canvas.dispatchEvent(new MouseEvent("click",{clientX:rect.left+x,clientY:rect.top+y,bubbles:true}));
        };
        const cv=msa.root.querySelector(".sl-reference-band canvas");
        click(cv,44,25);
        if(msa.controller.selection?.afterMatchColumn!==2)throw Error("Insertion badge failed");
        click(msa.root.querySelector(".sl-ruler canvas"),77,10);
        if(sent?.keys[0]!==5)throw Error("Reference emission failed "+status);
        receive({anchorSpace:"bio.seq.ref@1",keys:[2],intent:"focus"});
        if(msa.controller.selection?.column!==2||sent.keys[0]!==5)throw Error("Mapped focus failed");
        const tools=mountStudioTools(msa);
        click(msa.root.querySelector(".sl-ruler canvas"),77,10);
        if(emitted!==2 || host.querySelectorAll(".sl-name-resize").length!==1)throw Error("Studio duplicated controls or events");
        tools.dispose();
        receive({anchorSpace:"bio.seq.ref@1",keys:[2],intent:"focus"});
        msa.names.resize(320);
        const snapshot=msa.snapshot();
        abort.abort();
        if(receive||host.childElementCount)throw Error("Host disposal failed");
        const next=mountMsa(host,{format:"a3m",source:new Blob([text]),ephemeralState:snapshot});
        await next.ready;
        if(next.names.width!==320||next.controller.selection?.column!==2)throw Error("Restore failed");
        next.dispose();host.remove();
      }
      const model = parseAlignment('>a\\nAC-DEFGHIKLM\\n>b\\nAV-DEFGHIKLM\\n', {format:'fasta'});
      {
        const host = document.createElement('div'), controls = document.createElement('div');
        host.style.cssText = "width:100px;height:48px";
        document.body.append(host, controls);
        const controller = new ViewerController();
        const matrix = mountAlignmentMatrix(host, {controller});
        const filter = mountColumnFilter(controls, {controller});
        const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
        await controller.load(model);
        await frame();
        const canvas = host.querySelector('canvas');
        const context = canvas.getContext('2d');
        const pixels = () => context.getImageData(0,0,canvas.width,canvas.height).data;
        const before = pixels();
        if (!before.some(value => value)) throw Error('Standalone matrix is blank');
        const stage = matrix.element;
        stage.dispatchEvent(new WheelEvent('wheel', {deltaX:28}));
        if (controller.viewport.scrollX !== 28) throw Error('Wheel scroll failed');
        controls.querySelector('input').value = '2,7-8';
        controls.querySelector('button').click();
        await frame();
        const after = pixels();
        if (!after.some((value,i) => value !== before[i])) throw Error('Matrix did not redraw after filtering');
        const bounds = stage.getBoundingClientRect();
        const click = x => stage.dispatchEvent(new MouseEvent('click', {clientX:bounds.left+x,clientY:bounds.top+4}));
        click(16);
        if (controller.selection) throw Error('Break hit should be ignored');
        click(26);
        if (controller.selection?.column !== 7) throw Error('Matrix lost original match column');
        stage.dispatchEvent(new KeyboardEvent('keydown', {key:'ArrowRight'}));
        if (controller.selection?.column !== 8) throw Error('Keyboard navigation lost projection');
        stage.dispatchEvent(new WheelEvent('wheel', {ctrlKey:true, deltaY:-1, clientX:bounds.left+5,clientY:bounds.top+5}));
        if (controller.viewport.cellWidth <= 14) throw Error('Matrix zoom failed');
        host.style.display = 'none';
        await frame();
        host.style.width = '150px'; host.style.display = '';
        await frame(); await frame();
        if (canvas.width !== Math.round(150*devicePixelRatio)) throw Error('Matrix resize failed');
        matrix.dispose(); matrix.dispose();
        if (host.childElementCount || controller.isDisposed) throw Error('Matrix owns more than its own DOM');
        controls.querySelectorAll('button')[1].click();
        if (controller.projection.visibleCols.length !== 12) throw Error('Filter stopped responding');
        mountAlignmentMatrix(host, {controller});
        controller.dispose();
        if (host.childElementCount || controls.childElementCount) throw Error('Controller disposal leaked components');
        filter.dispose(); host.remove(); controls.remove();
      }
      const projection = buildProjection(model, {columnRanges:[[1,4],[7,12]]});
      const viewport = new ViewportGeometry({viewportWidth:180,viewportHeight:45,cellWidth:14,cellHeight:18,dpr:2});
      viewport.syncProjection(projection); viewport.setScroll(3, 2);
      const contextOptions = {willReadFrequently:true};
      for (const palette of ['clustal', 'identity']) {
        const canvases = [document.createElement('canvas'), document.createElement('canvas')];
        for (const canvas of canvases) {canvas.width=360; canvas.height=90;}
        const renderers = [
          new MatrixCanvasRenderer(new MonochromeGlyphAtlas(undefined, contextOptions)),
          new MatrixCanvasRenderer(new MonochromeGlyphAtlas(undefined, contextOptions), true),
        ];
        const contexts = canvases.map((canvas) => canvas.getContext('2d', contextOptions));
        const metrics = contexts.map((context, i) => renderers[i].render(context,
          {model,projection,viewport,palette,referenceRow:0,backgroundColor:'#ffffff'}));
        if (metrics[1].drawCalls >= metrics[0].drawCalls) throw Error('Software text batching did not reduce glyph draw calls');
        const baseline = contexts[0].getImageData(0,0,360,90).data;
        const batched = contexts[1].getImageData(0,0,360,90).data;
        let totalDifference = 0, changedComponents = 0;
        for (let i=0; i<baseline.length; i++) {
          const delta = Math.abs(baseline[i]-batched[i]);
          totalDifference += delta; if (delta > 8) changedComponents++;
        }
        if (totalDifference / baseline.length > 0.3 || changedComponents > baseline.length * 0.002) {
          throw Error('Batched glyph pixels differ from atlas in ' + palette + ': ' + totalDifference + '/' + changedComponents);
        }
        renderers.forEach((renderer) => renderer.dispose());
      }
      // Simulate a driver that cannot read its default canvas but can read a
      // willReadFrequently canvas. Verify the actual installed Viewer, atlas
      // and PNG exporter all use the fallback and still draw glyph pixels.
      const originalHtmlContext = HTMLCanvasElement.prototype.getContext;
      const originalOffscreenContext = typeof OffscreenCanvas !== 'undefined' ? OffscreenCanvas.prototype.getContext : null;
      const fallbackContexts = {blocked:0, html:0, offscreen:0};
      HTMLCanvasElement.prototype.getContext = function(type, options) {
        const ctx = originalHtmlContext.call(this, type, options);
        if (type === '2d' && options?.willReadFrequently) fallbackContexts.html++;
        if (type === '2d' && ctx && this.width === 1 && this.height === 1 && !options?.willReadFrequently) {
          fallbackContexts.blocked++;
          Object.defineProperty(ctx, 'getImageData', {configurable:true, value:() => { throw Error('forced default canvas readback failure'); }});
        }
        return ctx;
      };
      if (originalOffscreenContext) OffscreenCanvas.prototype.getContext = function(type, options) {
        if (type === '2d' && options?.willReadFrequently) fallbackContexts.offscreen++;
        return originalOffscreenContext.call(this, type, options);
      };
      try {
        const host = document.createElement('div'); host.style.cssText = 'width:800px;height:400px'; document.body.append(host);
        const fallbackViewer = createViewer(host, {worker:'none', presentation:'embedded'});
        await fallbackViewer.controller.load(source, {format:'fasta'});
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const matrix = fallbackViewer.root.querySelector('.sl-stage canvas');
        const ctx = matrix.getContext('2d');
        const pixels = ctx.getImageData(0, 0, Math.min(100, matrix.width), Math.min(100, matrix.height)).data;
        const colors = new Set(); for (let i = 0; i < pixels.length; i += 4) colors.add(pixels[i]+','+pixels[i+1]+','+pixels[i+2]+','+pixels[i+3]);
        const png = await fallbackViewer.exportPngBlob(300, {layout:{widthMm:12}});
        fallbackViewer.dispose(); host.remove();
        if (!fallbackContexts.blocked || !fallbackContexts.html || (originalOffscreenContext && !fallbackContexts.offscreen) ||
            ctx.getContextAttributes?.().willReadFrequently !== true || colors.size < 4 || png.size < 100) {
          throw Error('Canvas readback fallback failed: ' + JSON.stringify({...fallbackContexts, colors:colors.size, pngBytes:png.size}));
        }
      } finally {
        HTMLCanvasElement.prototype.getContext = originalHtmlContext;
        if (originalOffscreenContext) OffscreenCanvas.prototype.getContext = originalOffscreenContext;
      }
      const a = createViewer(document.querySelector('#a'));
      await a.controller.load(source, {format:'fasta'});
      if (!a.controller.workerActive || a.controller.model.width !== 4) throw Error('default module worker failed');
      const b = createViewer(document.querySelector('#b'), {worker: () => new Worker('/node_modules/seqloom/dist/worker/entry.js', {type:'module'})});
      await b.controller.load(source, {format:'fasta'});
      if (!b.controller.workerActive || b.controller.model.width !== 4) throw Error('injected worker failed');
      const workerSource = await (await fetch('/worker.js')).text();
      const blobUrl = URL.createObjectURL(new Blob([workerSource], {type:'text/javascript'}));
      const c = createViewer(document.querySelector('#c'), {worker: () => new Worker(blobUrl, {type:'module'})});
      await c.controller.load(source, {format:'fasta'});
      if (!c.controller.workerActive || c.controller.model.width !== 4) throw Error('blob worker failed');
      registerSeqLoomViewer(); const element = document.createElement('seqloom-viewer');
      document.body.append(element);
      const ready = new Promise((resolve, reject) => {
        element.addEventListener('seqloom-model-ready', resolve, {once:true});
        element.addEventListener('seqloom-error', (e) => reject(Error(e.detail.message)), {once:true});
      });
      element.source = source; await ready;
      if (element.instance.controller.model.width !== 4) throw Error('web component failed');
      const reactHost = document.createElement('div'); document.body.append(reactHost);
      const root = createRoot(reactHost);
      const reactReady = new Promise((resolve, reject) => root.render(React.createElement(Component, {
        source, format:'fasta', worker: () => new Worker('/worker.js', {type:'module'}),
        onEvent: (ev) => { if (ev.type === 'model.ready') resolve(); if (ev.type === 'error') reject(Error(ev.message)); }
      })));
      await reactReady;
      root.unmount(); reactHost.remove();
      const frame = document.createElement('iframe');
      const csp = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(Error('CSP test timed out')), 10000);
        const listener = (event) => {
          if (event.origin !== location.origin || event.source !== frame.contentWindow || event.data?.tag !== 'seqloom-csp') return;
          clearTimeout(timer); window.removeEventListener('message', listener);
          event.data.error ? reject(Error(event.data.error)) : resolve(event.data);
        };
        window.addEventListener('message', listener);
      });
      frame.src = '/csp'; document.body.append(frame);
      const cspResult = await csp; frame.remove();
      a.dispose(); b.dispose(); c.dispose(); element.remove(); URL.revokeObjectURL(blobUrl);
      window.__packageResult = {msaHost:true, standaloneMatrix:true, softwareTextMatchesAtlas:true, canvasReadbackFallback:true, defaultModuleWorker:true, injectedWorker:true, blobWorker:true, webComponent:true, reactBundle:true, cspFallback:cspResult.behavior};
    } catch (e) { window.__packageResult = {error:String(e?.stack || e)}; }
  </script></body></html>`;
  const cspHtml = `<!doctype html><html><body><div id="fallback"></div><div id="auto"></div><script type="module">
    import {createViewer} from '/node_modules/seqloom/dist/viewer/index.js';
    try {
      const source = '>a\\nAAAA\\n';
      const fallback = createViewer(document.querySelector('#fallback'), {worker:'none'});
      await fallback.controller.load(source, {format:'fasta'});
      if (fallback.controller.workerActive || fallback.controller.model.width !== 4) throw Error('CSP in-process fallback failed');
      const auto = createViewer(document.querySelector('#auto'));
      let sawError = false;
      auto.subscribe((event) => { if (event.type === 'error') sawError = true; });
      const outcome = await Promise.race([
        auto.controller.load(source, {format:'fasta'}).then(() => auto.controller.workerActive ? 'unexpected-worker' : 'constructor-fallback', () => sawError ? 'reported-async-error' : 'unreported-error'),
        new Promise((resolve) => setTimeout(() => resolve('timeout'), 5000))
      ]);
      fallback.dispose(); auto.dispose();
      if (!['constructor-fallback', 'reported-async-error'].includes(outcome)) throw Error('Unexpected CSP Worker behavior: ' + outcome);
      parent.postMessage({tag:'seqloom-csp', behavior:outcome}, location.origin);
    } catch (error) { parent.postMessage({tag:'seqloom-csp', error:String(error?.stack || error)}, location.origin); }
  </script></body></html>`;
  const server = createServer((req, res) => {
    if (req.url === '/') { res.writeHead(200, {'content-type':'text/html'}); res.end(html); return; }
    if (req.url === '/csp') {
      res.writeHead(200, {'content-type':'text/html', 'content-security-policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; worker-src 'none'"});
      res.end(cspHtml); return;
    }
    const path = resolve(temp, `.${req.url}`);
    if (!path.startsWith(`${temp}/`) || !existsSync(path)) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, {'content-type':'text/javascript'}); res.end(readFileSync(path));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const profile = join(temp, 'chrome-profile');
  // Give Chromium its own process group so its renderer and crash-handler
  // children cannot keep writing the temporary profile after the parent exits.
  const detached = process.platform !== 'win32';
  const chrome = spawn(chromePath, ['--headless=new', '--no-sandbox', '--disable-dev-shm-usage', '--remote-debugging-port=0', `--user-data-dir=${profile}`, `http://127.0.0.1:${server.address().port}/`], {detached, stdio:['ignore','ignore','pipe']});
  try {
    const wsUrl = await new Promise((resolve, reject) => {
      let log = '';
      const timer = setTimeout(() => reject(Error(`Browser startup timeout: ${log}`)), 15000);
      chrome.stderr.on('data', (chunk) => { log += chunk; const match = /DevTools listening on (ws:\/\/[^\s]+)/.exec(log); if (match) { clearTimeout(timer); resolve(match[1]); } });
      chrome.once('error', (error) => { clearTimeout(timer); reject(error); });
      chrome.once('exit', (code) => { clearTimeout(timer); reject(Error(`Browser exited (${code}): ${log}`)); });
    });
    const base = wsUrl.replace(/^ws:/, 'http:').replace(/\/devtools\/browser\/.*$/, '');
    let page;
    for (let i = 0; i < 50 && !page; i++) {
      page = (await (await fetch(`${base}/json/list`)).json()).find((p) => p.type === 'page' && p.url.startsWith('http://127.0.0.1'));
      if (!page) await new Promise((r) => setTimeout(r, 100));
    }
    if (!page) throw Error('Browser page not found');
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.addEventListener('open', resolve, {once:true}); ws.addEventListener('error', reject, {once:true}); });
    let id = 0;
    const evaluate = (expression) => new Promise((resolve, reject) => {
      const current = ++id;
      const onMessage = (event) => { const reply = JSON.parse(event.data); if (reply.id !== current) return; ws.removeEventListener('message', onMessage); reply.error ? reject(Error(reply.error.message)) : resolve(reply.result.result.value); };
      ws.addEventListener('message', onMessage);
      ws.send(JSON.stringify({id:current, method:'Runtime.evaluate', params:{expression, returnByValue:true}}));
    });
    let result;
    for (let i = 0; i < 200 && !result; i++) { result = await evaluate('window.__packageResult'); if (!result) await new Promise((r) => setTimeout(r, 100)); }
    ws.close();
    if (!result || result.error) throw Error(`Installed browser checks failed: ${result?.error ?? 'timeout'}`);
    return result;
  } finally {
    const exited = new Promise((resolve) => { if (!chrome.pid || chrome.exitCode !== null || chrome.signalCode !== null) resolve(); else chrome.once('exit', resolve); });
    const stop = (signal) => {
      if (!chrome.pid) return;
      try { process.kill(detached ? -chrome.pid : chrome.pid, signal); }
      catch (error) { if (error.code !== 'ESRCH') throw error; }
    };
    const waitForExit = () => new Promise((resolve) => {
      const timer = setTimeout(resolve, 3000);
      exited.then(() => { clearTimeout(timer); resolve(); });
    });
    stop('SIGTERM');
    await waitForExit();
    // The parent can exit before its children; terminate any group survivors.
    stop('SIGKILL');
    await waitForExit();
    server.close();
  }
}
try {
  const packOutput = run('npm', ['pack', '--json', '--pack-destination', temp], repo);
  const jsonStart = packOutput.indexOf('\n[');
  const packed = JSON.parse(jsonStart < 0 ? packOutput : packOutput.slice(jsonStart + 1));
  const tarball = join(temp, packed[0].filename);
  writeFileSync(join(temp, 'package.json'), '{"private":true,"type":"module"}');
  const peerTarballs = ['react', 'react-dom', 'scheduler', 'fflate'].map((name) => {
    const result = JSON.parse(run('npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', temp], join(repo, 'node_modules', name)));
    return join(temp, result[0].filename);
  });
  run('npm', ['install', '--offline', '--ignore-scripts', '--omit=optional', '--no-audit', '--no-fund', tarball, ...peerTarballs], temp);
  const sample = join(temp, 'sample.a3m');
  writeFileSync(sample, '>first\nAAAAAA\n\0#3,3\t1,2\n>a\nACDEFG\n>b\nACggDEFG\n');
  const inspect = JSON.parse(run(process.execPath, [join(temp, 'node_modules/seqloom/bin/seqloom.mjs'), 'inspect', sample, '--format', 'a3m', '--block', '1', '--json'], temp));
  const inspectData = inspect.result ?? inspect;
  if (inspectData.rowCount !== 2 || inspectData.chainMetadataStatus !== 'valid') throw new Error(`Unexpected CLI result: ${JSON.stringify(inspect)}`);
  writeFileSync(join(temp, 'consumer.mjs'), `import {parseAlignment, columnStatistics} from 'seqloom';\nimport {readFileSync} from 'node:fs';\nconst m = parseAlignment(readFileSync(process.argv[2]), {format:'a3m', blockIndex:1, computeSha256:true});\nconsole.log(JSON.stringify({parsedSha256:m.source.parsedSha256,column:columnStatistics(m,3),residue:m.resolveColumnToResidue(1,3)}));\n`);
  const sdk = JSON.parse(run(process.execPath, [join(temp, 'consumer.mjs'), sample], temp));
  if (sdk.parsedSha256 !== inspectData.parsedSha256 || sdk.residue.value !== 5) throw new Error('SDK/CLI scientific identity or coordinates disagree');
  writeFileSync(join(temp, 'consumer.ts'), `import { ViewerController } from 'seqloom/headless';
import { mountColumnFilter } from 'seqloom/components';
import { mountAlignmentMatrix } from 'seqloom/matrix';
import { mountColumnRuler, mountTracks } from 'seqloom/workbench';
import { defaultLayout, readLayout } from 'seqloom/studio';
readLayout(defaultLayout());
const controller = new ViewerController();
mountColumnFilter(document.body, {controller}).dispose();
mountAlignmentMatrix(document.body, {controller}).dispose();
mountColumnRuler(document.body,{controller}).dispose();
mountTracks(document.body,{controller,trackIds:["logo"]}).dispose();
import { parseAlignment, type SourceMeta } from 'seqloom';\nconst m = parseAlignment('>a\\nAAAA', {format:'fasta'});\nconst s: SourceMeta = m.source; console.log(s.chainMetadataStatus);\n`);
  writeFileSync(join(temp, 'pi-science.ts'), readFileSync(join(repo, 'examples/pi-science.ts')));
  run(process.execPath, [join(repo, 'node_modules/typescript/bin/tsc'), '--noEmit', '--target', 'ES2022', '--module', 'NodeNext', '--moduleResolution', 'NodeNext', '--skipLibCheck', join(temp, 'consumer.ts'), join(temp, 'pi-science.ts')], temp);
  const workerPath = join(temp, 'node_modules/seqloom/dist/worker/entry.js');
  if (!existsSync(workerPath)) throw new Error('Installed package is missing the Worker entry');
  await esbuild.build({ entryPoints: [workerPath], bundle: true, platform: 'browser', format: 'esm', outfile: join(temp, 'worker.js') });
  writeFileSync(join(temp, 'react-entry.js'), `export { mountStudioTools } from 'seqloom/studio'; import React from 'react'; import {createRoot} from 'react-dom/client'; import {createSeqLoomReactComponent} from 'seqloom/react'; export const Component = createSeqLoomReactComponent(React); export {createRoot, React};`);
  await esbuild.build({ entryPoints: [join(temp, 'react-entry.js')], bundle: true, platform: 'browser', format: 'esm', outfile: join(temp, 'react-bundle.js') });
  const rpc = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'inspect_alignment', arguments: { path: sample, format: 'a3m', blockIndex: 1 } } },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'resolve_coordinate', arguments: { path: sample, format: 'a3m', blockIndex: 1, row: 'r1', column: 3 } } },
    { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'query_statistics', arguments: { path: sample, format: 'a3m', blockIndex: 1, columns: [3] } } },
  ];
  const mcp = spawn(process.execPath, [join(temp, 'node_modules/seqloom/bin/seqloom-mcp.mjs'), '--allow-read', temp, '--allow-write', temp], { cwd: temp, stdio: ['pipe', 'pipe', 'pipe'] });
  let stdout = '', stderr = '';
  mcp.stdout.on('data', (c) => { stdout += c; }); mcp.stderr.on('data', (c) => { stderr += c; });
  mcp.stdin.end(rpc.map((r) => JSON.stringify(r)).join('\n') + '\n');
  const exitCode = await new Promise((r, reject) => { mcp.once('error', reject); mcp.once('exit', r); });
  if (exitCode !== 0) throw new Error(`Installed MCP failed: ${stderr}`);
  const replies = stdout.trim().split('\n').map((line) => JSON.parse(line));
  const data = (id) => replies.find((reply) => reply.id === id)?.result?.structuredContent;
  if (data(2)?.parsedSha256 !== sdk.parsedSha256 || data(3)?.result?.value !== sdk.residue.value || JSON.stringify(data(4)?.columns?.[0]) !== JSON.stringify(sdk.column)) throw new Error('Installed MCP disagrees with SDK');
  const chromePath = process.env.CHROME_PATH ?? (existsSync('/usr/bin/google-chrome') ? '/usr/bin/google-chrome' : undefined);
  const browser = chromePath ? await checkInstalledBrowser(temp, chromePath) : 'not run: set CHROME_PATH to a Chromium binary';
  console.log(JSON.stringify({ tarball: packed[0].filename, cli: 'ok', nodeEsm: 'ok', declarations: 'ok', mcp: 'ok', reactBundle: 'ok', workerBundle: 'ok', browser, parsedSha256: sdk.parsedSha256 }, null, 2));
} finally {
  rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
