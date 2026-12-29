import assert from 'node:assert/strict';
import { createHash, webcrypto } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { test } from 'node:test';

const root = new URL('../', import.meta.url);
const html = await readFile(new URL('index.html', root), 'utf8');
const source = html.match(/<script>\s*([\s\S]*?)<\/script>/)[1];
const pattern = /const MANIFEST = (\[[\s\S]*?\]);/;
const manifest = JSON.parse(source.match(pattern)[1]);
const locals = manifest.filter(entry => entry.url.startsWith('receipts/') || entry.vendored_path);
const unavailable = manifest.filter(entry => entry.sha256 === null);
const missingPath = 'https://huggingface.co/datasets/SZLHOLDINGS/wave-logs/resolve/main/mesh/2026-12-09/ouroboros/lap151-r38-verdict/lap151_receipt.json';

function cardElement() {
  const status = { textContent: '', className: '' };
  const digest = { textContent: '' };
  return { status, digest, querySelector: selector => selector === '.v' ? status : digest };
}

async function render(entries, fetcher, crypto = webcrypto) {
  const cards = [];
  const summary = { textContent: '', innerHTML: '' };
  const calls = [];
  const timers = [];
  const document = {
    getElementById: id => id === 'list' ? { appendChild: el => cards.push(el) } : summary,
    createElement: cardElement
  };
  const context = {
    document, crypto, Uint8Array,
    AbortSignal: { timeout: duration => {
      timers.push(duration);
      const controller = new AbortController();
      const signal = controller.signal;
      Object.defineProperty(signal, 'duration', { value: duration });
      Object.defineProperty(signal, 'testAbort', { value: () => controller.abort() });
      return signal;
    } },
    fetch: async (path, options) => { calls.push(path); return fetcher(path, options); }
  };
  const rewritten = source.replace(pattern, () => 'const MANIFEST = ' + JSON.stringify(entries) + ';');
  await vm.runInNewContext(rewritten, context);
  return { cards, summary, calls, timers };
}

const CAP = 1024 * 1024;

function streamedResponse(chunks, { length = null, events = [], pendingCancel = false } = {}) {
  let index = 0;
  return {
    ok: true,
    headers: { get: key => key === 'content-length' ? length : null },
    body: { getReader: () => ({
      async read() {
        events.push('read');
        return index < chunks.length ? { done: false, value: chunks[index++] } : { done: true };
      },
      cancel() {
        events.push('cancel');
        return pendingCancel ? new Promise(() => {}) : Promise.resolve();
      },
      releaseLock() { events.push('release'); }
    }) },
    async arrayBuffer() {
      events.push('arrayBuffer');
      return Buffer.concat(chunks);
    }
  };
}

const response = bytes => streamedResponse([bytes]);
const entryFor = bytes => ({
  url: 'fixture/bounded-receipt',
  note: 'synthetic receipt',
  sha256: createHash('sha256').update(bytes).digest('hex')
});

test('every vendored receipt matches its immutable declared SHA-256', async () => {
  assert.equal(locals.length, 10);
  assert.equal(new Set(manifest.map(e => e.url)).size, manifest.length);
  assert.deepEqual(unavailable.map(e => e.url), [missingPath]);
  for (const e of manifest) {
    if (e.sha256 !== null) {
      assert.equal(e.sha256.length, 64);
      assert.match(e.sha256, /^[a-f0-9]{64}$/);
    }
  }
  for (const entry of locals) {
    const bytes = await readFile(fileURLToPath(new URL(entry.vendored_path ?? entry.url, root)));
    assert.equal(createHash('sha256').update(bytes).digest('hex'), entry.sha256, entry.url);
  }
});

