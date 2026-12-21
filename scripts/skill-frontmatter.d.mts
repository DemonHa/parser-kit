// Types for skill-frontmatter.mjs, for the strict TypeScript tests in test/skills.

export function splitFrontmatter(text: string): { frontmatter: string; body: string; bodyStart: number };
export function parseFrontmatter(frontmatter: string): Record<string, string | Record<string, string>>;
export function readFrontmatter(text: string): Record<string, string | Record<string, string>>;
export function changesetPackages(text: string): Record<string, string>;
export function setMapEntry(text: string, mapKey: string, entryKey: string, value: string): string;
