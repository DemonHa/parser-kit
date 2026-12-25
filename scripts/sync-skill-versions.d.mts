// Types for sync-skill-versions.mjs, for the strict TypeScript tests in test/skills.

export const SKILLS_DIR: string;
export const UNRELEASED: string;
export const UNRELEASED_MARKER: RegExp;
export function packageVersions(root: string): Map<string, string>;
export function skillFiles(skillDir: string): string[];
export function syncSkillVersions(root: string): { skill: string; from: string; to: string; markers: number }[];
