/**
 * Application-local Agent Skills: checked once at startup, then handed to
 * Claude Code as a local plugin.
 *
 * Claude Code discovers skills itself, lists their names and descriptions to
 * the model, and loads a skill's instructions into the conversation when the
 * model calls its Skill tool. Without setting sources it reads no skills
 * directory of its own, so this module checks skills/ as Python's loader does
 * and writes the checked skills into a small plugin under data/: a name, a
 * description and the instructions per skill, nothing else. Reference files
 * stay in this process and are read through read_skill_file (tools/skills.ts).
 */

import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import type { SdkPluginConfig } from "@anthropic-ai/claude-agent-sdk";
import { parse, stringify } from "yaml";

/** Agent Skills naming: lowercase letters/digits separated by single hyphens. */
const NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX_NAME_LENGTH = 64;
const MAX_DESCRIPTION_LENGTH = 1024;
/** Skills enter the model context; keep each file small and bounded. */
const MAX_FILE_BYTES = 32_000;
const SKILL_FILE = "SKILL.md";
/**
 * Only read-only text references are loaded. Scripts and assets are never
 * loaded or executed by this application.
 */
const RESOURCE_DIR = "references";
const RESOURCE_SUFFIXES = new Set([".md", ".txt"]);

/** The plugin's name: Claude Code lists each skill as todo:<name>. */
const PLUGIN_NAME = "todo";
/** Claude Code's built-in tool that loads a skill's instructions. */
export const SKILL_TOOL_NAME = "Skill";

/** A malformed skill stops startup instead of being silently skipped. */
export class SkillLoadError extends Error {
  override name = "SkillLoadError";
}

/** One skill: catalog metadata, full instructions and reference texts. */
export interface Skill {
  readonly name: string;
  readonly description: string;
  readonly instructions: string;
  /** Keys are POSIX paths relative to the skill directory. */
  readonly resources: ReadonlyMap<string, string>;
}

/** Skills by name; an empty map when the directory is missing. */
export type Skills = ReadonlyMap<string, Skill>;

/** Return skills by name; a missing directory means no skills. */
export function loadSkills(directory: string): Skills {
  const skills = new Map<string, Skill>();
  if (!existsSync(directory) || !statSync(directory).isDirectory()) {
    return skills;
  }
  for (const entry of readdirSync(directory, { withFileTypes: true }).sort(byName)) {
    if (entry.isDirectory() && !entry.name.startsWith(".") && !entry.name.startsWith("_")) {
      const skill = loadSkillDir(path.join(directory, entry.name));
      skills.set(skill.name, skill);
    }
  }
  return skills;
}

function byName(a: { name: string }, b: { name: string }): number {
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
}

/** Parse one directory; names must match their directory, so none collide. */
function loadSkillDir(skillDir: string): Skill {
  const root = realpathSync(skillDir);
  const skillFile = path.join(skillDir, SKILL_FILE);
  if (!existsSync(skillFile) || !statSync(skillFile).isFile()) {
    throw new SkillLoadError(`${skillDir} has no ${SKILL_FILE}.`);
  }
  const { name, description, instructions } = parseSkillFile(
    readText(skillFile, root),
    path.basename(skillDir),
    skillFile,
  );
  const resources = new Map<string, string>();
  for (const relative of resourceFiles(skillDir)) {
    resources.set(relative, readText(path.join(skillDir, relative), root));
  }
  return { name, description, instructions, resources };
}

/** Text files under references/, sorted, skipping hidden names at any depth. */
function resourceFiles(skillDir: string): string[] {
  const resourceRoot = path.join(skillDir, RESOURCE_DIR);
  if (!existsSync(resourceRoot) || !statSync(resourceRoot).isDirectory()) {
    return [];
  }
  return readdirSync(resourceRoot, { recursive: true, encoding: "utf8" })
    .map((item) => path.join(RESOURCE_DIR, item).split(path.sep).join("/"))
    .filter(
      (relative) =>
        statSync(path.join(skillDir, relative)).isFile() &&
        RESOURCE_SUFFIXES.has(path.extname(relative)) &&
        !relative.split("/").some((part) => part.startsWith(".")),
    )
    .sort();
}

