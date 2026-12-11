import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { gzipSync } from 'node:zlib';
import { AlignmentModel, SeqLoomError, columnStatistics, parseAlignment, parseAlignmentStream } from '../src/index.ts';
import { DirectorySandbox, ReadOnlyModelCache, SeqLoomMcpServer } from '../src/mcp/index.ts';

const errCode = (code) => (err) => err?.code === code;

test('model snapshots and ownership transfer cannot corrupt scientific identity or coordinates', () => {
  const model = parseAlignment('>a\nACggDE\n>b\nAC--\n', { format: 'a3m' });
  const other = parseAlignment('>a\nACggDE\n>b\nAC--\n', { format: 'a3m' });
  const id = model.getRowSequenceIdentity(0);
  const before = model.resolveColumnToResidue(0, 3);
  const stats = columnStatistics(model, 3);
  const snapshot = model.insertionStore;
  snapshot.rowPtr.fill(0);
  snapshot.afterCol.fill(0);
  snapshot.strOffset.fill(0);
  snapshot.seqBytes.fill(0);
  structuredClone(snapshot, { transfer: [snapshot.seqBytes.buffer] });
  assert.equal(model.getRowSequence(0), 'ACggDE');
  assert.deepEqual(model.getRowSequenceIdentity(0), id);
  assert.deepEqual(model.resolveColumnToResidue(0, 3), before);
  assert.deepEqual(columnStatistics(model, 3), stats);
  const names = model.findRowsByName('a');
  names[0] = 9;
  assert.deepEqual(model.findRowsByName('a'), [0]);
  const moved = model.toTransferable();
  assert.throws(() => model.at(0, 1), errCode('INVALID_ARGUMENT'));
  assert.throws(() => model.getRowSequenceIdentity(0), errCode('INVALID_ARGUMENT'));
  assert.throws(() => model.toTransferable(), errCode('INVALID_ARGUMENT'));
  const restored = AlignmentModel.fromTransferable(moved.data);
  assert.equal(moved.data.slabs[0].byteLength, 0);
  assert.equal(restored.getRowSequence(0), 'ACggDE');
  assert.equal(other.getRowSequence(0), 'ACggDE');
  const stockholm = parseAlignment('# STOCKHOLM 1.0\na ACDE\n#=GC SS_cons HHH.\n//\n', { format: 'stockholm' });
  const embedded = stockholm.embeddedTracks[0];
  assert.throws(() => { embedded.data.spans[0].start = 99; }, TypeError);
  assert.equal(stockholm.embeddedTracks[0].data.spans[0].start, 1);
});

test('ColabFold chain headers distinguish absent, valid and invalid metadata', () => {
  const parse = (header) => parseAlignment(`${header}>a\nACDEFG\n`, { format: 'a3m' });
  assert.equal(parse('').source.chainMetadataStatus, 'absent');
  for (const header of ['#6\t2\n', '#3,3\t1,1\n']) {
    assert.equal(parse(header).source.chainMetadataStatus, 'valid');
  }
  for (const header of ['#3,3\t1\n', '#0,6\t1,1\n', '#3,4\t1,1\n', '#9007199254740992\t1\n', '#3,x\t1,1\n', '#6\t0\n']) {
    const model = parse(header);
    assert.equal(model.width, 6);
    assert.equal(model.source.chainMetadataStatus, 'invalid', header);
    assert.ok(model.diagnostics.some((d) => d.level === 'warning'), header);
  }
  assert.equal(parseAlignment('#3,x\t1,1\n>a\nACDEFG\n', { format: 'auto' }).source.chainMetadataStatus, 'invalid');
});

