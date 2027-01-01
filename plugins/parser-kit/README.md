# parser-kit agent skills

A Claude Code plugin with four [Agent Skills](https://agentskills.io) that teach coding agents to use the parser-kit packages in your project:

| Skill | Package | Use it for |
|---|---|---|
| [`parser-kit-core`](skills/parser-kit-core/SKILL.md) | [`@parser-kit/core`](https://www.npmjs.com/package/@parser-kit/core) | Writing your own lexer, grammar, Pratt expression parser or AST printer |
| [`parser-kit-sql`](skills/parser-kit-sql/SKILL.md) | [`@parser-kit/sql`](https://www.npmjs.com/package/@parser-kit/sql) | Parsing, analysing, rewriting, printing and formatting PostgreSQL, MySQL, SQLite and SQL Server, including psql, pg_dump, mysql client, mysqldump, sqlite3 CLI (`.dump` included) and sqlcmd / SSMS scripts |
| [`parser-kit-dbml`](skills/parser-kit-dbml/SKILL.md) | [`@parser-kit/dbml`](https://www.npmjs.com/package/@parser-kit/dbml) | Reading DBML schemas and building DBML editor tooling |
| [`parser-kit-prisma`](skills/parser-kit-prisma/SKILL.md) | [`@parser-kit/prisma`](https://www.npmjs.com/package/@parser-kit/prisma) | Reading, resolving, linting and rewriting Prisma schemas (`schema.prisma`) without Prisma's engine |

Each skill holds a short `SKILL.md` (when to use the package, the workflow, the API map and the pitfalls) and `references/` with runnable examples. The agent loads a skill only when a task needs it. The skills point the agent at the package's own README in `node_modules`, which matches the version you installed.

## Install in Claude Code

```sh
/plugin marketplace add DemonHa/parser-kit
/plugin install parser-kit@parser-kit
```

On Claude Code 2.1.275 or later, one step does both: `/plugin install parser-kit --marketplace DemonHa/parser-kit`. From a shell, use `claude plugin marketplace add DemonHa/parser-kit`, then `claude plugin install parser-kit@parser-kit`. Add `--scope project` to record the plugin in the project's `.claude/settings.json` instead of your user settings.

To offer it to everyone on a project, commit this to the project's `.claude/settings.json`. It takes effect once each teammate trusts the folder, and each teammate still installs the plugin once (`claude plugin install parser-kit@parser-kit --scope project`).

```json
{
  "extraKnownMarketplaces": {
    "parser-kit": { "source": { "source": "github", "repo": "DemonHa/parser-kit" } }
  },
  "enabledPlugins": { "parser-kit@parser-kit": true }
}
```

## Updates

The plugin has no version number: Claude Code versions it by the last commit that changed the plugin, so every change to the skills merged to `main` is an update, and commits elsewhere in the repo are not. Third-party marketplaces don't update automatically unless you turn that on in `/plugin` (Marketplaces tab). To update by hand, run this; it fetches the marketplace first:

```sh
claude plugin update parser-kit@parser-kit
```

The skills describe the latest release of each package. Each `SKILL.md` names the version it was checked against in `metadata.package-version`. API that is merged but not yet on npm is marked "(unreleased)" (or "(unreleased; details)"), and the release turns that into "(since X.Y.Z)" (or "(since X.Y.Z; details)"). If your installed version is older, the package README in `node_modules` is the reference.

## Other coding agents

The skills are plain Agent Skills folders, with no Claude-specific fields. Many agents read skills from `.agents/skills/` or `.claude/skills/` in a project; check your agent's documentation for the folder it uses. Copy the skills you need there:

```sh
git clone --depth 1 https://github.com/DemonHa/parser-kit /tmp/parser-kit
mkdir -p .agents/skills
cp -r /tmp/parser-kit/plugins/parser-kit/skills/parser-kit-sql .agents/skills/
```

To update, copy them again. Agents without skill support can follow a short note in your `AGENTS.md`; the repository's [README](https://github.com/DemonHa/parser-kit#using-with-ai-coding-agents) has one to paste.

## Contributing

The skills live in this repository and are tested with it: `test/skills/` type-checks and runs every example and checks the frontmatter, links and export coverage. See the root [`AGENTS.md`](https://github.com/DemonHa/parser-kit/blob/main/AGENTS.md#agent-skills) for the rules when you change a package's API.
