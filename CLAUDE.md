# CLAUDE.md

## Rule #1: No git write operations. No GitHub CLI.

- **Never run any git command that changes the repository, the index, refs, config, or the working tree through git.** That includes (not exhaustive): `add`, `commit`, `push`, `pull`, `fetch`, `merge`, `rebase`, `reset`, `revert`, `checkout`, `switch`, `restore`, `branch`, `tag`, `stash`, `rm`, `mv`, `cherry-pick`, `clean`, `init`, `clone`, `remote`, `config`, `worktree`, `submodule`. Don't create worktrees either.
- Read-only git is fine: `git status`, `git diff`, `git log`, `git show`, `git blame`.
- **Never use the `gh` CLI**, for any purpose.
- Phil handles all commits, branches, pushes, and PRs. If something needs a git action, say so and stop.
- These rules are also enforced as deny rules in `.claude/settings.json`. Don't try to get around them (wrappers, aliases, scripts, `git -C`, other shells).

## Project

Slackronyms2027 is a Slack game based on [Acrophobia](https://en.wikipedia.org/wiki/Acrophobia_(game)): players get random letters, submit a matching backronym, and vote anonymously for the best one.

- It's a rewrite of the 2022 .NET project in `C:\projects\Slackronyms`. That project is a reference only; don't port its design or UI as-is.
- Hobby prototype. It runs locally through Slack Socket Mode, in Phil's own workspace, with all state in memory.
- Stack: TypeScript on Node, using `@slack/bolt`.
- Game rules and requirements live in `REQUIREMENTS.md`. Read it before changing game behavior, and update it when a rule changes.

## Commands

```bash
npm test            # Vitest, single run
npm run test:watch  # Vitest, watch mode
npm run typecheck   # tsc --noEmit (tsx doesn't type-check, so run this)
npm run dev         # run the bot with reload; needs .env (copy .env.example)
npm start           # run the bot once
```

Run `npm run typecheck` and `npm test` after every change.

## Layout and conventions

- `src/game/`: the rules engine. Pure TypeScript with **no Slack imports**. Clock, timers and random number generator are injected so tests are deterministic.
- `src/slack/`: the Bolt handlers and Block Kit rendering. A thin layer that turns Slack actions into game commands and game events into Slack messages.
- `src/llm/`: LLM bots (OpenAI-compatible client, prompts, `LlmBrain`). No Slack imports. Plugs into the engine's `BotBrain` interface; any failure falls back to the word list.
- `scripts/`: LLM experiments, not part of the app (`npm run bench:llm`, `npm run llm:prompts`, `npm run llm:game`, `npm run llm:votes`).
- `src/config.ts`: loads environment variables. `src/index.ts`: the entry point.
- `test/`: Vitest tests. Use unit tests for the engine, including whole simulated games on a fake clock, and a mocked Slack client for the Slack layer.
- ESM with `NodeNext` resolution, so relative imports use the `.js` extension (`./config.js`).
- Never read, print or commit `.env` (it holds the Slack tokens).
