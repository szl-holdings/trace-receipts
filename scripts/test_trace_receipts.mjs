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
const locals = manifest.filter(entry => entry.url.startsWith('receipts/'));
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
    AbortSignal: { timeout: duration => { timers.push(duration); return { duration }; } },
    fetch: async (path, options) => { calls.push(path); return fetcher(path, options); }
  };
  const rewritten = source.replace(pattern, () => 'const MANIFEST = ' + JSON.stringify(entries) + ';');
  await vm.runInNewContext(rewritten, context);
  return { cards, summary, calls, timers };
}

const response = bytes => ({ ok: true, arrayBuffer: async () => bytes });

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
    const bytes = await readFile(fileURLToPath(new URL(entry.url, root)));
    assert.equal(createHash('sha256').update(bytes).digest('hex'), entry.sha256, entry.url);
  }
});

test('valid vendored bytes PASS, unavailable remote entries UNKNOWN, missing pin skips fetch', async () => {
  const result = await render(manifest, async (path, options) => {
    assert.equal(options.cache, 'no-store');
    assert.equal(options.signal.duration, 10000);
    if (!path.startsWith('receipts/')) return { ok: false, status: 401 };
    return response(await readFile(new URL(path, root)));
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