test('valid vendored bytes PASS, unavailable remote entries UNKNOWN, missing pin skips fetch', async () => {
  const result = await render(manifest, async (path, options) => {
    assert.equal(options.cache, 'no-store');
    assert.equal(options.signal.duration, 10000);
    const copyPath = manifest.find(entry => entry.url === path)?.vendored_path ?? path;
    if (!copyPath.startsWith('receipts/')) return { ok: false, status: 401 };
    return response(await readFile(new URL(copyPath, root)));
  });
  assert.equal(result.cards.filter(el => el.status.textContent === 'PASS').length, 10);
  assert.equal(result.cards.filter(el => el.status.textContent === 'UNKNOWN').length, 6);
  assert.equal(result.cards.filter(el => el.status.textContent === 'FAIL').length, 0);
  assert.ok(!result.calls.includes(missingPath));
  assert.equal(result.calls.length, 15);
  assert.equal(result.timers.length, 15);
  const last = result.cards[manifest.findIndex(e => e.url === missingPath)];
  assert.match(last.digest.textContent, /missing or invalid SHA-256 pin/);
  assert.match(result.summary.textContent, /10 PASS · 0 FAIL · 6 UNKNOWN/);
});

test('wrong bytes with a valid expected digest are a visible FAIL', async () => {
  const entry = locals[0];
  const result = await render([entry], async () => response(new Uint8Array([1, 2, 3])));
  assert.equal(result.cards[0].status.textContent, 'FAIL');
  assert.match(result.cards[0].digest.textContent, /got [a-f0-9]{64}$/);
  assert.match(result.summary.textContent, /0 PASS · 1 FAIL · 0 UNKNOWN/);
  assert.match(result.summary.innerHTML, /MISMATCH PRESENT/);
});

test('malformed or unavailable expected hashes are UNKNOWN without a request', async () => {
  const entries = [null, undefined, '', 'a'.repeat(62), 'z'.repeat(64), 'a'.repeat(64) + '\n', false]
    .map((sha256, index) => ({ sha256, url: 'fixture/' + index, note: 'synthetic' }));
  const result = await render(entries, () => assert.fail('must not fetch invalid pin'));
  assert.equal(result.calls.length, 0);
  assert.equal(result.cards.length, entries.length);
  for (const card of result.cards) assert.equal(card.status.textContent, 'UNKNOWN');
});

test('aborted requests and unavailable WebCrypto never yield PASS', async () => {
  const entries = locals.slice(0, 2);
  const result = await render(entries, async path => {
    if (path === entries[0].url) throw new Error('deadline elapsed');
    return response(await readFile(new URL(path, root)));
  }, {});
  assert.equal(result.calls.length, entries.length);
  assert.equal(result.cards.filter(el => el.status.textContent === 'UNKNOWN').length, entries.length);
  assert.match(result.summary.textContent, /0 PASS · 0 FAIL · 2 UNKNOWN/);
});

test('exact-cap streamed bytes hash byte-for-byte without an arrayBuffer fallback', async () => {
  const bytes = Buffer.alloc(CAP, 0xa5);
  const events = [];
  const result = await render([entryFor(bytes)], async () =>
    streamedResponse([bytes.subarray(0, 29), bytes.subarray(29)], { events }));
  assert.equal(result.cards[0].status.textContent, 'PASS');
  assert.deepEqual(events, ['read', 'read', 'read', 'release']);
});

test('native Response and ReadableStream retain exact bytes, including zero and high bytes', async () => {
  const bytes = new Uint8Array([0x00, 0xff, 0x80, 0x01]);
  const result = await render([entryFor(bytes)], async () => new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(bytes.subarray(0, 1));
      controller.enqueue(bytes.subarray(1));
      controller.close();
    }
  })));
  assert.equal(result.cards[0].status.textContent, 'PASS');
});

test('actual streamed bytes enforce the cap even if Content-Length is absent or understated', async () => {
  const first = Buffer.alloc(CAP, 0xa5);
  const last = Buffer.from([0x29]);
  const entry = entryFor(Buffer.concat([first, last]));
  for (const length of [null, '7']) {
    const events = [];
    const result = await render([entry], async () => streamedResponse([first, last], { length, events }));
    assert.equal(result.cards[0].status.textContent, 'UNKNOWN');
    assert.match(result.cards[0].digest.textContent, /exceeds 1 MiB/);
    assert.deepEqual(events, ['read', 'read', 'cancel', 'release']);
    assert.match(result.summary.textContent, /0 PASS · 0 FAIL · 1 UNKNOWN/);
  }
});

