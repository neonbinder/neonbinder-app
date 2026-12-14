---
name: patterns-anonymous-build-trigger-and-public-twins
description: Anonymous public mutation that starts a scheduled build chain (NEO-815 startBoxSort) and public "twin" readers sharing an owner reader; what to check and what held
metadata:
  type: project
---

Seen on NEO-815 (big boxes). Two reusable shapes:

**1. An anonymous mutation that starts background work.** Held when all of:
- the same not-found gate as the public reads (`publicContainer`: profile,
  slug, kind, `visibility === "public"`), returning null for every reason;
- it writes nothing the visitor chooses (args are only the path);
- idempotent by stored state: built = no-op, a live build (last step under a
  stuck window) = no-op, a restart mints a new token so the old chain stands
  down at its next step. Amplification is then ~1 inline step + 1 scheduled
  step per call, not a whole chain;
- concurrent calls serialise on OCC because both read and patch the container.
Check: the stuck window can't be forced by the caller; drift-clear is owner-
write-driven only; a pin that a visitor call during a LIVE build leaves the
token unchanged. `publicCollection.ts` source pin was relaxed from "no
mutation" to "exactly these mutations" (regex over `export const X = mutation({`);
keep it an exact list.

**2. Public twins of an owner reader.** The shared reader takes an already
access-checked container row and builds rows field by field. Check each twin's
extra args: a catalog-id arg not bound to the container (labels by variant id)
is a catalog oracle for anonymous callers, acceptable only while the answer is
a subset of what public card payloads already carry. Check hand-rolled JSON
cursors in public answers: positions derived from the OWNER's rows (a private
line's `_creationTime`) reach visitors in plain text, against the "never a
timestamp" allowlist convention; catalog positions are fine.

Related: [[public-function-auth-registry]], [[patterns-public-surface-prs-skip-the-guards-file-pins]].

**Delta (fix round): "sealing" a cursor field.** The fix encrypted the time
with AES-CBC, a fixed zero IV and a key = SHA-256 of the box id. What to check
on any such scheme:
- A key derived from a document id is obscurity, not a secret. Ask where that id
  travels (the owner's client, logs, a shared URL). Once it is known, the
  visitor can decrypt the cursor, and can also forge any time, which turns the
  page reader into a binary-search oracle for each hidden timestamp.
- CBC without a MAC: the scheme held only because every failure (bad padding,
  a garbled first block giving NaN) collapses to "start over". Confirm that
  collapse before calling it safe.
- A fixed IV is deterministic, so equal first blocks leak a shared 16-char
  prefix of the plaintext.
- Node/edge-runtime vitest uses Node's WebCrypto. A green test does not prove
  the Convex isolate supports that algorithm. The repo had used subtle
  digest/HMAC only.
- The simpler fix: carry a reference to a row the visitor already sees, and
  re-check on the server that it belongs to this box (owner, home, slot,
  private), then use its time on the server. An offset cursor is O(n) per page.
