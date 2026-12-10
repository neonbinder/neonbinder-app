---
name: removed-arg-and-echoing-validators
description: Confirming a removed public arg breaks no caller when callers spread an untyped patch; bound checks must precede validators that echo the value
metadata:
  type: project
---

Two checks that came out of NEO-773's feature-value bound (2026-12-09).

**Removing a public mutation arg: typecheck is not proof.** A drawer that
autosaves per field may route every write through one helper typed
`(patch: Record<string, unknown>) => updateX({ id, ...patch })`. A caller
still sending the removed key compiles fine and fails only at runtime (strict
args validator). Enumerate the helper's call sites and the literal keys each
passes; also grep playwright, scripts and demo `answerMutation` stubs.

**Bound before validate.** Helpers like `validateFeatureValue` throw
`Invalid <key> value: ${value}`, so a length/line-break refusal placed after
them lets an oversized value reach logs/errors. The refusal must run first,
on the raw value; a pin test sends an invalid oversized value and asserts the
message and `data` lack it.

**Door enumeration for a free-text map field:** list (a) public args whose
validator carries the map or a key/value pair, (b) literal-union doors,
(c) server copy-down writers (inheritance, resolution, backfills) that copy
stored values, so their bound is the setter's bound. Only (a) needs the gate.

**How to apply:** any delta that bounds a stored free-text value or removes
a public arg. Related: [[patterns_public_function_auth_registry]].
