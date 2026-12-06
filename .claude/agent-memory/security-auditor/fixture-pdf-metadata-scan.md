---
name: fixture-pdf-metadata-scan
description: How to audit a committed fixture PDF for active content and author metadata when pdfinfo/exiftool/qpdf are absent on the laptop
metadata:
  type: reference
---

Committed checklist fixtures (`apps/web/playwright/fixtures/checklists/*.pdf`) are publisher
documents republished in a public repo. The laptop has no pdfinfo, exiftool or qpdf, and modern
PDFs keep `/Info` inside compressed object streams, so a plain `strings | grep` finds nothing.

**How to apply:** `git show <sha>:<path>` into the session scratchpad, then a `python3 -I` script
that zlib-decompresses every `stream ... endstream` body and searches raw + decompressed bytes for
`/JavaScript /JS /Launch /EmbeddedFile /OpenAction /AA /URI /SubmitForm /XFA /AcroForm` (active
content; pdfjs parses these in tests and in the operator's browser) and `/Author /Creator /Title`
(metadata). Publisher PDFs usually carry the publisher staff member's username in `/Author`; it is
the publisher's own public metadata, so it is a note (offer a metadata strip), not a blocker.
Precedent: publisher PDFs already sit beside the CSV fixtures, so committing one is house practice.

**A strip in a later commit does not remove the original.** If the fixture was first committed
with its metadata on the same branch, the earlier commit still carries the original blob. A
squash-merge keeps it off `main`, but every pushed commit stays readable through the PR's
`refs/pull/<n>/head` forever. Check `git log --all -- <path>`, and whether the branch was pushed
(`git ls-remote origin refs/heads/<branch>`). Unpushed: ask for history rewritten before the first
push (squash, or amend the adding commit) and verify with
`git rev-list --objects origin/main..HEAD | grep <old blob sha>` returning nothing. Also expect
XMP inside an uncompressed `<x:xmpmeta>` block (dc:creator, dc:title = source filename) as well as
`/Info`; the trailer `/ID` pair survives a strip and is an opaque hash, a note at most.

**Not every publisher PDF carries metadata.** Some arrive with `/Info` and XMP fields all empty
(only dates and a DocumentID uuid that mirrors the trailer `/ID`): clean, nothing to strip. Also
scan the corpus snapshot JSONs (`__corpus__/fixtures/*.leaf.json|.set.json`): walk every string
with `json.load` (ugrep's `.{0,40}` context regex blows its complexity limit on 3 MB files) and
list the distinct single-cell lines, where a "licensed to"/download watermark would surface.
Since NEO-734 the monorepo CLAUDE.md requires the real file behind any parser fix to be committed;
that rule needs a "publisher-published only, scanned first" qualifier, or a user's own file lands.
