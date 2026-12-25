/**
 * NEO-972: the skill text the MCP serves is the skill in .claude/skills/. An edit
 * there that forgets `npm run skill:build` fails here.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import {
  SET_BUILDER_SKILL_FILES,
  SET_BUILDER_SKILL_FILE_NAMES,
} from "../convex/mcp/setBuilderSkill.generated";
import { stripInvisible } from "../convex/lib/stripInvisible";
import { SKILL_DIR, STALE_MESSAGE, isCurrent, renderModule, skillFileNames } from "./set-builder-skill.mjs";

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

  test.each([...SET_BUILDER_SKILL_FILE_NAMES])("%s is served byte for byte", (name) => {
    const source = readFileSync(path.join(SKILL_DIR, name));
    expect(SET_BUILDER_SKILL_FILES[name]).toBe(source.toString("utf8"));
    expect(Buffer.from(SET_BUILDER_SKILL_FILES[name], "utf8").equals(source)).toBe(true);
  });

  test.each([...SET_BUILDER_SKILL_FILE_NAMES])("%s hides no invisible characters", (name) => {
    const hiding = SET_BUILDER_SKILL_FILES[name]
      .split("\n")
      .flatMap((line, i) => (stripInvisible(line) === line ? [] : [`line ${i + 1}: ${JSON.stringify(line)}`]));
    expect(hiding).toEqual([]);
  });

  test("every file SKILL.md links to inside the skill is served", () => {
    const linked = [...SET_BUILDER_SKILL_FILES["SKILL.md"].matchAll(/\]\(([^)#]+)/g)]
      .map((m) => m[1])
      .filter((target) => !target.startsWith("../") && !target.includes("://"));
    expect(linked.length).toBeGreaterThan(0);
    for (const target of linked) expect(SET_BUILDER_SKILL_FILE_NAMES).toContain(target);
  });

  test.each(["SKILL.md", "references/a.md"])("refuses %s when it is a symlink", (name) => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "skill-"));
    try {
      mkdirSync(path.join(dir, "references"));
      for (const file of ["SKILL.md", "references/a.md"]) writeFileSync(path.join(dir, file), "text\n");
      expect(() => renderModule(dir)).not.toThrow();
      writeFileSync(path.join(dir, "outside.txt"), "not for serving\n");
      rmSync(path.join(dir, name));
      symlinkSync(path.join(dir, "outside.txt"), path.join(dir, name));
      expect(() => renderModule(dir)).toThrow(`${name} is not a regular file`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("refuses a references directory that is a symlink", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "skill-"));
    try {
      writeFileSync(path.join(dir, "SKILL.md"), "text\n");
      mkdirSync(path.join(dir, "outside"));
      writeFileSync(path.join(dir, "outside/a.md"), "not for serving\n");
      symlinkSync(path.join(dir, "outside"), path.join(dir, "references"));
      expect(() => renderModule(dir)).toThrow("references is not a regular directory");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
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