/** Split YAML frontmatter from Markdown instructions and validate both. */
export function parseSkillFile(
  text: string,
  directoryName: string,
  source: string,
): { name: string; description: string; instructions: string } {
  const lines = text.replace(/^\uFEFF/, "").split(/\r\n|\r|\n/);
  if (lines.at(-1) === "") {
    lines.pop();
  }
  if (lines.length === 0 || lines[0]!.trim() !== "---") {
    throw new SkillLoadError(`${source} must start with '---' YAML frontmatter.`);
  }
  const end = lines.findIndex((line, index) => index > 0 && line.trim() === "---");
  if (end === -1) {
    throw new SkillLoadError(`${source} frontmatter has no closing '---'.`);
  }
  let metadata: unknown;
  try {
    // The core schema builds plain data only; it never constructs objects with code.
    metadata = parse(lines.slice(1, end).join("\n"));
  } catch (error) {
    throw new SkillLoadError(
      `${source} has invalid YAML frontmatter: ${(error as Error).message}`,
      { cause: error },
    );
  }
  if (metadata === null || typeof metadata !== "object" || Array.isArray(metadata)) {
    throw new SkillLoadError(`${source} frontmatter must be a mapping.`);
  }
  const fields = metadata as Record<string, unknown>;
  const name = fields.name;
  if (typeof name !== "string" || !NAME_PATTERN.test(name)) {
    throw new SkillLoadError(
      `${source} name must use lowercase letters, digits and single hyphens.`,
    );
  }
  if (name.length > MAX_NAME_LENGTH) {
    throw new SkillLoadError(`${source} name exceeds ${MAX_NAME_LENGTH} characters.`);
  }
  if (name !== directoryName) {
    throw new SkillLoadError(
      `${source} name '${name}' must match its directory '${directoryName}'.`,
    );
  }
  const rawDescription = fields.description;
  if (typeof rawDescription !== "string" || !rawDescription.trim()) {
    throw new SkillLoadError(`${source} needs a nonblank description.`);
  }
  const description = rawDescription.split(/\s+/).filter(Boolean).join(" ");
  if (description.length > MAX_DESCRIPTION_LENGTH) {
    throw new SkillLoadError(`${source} description exceeds ${MAX_DESCRIPTION_LENGTH} characters.`);
  }
  const instructions = lines
    .slice(end + 1)
    .join("\n")
    .trim();
  if (!instructions) {
    throw new SkillLoadError(`${source} has no instructions after its frontmatter.`);
  }
  return { name, description, instructions };
}

/** Read bounded UTF-8 text that resolves inside the skill directory. */
function readText(file: string, root: string): string {
  const resolved = realpathSync(file);
  if (path.relative(root, resolved).startsWith("..")) {
    throw new SkillLoadError(`${file} resolves outside its skill directory.`);
  }
  if (statSync(resolved).size > MAX_FILE_BYTES) {
    throw new SkillLoadError(`${file} exceeds ${MAX_FILE_BYTES} bytes.`);
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(resolved));
  } catch (error) {
    throw new SkillLoadError(`${file} must be UTF-8 text.`, { cause: error });
  }
}

/** Claude Code's name for a skill of the plugin. */
export function claudeSkillName(name: string): string {
  return `${PLUGIN_NAME}:${name}`;
}

/** A skill's own name from the name the model used, with or without the plugin prefix. */
export function ownSkillName(name: string): string {
  return name.startsWith(`${PLUGIN_NAME}:`) ? name.slice(PLUGIN_NAME.length + 1) : name;
}

/** What Claude Code needs to offer the skills: the plugin and the enabled names. */
export interface SkillPlugin {
  readonly plugin: SdkPluginConfig;
  /** todo:<name> for every skill; other skills Claude Code knows stay hidden. */
  readonly names: string[];
}

/**
 * Rewrite the plugin directory from the checked skills. Each SKILL.md keeps only
 * the name, the description and the instructions, so no other frontmatter key
 * Claude Code understands (allowed tools, a model, hooks) reaches it.
 */
export function writeSkillPlugin(skills: Skills, directory: string): SkillPlugin {
  rmSync(directory, { recursive: true, force: true });
  mkdirSync(path.join(directory, ".claude-plugin"), { recursive: true, mode: 0o700 });
  writeFileSync(
    path.join(directory, ".claude-plugin", "plugin.json"),
    JSON.stringify({ name: PLUGIN_NAME, description: "Skills of the todo assistant." }, null, 2),
  );
  for (const skill of skills.values()) {
    const skillDir = path.join(directory, "skills", skill.name);
    mkdirSync(skillDir, { recursive: true });
    const frontmatter = stringify({ name: skill.name, description: skill.description });
    writeFileSync(
      path.join(skillDir, SKILL_FILE),
      `---\n${frontmatter}---\n\n${skill.instructions}\n`,
    );
  }
  return {
    // The plugin has no MCP servers of its own; strictMcpConfig keeps it that way.
    plugin: { type: "local", path: directory, skipMcpDiscovery: true },
    names: [...skills.keys()].map(claudeSkillName),
  };
}
