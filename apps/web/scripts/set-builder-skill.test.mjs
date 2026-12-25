/**
 * NEO-972: the skill text the MCP serves is the skill in .claude/skills/. An edit
 * there that forgets `npm run skill:build` fails here.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import {
  SET_BUILDER_SKILL_FILES,
  SET_BUILDER_SKILL_FILE_NAMES,
} from "../convex/mcp/setBuilderSkill.generated";
import { STALE_MESSAGE, isCurrent, renderModule, skillFileNames } from "./set-builder-skill.mjs";

describe("the generated set-builder skill module", () => {
  test("matches the skill's files", () => {
    expect(STALE_MESSAGE).toContain("npm run skill:build");
    expect(isCurrent(), STALE_MESSAGE).toBe(true);
  });

  test("holds SKILL.md first, then every reference", () => {
    expect([...SET_BUILDER_SKILL_FILE_NAMES]).toEqual(skillFileNames());
    expect(SET_BUILDER_SKILL_FILE_NAMES[0]).toBe("SKILL.md");
    expect(SET_BUILDER_SKILL_FILE_NAMES.length).toBeGreaterThan(1);
  });

  test("every file SKILL.md links to inside the skill is served", () => {
    const linked = [...SET_BUILDER_SKILL_FILES["SKILL.md"].matchAll(/\]\(([^)#]+)/g)]
      .map((m) => m[1])
      .filter((target) => !target.startsWith("../") && !target.includes("://"));
    expect(linked.length).toBeGreaterThan(0);
    for (const target of linked) expect(SET_BUILDER_SKILL_FILE_NAMES).toContain(target);
  });

  test("a changed or added file changes the module; a file outside the served ones does not", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "skill-"));
    try {
      mkdirSync(path.join(dir, "references"));
      mkdirSync(path.join(dir, "agents"));
      writeFileSync(path.join(dir, "SKILL.md"), 'one "quoted" `tick` ${x}\n');
      writeFileSync(path.join(dir, "references/b.md"), "b\n");
      const first = renderModule(dir);
      writeFileSync(path.join(dir, "agents/openai.yaml"), "x: 1\n");
      expect(renderModule(dir)).toBe(first);
      writeFileSync(path.join(dir, "references/a.md"), "a\n");
      expect(skillFileNames(dir)).toEqual(["SKILL.md", "references/a.md", "references/b.md"]);
      const second = renderModule(dir);
      expect(second).not.toBe(first);
      writeFileSync(path.join(dir, "references/a.md"), "a!\n");
      expect(renderModule(dir)).not.toBe(second);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