test('oversized and invalid declared lengths stop before reading even matching bytes', async () => {
  const bytes = Buffer.from([8, 9, 0]);
  for (const length of [String(CAP + 1), '3, 3', '-3', '1e1', '9007199254740992']) {
    const events = [];
    const result = await render([entryFor(bytes)], async () =>
      streamedResponse([bytes], { length, events }));
    assert.equal(result.cards[0].status.textContent, 'UNKNOWN');
    assert.deepEqual(events, ['cancel', 'release']);
  }
});

test('missing streaming reader is UNKNOWN rather than unbounded fallback', async () => {
  const bytes = Buffer.from([1, 9, 2]);
  let arrayBufferCalled = false;
  const result = await render([entryFor(bytes)], async () => ({
    ok: true, body: null,
    async arrayBuffer() { arrayBufferCalled = true; return bytes; }
  }));
  assert.equal(result.cards[0].status.textContent, 'UNKNOWN');
  assert.equal(arrayBufferCalled, false);
  assert.match(result.cards[0].digest.textContent, /streaming receipt read unavailable/);
});

test('oversize cleanup does not wait for a pending cancellation', { timeout: 1000 }, async () => {
  const bytes = Buffer.alloc(CAP + 1);
  const events = [];
  const result = await render([entryFor(bytes)], async () =>
    streamedResponse([bytes], { events, pendingCancel: true }));
  assert.equal(result.cards[0].status.textContent, 'UNKNOWN');
  assert.deepEqual(events, ['read', 'cancel', 'release']);
});

test('request abort settles a stuck read and does not wait for its cancellation', { timeout: 1000 }, async () => {
  const bytes = Buffer.from([0xff]);
  const events = [];
  const result = await render([entryFor(bytes)], async (_, { signal }) => ({
    ok: true,
    headers: { get: () => null },
    body: { getReader: () => ({
      read() {
        events.push('read');
        setImmediate(() => signal.testAbort());
        return new Promise(() => {});
      },
      cancel() { events.push('cancel'); return new Promise(() => {}); },
      releaseLock() { events.push('release'); }
    }) },
    async arrayBuffer() { events.push('arrayBuffer'); return bytes; }
  }));
  assert.equal(result.cards[0].status.textContent, 'UNKNOWN');
  assert.match(result.cards[0].digest.textContent, /deadline elapsed/);
  assert.deepEqual(events, ['read', 'cancel', 'release']);
});

test('invalid chunks and stream read errors are UNKNOWN and release the reader', async () => {
  const entry = entryFor(Buffer.from([4]));
  for (const read of [
    async () => ({ done: false, value: 'not bytes' }),
    async () => { throw new Error('read failed'); }
  ]) {
    const events = [];
    const result = await render([entry], async () => ({
      ok: true,
      headers: { get: () => null },
      body: { getReader: () => ({
        read,
        cancel() { events.push('cancel'); return Promise.reject(new Error('cancel failed')); },
        releaseLock() { events.push('release'); }
      }) }
    }));
    assert.equal(result.cards[0].status.textContent, 'UNKNOWN');
    assert.deepEqual(events, ['cancel', 'release']);
  }
});

test('empty non-final chunks fail closed rather than repeatedly polling the stream', async () => {
  const events = [];
  const bytes = Buffer.alloc(0);
  let digestCalls = 0;
  const result = await render([entryFor(bytes)], async () =>
    streamedResponse([bytes], { events }), {
    subtle: { async digest() { digestCalls++; throw new Error('must not hash incomplete stream'); } }
  });
  assert.equal(result.cards[0].status.textContent, 'UNKNOWN');
  assert.match(result.cards[0].digest.textContent, /invalid receipt stream chunk/);
  assert.deepEqual(events, ['read', 'cancel', 'release']);
  assert.equal(digestCalls, 0);
});

