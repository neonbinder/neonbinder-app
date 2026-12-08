---
name: pasted-key-client-credentials-route
description: Pattern for a route that takes a user-pasted base64 client_id:client_secret key, proves it with one client_credentials call and stores it as the only long-lived secret
metadata:
  type: reference
---

Pattern from the MySlabs key routes (a marketplace with no refresh token, only client_credentials):

- The pasted key is validated by decode AND re-encode, then compared. Node's base64 decoder skips junk and ignores trailing bits, so a decode alone accepts garbage. Re-encode canonically (padded) and store/send that form. Refuse with one generic reason; never say which half was wrong, never echo.
- The credential key (Secret Manager id) must stay in `body.key`: the global rate limiter buckets on it. The pasted secret goes in a differently named field. A test on `credentialRateLimitKey` pins this.
- With no refresh token, the pasted key itself is the long-lived secret. Store it in the secret payload, put a NON-secret identity (sha256 of the client id) in `username`, so the generic metadata route reveals nothing. The Credentials read list is field-by-field: a new field must be added to the read narrowing too, or the next refresh (read, merge, write) erases it. A planted break on that line proves the test sees it.
- A fake-key session may present only the fake's public client pair. Otherwise a real seller's key pasted against a fake-wired deployment is posted to the fake service.
- Refresh with nothing usable stored maps to the same re-auth class as a refused key (closed error set), with a finer tag only in the log line. A Secret Manager read fault stays `internal`, never re-auth.
- Planted breaks for this kind of suite: drop the fake-pair check, flip `redirect: "error"`, drop the read narrowing, drop the post-token `credentialsExist`, and add a `console.log(body)` (the leak check must go red). A plant that logs only named props stays green by construction; that is not a hole.

Related: [[reference_credential_key_format_and_ratelimit]], [[reference_layered_guard_planted_break]].
