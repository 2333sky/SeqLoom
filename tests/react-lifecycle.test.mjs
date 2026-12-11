import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { createSeqLoomReactComponent } from '../src/react/index.ts';

const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'https://example.test/' });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.HTMLElement = dom.window.HTMLElement;
globalThis.HTMLCanvasElement = dom.window.HTMLCanvasElement;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.requestAnimationFrame = () => 1;
globalThis.cancelAnimationFrame = () => {};
const context = new Proxy({}, { get: (_target, key) => key === 'measureText' ? () => ({ width: 10 }) : () => {} });
dom.window.HTMLCanvasElement.prototype.getContext = () => context;

const Component = createSeqLoomReactComponent(React);
const makeTrack = (id) => ({ schemaVersion: 1, id, label: id, binding: { coordinate: 'match' }, provenance: { source: 'test' }, data: { kind: 'marker', items: [{ position: 1 }] } });
const slowInput = () => {
  let controller;
  const stream = new ReadableStream({ start(c) { controller = c; } });
  return { stream, complete(text) { controller.enqueue(new TextEncoder().encode(text)); controller.close(); } };
};
const flush = async (condition) => {
  for (let i = 0; i < 200 && !condition(); i++) await act(() => new Promise((r) => setTimeout(r, 2)));
  assert.ok(condition(), 'asynchronous viewer condition timed out');
};

test('React lifecycle synchronizes latest tracks and rejects stale model-local tracks', async () => {
  const root = createRoot(document.getElementById('root'));
  let viewer;
  const events = [];
  const first = makeTrack('first');
  const sharedTracks = [first];
  const props = { worker: 'none', format: 'fasta', tracks: sharedTracks, onReady: (v) => { viewer = v; }, onEvent: (ev) => events.push(ev) };
  try {
    await act(async () => root.render(React.createElement(Component, { ...props, source: '>a\nAAAA\n' })));
    await flush(() => viewer?.controller.model?.rows[0].name === 'a');
    assert.equal(events.filter((e) => e.type === 'model.loading').length, 1);
    assert.deepEqual(viewer.controller.externalTracks.map((t) => t.id), ['first']);

    const slow = slowInput();
    await act(async () => root.render(React.createElement(Component, { ...props, source: slow.stream })));
    await act(async () => slow.complete('>b\nCCCC\n'));
    await flush(() => viewer.controller.model?.rows[0].name === 'b');
    assert.deepEqual(viewer.controller.externalTracks, []);
    assert.ok(events.some((e) => e.type === 'error' && e.code === 'IDENTITY_MISMATCH'));

    const next = slowInput();
    const stale = makeTrack('stale');
    const fresh = makeTrack('fresh');
    await act(async () => root.render(React.createElement(Component, { ...props, source: next.stream, tracks: [stale] })));
    await act(async () => root.render(React.createElement(Component, { ...props, source: next.stream, tracks: [fresh] })));
    await act(async () => next.complete('>c\nDDDD\n'));
    await flush(() => viewer.controller.model?.rows[0].name === 'c');
    assert.deepEqual(viewer.controller.externalTracks.map((t) => t.id), ['fresh']);

    const pendingTrack = makeTrack('pending');
    const pendingOld = slowInput();
    const pendingNew = slowInput();
    await act(async () => root.render(React.createElement(Component, { ...props, source: pendingOld.stream, tracks: [pendingTrack] })));
    await act(async () => root.render(React.createElement(Component, { ...props, source: pendingNew.stream, tracks: [pendingTrack] })));
    await act(async () => pendingNew.complete('>d\nEEEE\n'));
    await flush(() => viewer.controller.model?.rows[0].name === 'd');
    assert.deepEqual(viewer.controller.externalTracks, []);

    const cancelled = slowInput();
    await act(async () => root.render(React.createElement(Component, { ...props, source: cancelled.stream })));
    await act(async () => root.render(React.createElement(Component, { ...props, source: undefined })));
    await flush(() => !viewer.controller.isLoading);
    assert.equal(viewer.controller.model.rows[0].name, 'd');

    await act(async () => root.render(React.createElement(Component, { ...props, source: '>bad\n123\n' })));
    await flush(() => events.some((e) => e.type === 'error' && e.code === 'PARSE_ERROR'));
  } finally {
    await act(async () => root.unmount());
    assert.equal(viewer.controller.isDisposed, true);
  }
});

test('React StrictMode creates one load per mounted viewer and disposes every instance', async () => {
  const root = createRoot(document.getElementById('root'));
  const viewers = [];
  const ready = [];
  try {
    await act(async () => root.render(React.createElement(React.StrictMode, null,
      React.createElement(Component, { worker: 'none', format: 'fasta', source: '>a\nAAAA\n', onReady: (v) => viewers.push(v), onEvent: (event) => { if (event.type === 'model.ready') ready.push(event); } }))));
    await flush(() => viewers.at(-1)?.controller.model !== null);
    assert.equal(viewers.length, 2);
    assert.equal(viewers[0].controller.isDisposed, true);
    assert.equal(viewers[1].controller.generation, 1);
    assert.equal(ready.length, 1);
  } finally {
    await act(async () => root.unmount());
    assert.ok(viewers.every((v) => v.controller.isDisposed));
  }
});