test('failure acquiring a streaming reader cancels the body without a digest', async () => {
  const bytes = Buffer.from([7]);
  const events = [];
  let digestCalls = 0;
  const result = await render([entryFor(bytes)], async () => ({
    ok: true,
    headers: { get: () => null },
    body: {
      getReader() { events.push('getReader'); throw new TypeError('body locked'); },
      cancel() { events.push('cancel'); return Promise.reject(new Error('already locked')); }
    }
  }), {
    subtle: { async digest() { digestCalls++; throw new Error('must not hash unread stream'); } }
  });
  assert.equal(result.cards[0].status.textContent, 'UNKNOWN');
  assert.match(result.cards[0].digest.textContent, /body locked/);
  assert.deepEqual(events, ['getReader', 'cancel']);
  assert.equal(digestCalls, 0);
});

test('non-OK responses cancel their unneeded body and verification continues', { timeout: 1000 }, async () => {
  const bytes = Buffer.from([7, 8]);
  const entry = entryFor(bytes);
  const entries = [entry, { ...entry, url: 'fixture/next-receipt' }];
  const events = [];
  const result = await render(entries, async path => path === entry.url ? ({
    ok: false, status: 503,
    body: {
      getReader() { events.push('getReader'); throw new Error('must not read'); },
      cancel() { events.push('cancel'); return new Promise(() => {}); }
    },
    arrayBuffer() { events.push('arrayBuffer'); throw new Error('must not read'); }
  }) : response(bytes));
  assert.deepEqual(events, ['cancel']);
  assert.equal(result.cards[0].status.textContent, 'UNKNOWN');
  assert.equal(result.cards[1].status.textContent, 'PASS');
  assert.match(result.summary.textContent, /1 PASS · 0 FAIL · 1 UNKNOWN/);
});

test('public Space references use immutable historical revisions', () => {
  const references = manifest.filter(e => e.url.startsWith('https://huggingface.co/spaces/'));
  assert.equal(references.length, 5);
  for (const entry of references) {
    const url = new URL(entry.url);
    assert.match(url.pathname, /^\/spaces\/SZLHOLDINGS\/[^/]+\/resolve\/[a-f0-9]{40}\/(README\.md|index\.html|receipts\/lap150\/lap150_lph_index\.html)$/);
    assert.match(entry.note, /historical snapshot/);
  }
});

test('vendored HTML receipts fetch raw immutable bytes instead of the static HTML renderer', () => {
  const htmlCopies = locals.filter(entry => (entry.vendored_path ?? entry.url).endsWith('.html'));
  assert.equal(htmlCopies.length, 1);
  for (const entry of htmlCopies) {
    assert.match(entry.url, /^https:\/\/huggingface\.co\/spaces\/SZLHOLDINGS\/trace-receipts\/resolve\/[a-f0-9]{40}\/receipts\//);
    assert.match(entry.vendored_path, /^receipts\//);
  }
});

test('64-character digests can wrap inside a card on narrow screens', () => {
  const rule = html.match(/^\s*\.digest\s*\{([^}]*)\}/m);
  assert.ok(rule, 'missing .digest rule');
  // "anywhere" (unlike "break-word") also lowers the flex item's min-content width.
  assert.match(rule[1], /(?:^|;)\s*overflow-wrap:\s*anywhere\s*(?:;|$)/);
});

test('the verification summary is a status live region present before the script runs', () => {
  const summary = html.slice(0, html.indexOf('<script>')).match(/<div\b[^>]*\bid="summary"[^>]*>([^<]*)<\/div>/);
  assert.ok(summary, 'missing static summary element');
  assert.match(summary[0], /\srole="status"/);
  assert.equal(summary[1], 'verifying …');
});
