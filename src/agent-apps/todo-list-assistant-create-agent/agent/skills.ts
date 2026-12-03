/** Load application-local Agent Skills from SKILL.md directories at startup. */

import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";

import { parse as parseYaml, YAMLParseError } from "yaml";

/** Agent Skills naming: lowercase letters/digits separated by single hyphens. */
export const NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const MAX_NAME_LENGTH = 64;
export const MAX_DESCRIPTION_LENGTH = 1024;
/** Skills enter the model context; keep each file small and bounded. */
export const MAX_FILE_BYTES = 32_000;
const SKILL_FILE = "SKILL.md";
/**
 * Only read-only text references are loaded. Scripts and assets are never
 * loaded or executed by this application.
 */
const RESOURCE_DIR = "references";
const RESOURCE_SUFFIXES = new Set([".md", ".txt"]);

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
  readonly resources: Readonly<Record<string, string>>;
}

export type SkillRegistry = ReadonlyMap<string, Skill>;

/** Return skills by name in directory order; a missing directory means no skills. */
export function loadSkills(directory: string): Map<string, Skill> {
  const skills = new Map<string, Skill>();
  if (!existsSync(directory) || !statSync(directory).isDirectory()) {
    return skills;
  }
  for (const entry of readdirSync(directory).sort()) {
    const skillDir = path.join(directory, entry);
    if (statSync(skillDir).isDirectory() && !entry.startsWith(".") && !entry.startsWith("_")) {
      const skill = loadSkillDir(skillDir);
      skills.set(skill.name, skill);
    }
  }
  return skills;
}

/** Parse one directory; names must match their directory, so none collide. */
export function loadSkillDir(skillDir: string): Skill {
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
  const resources: Record<string, string> = {};
  const resourceRoot = path.join(skillDir, RESOURCE_DIR);
  if (existsSync(resourceRoot) && statSync(resourceRoot).isDirectory()) {
    for (const file of listFiles(resourceRoot)) {
      const relative = path.relative(skillDir, file).split(path.sep);
      if (
        RESOURCE_SUFFIXES.has(path.extname(file)) &&
        !relative.some((part) => part.startsWith("."))
      ) {
        resources[relative.join("/")] = readText(file, root);
      }
    }
  }
  return Object.freeze({ name, description, instructions, resources: Object.freeze(resources) });
}

/** Split YAML frontmatter from Markdown instructions and validate both. */
export function parseSkillFile(
  text: string,
  directoryName: string,
  source: string,
): { name: string; description: string; instructions: string } {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  if (lines.length === 0 || lines[0]!.trim() !== "---") {
    throw new SkillLoadError(`${source} must start with '---' YAML frontmatter.`);
  }
  const end = lines.findIndex((line, index) => index > 0 && line.trim() === "---");
  if (end === -1) {
    throw new SkillLoadError(`${source} frontmatter has no closing '---'.`);
  }
  let metadata: unknown;
  try {
    // The default YAML schema builds plain data only; it never constructs objects
    // from custom tags or runs code.
    metadata = parseYaml(lines.slice(1, end).join("\n"));
  } catch (error) {
    if (error instanceof YAMLParseError) {
      throw new SkillLoadError(`${source} has invalid YAML frontmatter: ${error.message}`);
    }
    throw error;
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
      `${source} name ${JSON.stringify(name)} must match its directory ${JSON.stringify(directoryName)}.`,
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

/** Every file below a directory, depth first, in sorted order. */
function listFiles(directory: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(directory).sort()) {
    const full = path.join(directory, entry);
    const stats = statSync(full);
    if (stats.isDirectory()) {
      files.push(...listFiles(full));
    } else if (stats.isFile()) {
      files.push(full);
    }
  }
  return files;
}

/** Read bounded UTF-8 text that resolves inside the skill directory. */
function readText(file: string, root: string): string {
  const resolved = realpathSync(file);
  const relative = path.relative(root, resolved);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new SkillLoadError(`${file} resolves outside its skill directory.`);
  }
  if (statSync(resolved).size > MAX_FILE_BYTES) {
    throw new SkillLoadError(`${file} exceeds ${MAX_FILE_BYTES} bytes.`);
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(resolved));
  } catch {
    throw new SkillLoadError(`${file} must be UTF-8 text.`);
  }
}
