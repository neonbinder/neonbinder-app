---
name: patterns-native-client-agents
description: Auditing native desktop client (SwiftUI / WinUI 3) agent briefs and code; the traps that a web-only checklist misses
metadata:
  type: project
---

Checklist for native Mac/Windows client work (first seen auditing the agent definitions, NEO-882):

- **Test sign-in hop**: any testing sign-in or token injection (launch arg, env, URI) must compile only into Debug/test configurations; a release or store binary that honours it is a backdoor. UI tests that "launch the packaged app" push builders toward putting it in the shipping package.
- **Result artifacts publish secrets**: `.xcresult` records launchEnvironment/launchArguments, activity logs and AX hierarchy snapshots; UIA tree dumps hold plain-text field values (API keys typed into a TextBox). Same class as Playwright ARIA snapshots ([[patterns-playwright-report-exposure]]). Never upload whole bundles as public CI artifacts.
- **Scanner auth**: the CLI authenticates with an API key exchanged at `/machine/token` and joins by bearer code. A native client must use the signed-in user's Clerk session; copying the key-exchange or join path into the app is the trap.
- **Signing secrets**: Developer ID / notary / Store creds as repo secrets are readable by any same-repo branch workflow; require environment secrets on a protected environment with a main-only branch policy. PR builds unsigned.
- **Direct-download build**: "same code, config flag differs" lets a flag drop the sandbox or add hardened-runtime exceptions; require identical entitlements and hardened runtime on both.
- **Clerk native**: OAuth-app tokens do not carry the `convex` aud; the temptation is widening `convex/auth.config.ts` or an eBay return-origin allowlist (loopback/custom scheme). Both are server auth changes.
- **Transient secrets typed into the app** (marketplace password, EasyPost/MySlabs keys) are sent once, never persisted in Keychain/Credential Manager, never logged.
