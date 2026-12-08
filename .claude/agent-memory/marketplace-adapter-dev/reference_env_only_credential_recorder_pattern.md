---
name: reference-env-only-credential-recorder-pattern
description: How a real-marketplace capture recorder keeps credentials out of output and disk, and how to prove it in node --test with a stubbed fetch
metadata:
  type: reference
---

A recorder that takes a client id and secret from the environment (never a flag):

- Read after the confirmed `--yes` only; the dry run reports booleans ("set" or "NOT set") and builds no client. Delete both vars from the env object as they are read, keep the creds object by reference in the client, and blank its fields in `forget()` (called in `finally`).
- Errors name the variable, never the value; a validator test asserts `!err.message.includes(value)` for each malformed shape. A network-error stub whose message contains the secret proves the client wraps errors instead of passing `cause` text through.
- Pin one host in `send` (refuse any URL that does not start with the base, `redirect: "error"`), so a `../` path cannot leave it; test with a path that climbs out.
- Sanitise a response body (drop PII-named keys at every depth, bounded depth) BEFORE `shapeOf`; assert on the stored shape with a loose regex (`buyer|mail|address|phone|zip`) as well as on the planted values, because the keys leak even when values do not.
- A URL in a finding is cut to origin + path (signed query strings carry tokens).
- The test stub plants a real-looking sold page with PII and a signed URL query; every output (uploads, files, report lines, findings) is checked for credential, token, base64 pair, PII and signature.
- A 401/429 refusal means no write happened (clear `unknownCreate`); a timeout or 5xx after a create may have landed, so the failure names the undo command.
- Mutation check: strip the sanitiser line in `dist/` and confirm the tests go red, then rebuild.

See [[reference_pin_tests_need_a_bypass_plant]] for the same idea on source-scanning pins.