test('raw byte, long line, gzip expansion and stalled source cancellation are bounded', async () => {
  const base = mkdtempSync(join(tmpdir(), 'seqloom-limits-'));
  try {
    const file = join(base, 'big.fa');
    writeFileSync(file, '>a\nAAAAAA\n');
    const cache = new ReadOnlyModelCache({ maxRawBytes: 5 });
    await assert.rejects(() => cache.getOrLoad(file, { format: 'fasta' }), errCode('LIMIT_EXCEEDED'));
    const chunks = async function* () { yield new TextEncoder().encode('>a\nAAAA'); yield new TextEncoder().encode('AAAA'); };
    await assert.rejects(() => parseAlignmentStream(chunks(), { format: 'fasta', limits: { maxLineLength: 5 } }), errCode('LIMIT_EXCEEDED'));
    const gz = gzipSync(Buffer.from(`>a\n${'A'.repeat(2000)}\n`));
    await assert.rejects(() => parseAlignmentStream((async function* () { yield gz; })(), { format: 'fasta', limits: { maxBytes: 1000 } }), errCode('LIMIT_EXCEEDED'));
    const ctrl = new AbortController();
    const stalled = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('>a\n')); } });
    const parsing = parseAlignmentStream(stalled, { format: 'fasta', signal: ctrl.signal });
    setTimeout(() => ctrl.abort(), 10);
    await assert.rejects(() => Promise.race([parsing, new Promise((_, reject) => setTimeout(() => reject(new Error('cancellation timed out')), 2000))]), errCode('CANCELLED'));
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test('wide coordinate cache and long row descriptions respect memory budgets', async () => {
  const sequence = 'A'.repeat(100_000);
  const input = Array.from({ length: 14 }, (_, i) => `>r${i}\n${sequence}\n`).join('');
  const model = parseAlignment(input, { format: 'fasta' });
  for (let i = 0; i < model.rowCount; i++) assert.equal(model.columnToResidue(i, 100_000), 100_000);
  assert.ok(model.coordCacheBytes <= 8 * 1024 * 1024);
  assert.ok(model.coordCacheSize < model.rowCount, 'large row indexes should evict under the byte budget');
  assert.equal(model.columnToResidue(0, 100_000), 100_000);

  const base = mkdtempSync(join(tmpdir(), 'seqloom-metadata-budget-'));
  try {
    const file = join(base, 'long.fa');
    writeFileSync(file, `>row ${'x'.repeat(1024 * 1024)}\nAAAA\n`);
    const cache = new ReadOnlyModelCache({ maxBytes: 9 * 1024 * 1024 });
    await cache.getOrLoad(file, { format: 'fasta' });
    assert.equal(cache.size, 0, 'large descriptions must count against the cache budget');
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test('gzip expansion stops at the limit without an unbounded RSS spike', () => {
  const compressed = gzipSync(Buffer.from(`>row\n${'A'.repeat(16 * 1024 * 1024)}\n`));
  const script = `
    import { parseAlignmentStream } from './src/parsers/index.ts';
    const bytes = Buffer.from(process.env.SEQLOOM_TEST_GZIP, 'base64');
    const before = process.resourceUsage().maxRSS;
    let code;
    try { await parseAlignmentStream((async function* () { yield bytes; })(), {format:'fasta',limits:{maxBytes:1024*1024}}); }
    catch (error) { code = error.code; }
    console.log(JSON.stringify({code, peakIncreaseKiB: Math.max(0, process.resourceUsage().maxRSS-before)}));
  `;
  const child = spawnSync(process.execPath, ['--experimental-strip-types', '--input-type=module', '-e', script], {
    cwd: resolve(import.meta.dirname, '..'), encoding: 'utf8', env: { ...process.env, SEQLOOM_TEST_GZIP: compressed.toString('base64') }, timeout: 20_000,
  });
  assert.equal(child.status, 0, child.stderr);
  const result = JSON.parse(child.stdout);
  assert.equal(result.code, 'LIMIT_EXCEEDED');
  assert.ok(result.peakIncreaseKiB < 128 * 1024, `decompression peak grew by ${result.peakIncreaseKiB} KiB`);
});

test('cancelled file staging leaves no output or partial overwrite', async () => {
  const base = mkdtempSync(join(tmpdir(), 'seqloom-write-'));
  try {
    const sandbox = new DirectorySandbox({ allowRead: [base], allowWrite: [base] });
    const target = join(base, 'figure.svg');
    const ctrl = new AbortController();
    ctrl.abort();
    await assert.rejects(() => sandbox.safeWriteFile(target, 'test', false, ctrl.signal), errCode('CANCELLED'));
    assert.equal(existsSync(target), false);
    writeFileSync(target, 'original');
    const during = new AbortController();
    const write = sandbox.safeWriteFile(target, new Uint8Array(32 * 1024 * 1024), true, during.signal);
    setImmediate(() => during.abort());
    await assert.rejects(() => write, errCode('CANCELLED'));
    assert.equal(readFileSync(target, 'utf8'), 'original');
    assert.deepEqual(readdirSync(base), ['figure.svg']);
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test('real MCP stdio processes cancellation concurrently and remains usable', async () => {
  const base = mkdtempSync(join(tmpdir(), 'seqloom-cancel-'));
  const input = join(base, 'big.a3m');
  const output = join(base, 'out.svg');
  const small = join(base, 'small.fa');
  writeFileSync(input, `>a\n${'A'.repeat(8 * 1024 * 1024)}\n`);
  writeFileSync(small, '>a\nAAAA\n');
  const proc = spawn(process.execPath, ['--experimental-strip-types', resolve('bin/seqloom.mjs'), 'mcp', '--allow-read', base, '--allow-write', base], { stdio: ['pipe', 'pipe', 'pipe'] });
  const lines = createInterface({ input: proc.stdout });
  let stderr = '';
  proc.stderr.on('data', (chunk) => { stderr += chunk; });
  const received = [];
  lines.on('line', (line) => received.push(JSON.parse(line)));
  const send = (value) => proc.stdin.write(`${JSON.stringify(value)}\n`);
  const waitFor = async (predicate) => {
    const deadline = Date.now() + 10000;
    while (!predicate()) {
      if (Date.now() > deadline) throw new Error(`MCP response timeout: ${stderr}`);
      await new Promise((r) => setTimeout(r, 5));
    }
  };
  try {
    send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'export_figure', arguments: { path: input, format: 'a3m', outputPath: output } } });
    send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 1 } });
    send({ jsonrpc: '2.0', method: 'tools/list' });
    send({ jsonrpc: '2.0', id: 2, method: 'ping' });
    await waitFor(() => received.some((r) => r.id === 1) && received.some((r) => r.id === 2));
    const cancelled = received.find((r) => r.id === 1);
    assert.equal(cancelled.result.isError, true);
    assert.equal(JSON.parse(cancelled.result.content[0].text).error.code, 'CANCELLED');
    assert.deepEqual(received.find((r) => r.id === 2).result, {});
    send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'inspect_alignment', arguments: { path: small, format: 'fasta' } } });
    await waitFor(() => received.some((r) => r.id === 3));
    assert.equal(received.find((r) => r.id === 3).result.structuredContent.width, 4);
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(received.length, 3, 'notifications must not receive responses');
    assert.equal(existsSync(output), false);
  } finally {
    proc.stdin.end();
    await new Promise((done) => { if (proc.exitCode !== null) done(); else proc.once('exit', done); });
    lines.close();
    rmSync(base, { recursive: true, force: true });
  }
});


