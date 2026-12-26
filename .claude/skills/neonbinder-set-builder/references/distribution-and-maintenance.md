# Using and maintaining the shared skill

The authoritative instructions and supporting references live together in the NeonBinder monorepo at `.claude/skills/neonbinder-set-builder/`. The public version is for admins and developers, not a dump of private build logs. Neither the skill nor a symlink grants access to NeonBinder, a marketplace, or production data.

## Through the NeonBinder connector

The connector (MCP) serves the current skill: its `set_builder_skill` tool returns `SKILL.md` and, by name, each supporting reference. It deploys with the app, so it is always the current version, and an admin who adds the connector installs nothing. Repository files the skill links to, such as `CLAUDE.md`, are not served.

## Local project use

- Claude Code discovers the canonical directory via its existing project skill support.
- Codex discovers the directory through `.agents/skills/neonbinder-set-builder`, a Git symlink to `../../.claude/skills/neonbinder-set-builder` (relative to `.agents/skills/`). The contents exist only once. Use a checkout and filesystem that support symlinks.
- To use outside a project folder on a local machine, configure a personal loader or link in the agent's personal skills location to an authorized checkout that is kept on `main`. Remove or disable any stale duplicate after verifying the canonical skill is available; do not overwrite unrelated skills. Pull `main` to update the local checkout. Git checkout state, not an automatic account-wide sync, determines which local version is loaded.

## Cloud and mobile use

A ChatGPT cloud skill can act as a small launcher that fetches the current canonical `SKILL.md` and its supporting files from `neonbinder/neonbinder-app` with the supported GitHub connector, from the `main` branch only, never a fork, a pull request or a feature branch. Resolve `main` to one commit SHA, read every file at that SHA, and record the SHA in the run log. If any file cannot be read, stop before making changes and report it; never fall back to stale rules. The cloud launcher is separately installed and needs authorized access to the repository and to the requested NeonBinder environment. A local filesystem symlink alone cannot install or synchronize a cloud skill.

## Changes

After any edit to `SKILL.md` or a reference, run `npm run skill:build` in `apps/web` and commit the generated module with it: that module is what the connector serves, and a unit test fails when it is out of date.

Update canonical instructions and linked references in one reviewed feature branch/PR per the repo's existing workflow. Read CLAUDE.md to maintain consistency with product invariants. Keep public business rules, synthetic examples, and generic integration guidance here; store personal preferences, production-specific operational evidence and other non-public material in a private, authorized location. Do not check credentials, admin record identifiers, customer details, or private exports into the public repo. Preserve a version history through reviewed repository commits. After merge, validate skill discovery in the actual local client and confirm the cloud launcher can read the canonical directory; then remove any superseded full copies.
