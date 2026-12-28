---
title: Trace Receipts
emoji: 🔍
colorFrom: blue
colorTo: green
sdk: static
pinned: false
license: apache-2.0
short_description: Estate receipt trust plane, verify live in browser
---

# Trace Receipts v0.1 (SZL receipt trust plane)

Kimi LAP150 verdict: "Ship the receipt trust plane... make the heatmap a verifier rather than a badge renderer."
This Space is that plane, client-only and fail-closed:

- LIVE VERIFY: every artifact with a valid expected digest is fetched live in your browser and its sha256 is recomputed
  via WebCrypto. PASS means byte-exact match against the pinned digest. FAIL means mismatch (shown, not hidden).
  UNKNOWN means an invalid or missing pin, a failed fetch, an oversized receipt, or verification unavailable.
  Each browser fetch uses a ten-second deadline and reads at most 1 MiB of actual receipt bytes for hashing.
  A declared Content-Length can reject oversized or invalid headers early, but actual streamed bytes always
  determine the cap independently. A response without a streaming reader, an over-limit body, or a read
  exceeding the deadline stays UNKNOWN, never PASS. An unfinished read is canceled on a best-effort basis;
  no partial digest is used. All ten currently vendored receipts fit within this per-receipt limit.
- RECEIPT COPIES: /receipts/ holds public, secret-scanned copies of the LAP149 Fahlgren study pack and the
  LAP150 frontier-push pack (10 files). Digests are pinned from publish-time readbacks of the wave-logs
  corpus at commits ff8eaa0c (lap149) and 6e3db368 (lap150).
- HISTORICAL PUBLIC REFERENCES: the four public Space artifacts use full immutable commit revisions whose bytes match the original declared digests. They verify historical snapshots, not the current applications. No expected digest was changed to obtain a pass.
- RAW HTML TRANSPORT: the vendored HTML receipt is fetched from an immutable raw repository URL. The static application host injects an HTML wrapper into served HTML files, which changes their bytes. The local copy and expected digest are unchanged; the browser verifies the raw copy instead. This does not execute the HTML receipt.
- PRIVATE CORPUS DISCLOSED: the wave-logs dataset itself is private; entries with valid pins attempt a live
  fetch and show UNKNOWN when inaccessible. The LAP151 r38-verdict receipt had a 62-character digest in the original manifest. Its expected SHA-256 is unavailable pending confirmation from an immutable publisher record, and its row stays UNKNOWN without fetching. No digest is ever displayed as verified without a live byte match.
- ZERO FABRICATION: the historical declared digests for other entries are unchanged. The ten vendored receipt copies can be checked against their original pins independently. An incomplete pin cannot establish integrity and is never repaired by guessing.

Provenance: SZLHOLDINGS/wave-logs mesh/2026-12-09/ouroboros/lap151-trustplane/ receipt pack.

---
Governance: SZLHOLDINGS estate asset, provenance-governed (measured truth doctrine).

## Scope and data boundary

Trace Receipts is a client-only receipt verification plane. It fetches pinned artifacts live in the browser and recomputes their sha256 digests with WebCrypto. /receipts/ holds public, secret-scanned copies of the LAP149 Fahlgren study pack and LAP150 frontier-push pack (10 files). The wave-logs dataset itself is private. Whether the repository is non-clinical or excludes PHI or patient data is UNKNOWN.

## What this is NOT

- It does not issue PASS without a live fetch and a byte-exact sha256 match against the pinned digest.
- It does not treat invalid or missing pins or failed fetches as passes; they render UNKNOWN. A mismatch with a valid pin renders FAIL.
- It does not hide digest mismatches; they render FAIL.
- It does not display a digest as verified without a live byte match.
- It does not make the private wave-logs dataset public.

## Verify locally

Run `node --test scripts/test_trace_receipts.mjs` with Node 24. The tests use the vendored public receipts, WebCrypto, and mocked network responses. They do not read the private dataset. A passing offline check does not establish the state of a deployed Space or an inaccessible corpus.