test('MCP bounds concurrent tools and the queue, rejects duplicate IDs, and cancels queued work', async () => {
  const base = mkdtempSync(join(tmpdir(), 'seqloom-queue-'));
  const server = new SeqLoomMcpServer({ sandbox: { allowRead: [base], allowWrite: [base] } });
  let active = 0, maxActive = 0, started = 0;
  const release = [];
  server.callTool = async (_name, _args, signal) => {
    active++; started++; maxActive = Math.max(maxActive, active);
    try {
      await new Promise((resolve, reject) => {
        release.push(resolve);
        signal.addEventListener('abort', () => reject(new SeqLoomError('CANCELLED', 'cancelled')), { once: true });
      });
      return { ok: true };
    } finally { active--; }
  };
  const request = (id) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'inspect_alignment', arguments: {} } });
  try {
    const jobs = Array.from({ length: 37 }, (_, i) => server.handleRequest(request(i + 1)));
    const duplicate = await server.handleRequest(request(1));
    assert.equal(duplicate.error.code, -32600);
    const duplicatePing = await server.handleRequest({ jsonrpc: '2.0', id: 1, method: 'ping' });
    assert.equal(duplicatePing.error.code, -32600);
    const invalidId = await server.handleRequest({ jsonrpc: '2.0', id: {}, method: 'ping' });
    assert.equal(invalidId.id, null);
    assert.equal(invalidId.error.code, -32600);
    const overflow = await jobs[36];
    assert.equal(JSON.parse(overflow.result.content[0].text).error.code, 'LIMIT_EXCEEDED');
    await server.handleRequest({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 5 } });
    const cancelled = await jobs[4];
    assert.equal(JSON.parse(cancelled.result.content[0].text).error.code, 'CANCELLED');
    assert.equal(started, 4);
    while (started < 35) {
      const pending = release.splice(0);
      pending.forEach((done) => done());
      await new Promise((resolve) => setImmediate(resolve));
    }
    release.splice(0).forEach((done) => done());
    await Promise.all(jobs);
    assert.equal(maxActive, 4);
  } finally { rmSync(base, { recursive: true, force: true }); }
});
