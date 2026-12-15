---
name: heavy-subscribed-answer-becomes-an-on-demand-hook
description: Moving a heavy useQuery to useConvex().query inside a store hook — the hook takes its own triggers, so the host names when to re-read
metadata:
  type: reference
---

A store-extension hook that was a `useQuery` (heavy answer) becomes `useConvex().query` in an effect. The hook cannot know when to re-read, so its signature takes the triggers from the host: a key string for the set of things it answers for (changes -> re-read) and a counter the host bumps when a dialog opens (-> re-read). Keep the server query as it was; only the client stops subscribing. Return `undefined` while the key is empty.

Also: the shared Checkbox primitive is already a full-width label row; a phone-height row is `max-sm:[&>label]:min-h-11 max-sm:[&>label]:items-center` on its className (the wrapper div). A button primitive's `size="3"` is 40px, so phone 44px targets still need `max-sm:min-h-11`.
