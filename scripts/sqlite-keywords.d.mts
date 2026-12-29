// Types for sqlite-keywords.mjs, for the strict TypeScript test in packages/sql/test/sqlite.

export function render(lists: { keywords: string[]; refused: Record<string, Record<string, string[]>> }): string;
