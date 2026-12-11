# Slackronyms

An acronym party game for Slack, based on Acrophobia. Each round shows a few letters. Players write a phrase whose words start with those letters, then vote anonymously for the best one. The rules are in [REQUIREMENTS.md](REQUIREMENTS.md).

It runs on your own machine through Slack Socket Mode, so it needs no public URL. All state is in memory.

## Set up the Slack app (once)

1. Go to <https://api.slack.com/apps>, click **Create New App**, choose **From a manifest**, pick your workspace and paste the contents of [slack-manifest.yaml](slack-manifest.yaml).
2. Under **Basic Information → App-Level Tokens**, click **Generate Token and Scopes**. Add the `connections:write` scope. The token starts with `xapp-`, and it's your `SLACK_APP_TOKEN`.
3. Under **Install App**, install the app to the workspace. The **Bot User OAuth Token** starts with `xoxb-`, and it's your `SLACK_BOT_TOKEN`.
4. Copy `.env.example` to `.env` and fill in both tokens. `.env` is git-ignored.

## Run it

```bash
npm install
npm run dev     # restarts when files change
```

First invite the app to the game channel with `/invite @Slackronyms`. It can post in public channels without an invite, but it only hears chat in channels it's a member of, and it needs that to keep the board at the bottom. Then type `/acro start` there.

A game posts two messages. The first never moves: round results and bot comments collect in its thread. The second is the game board, which updates in place. When people chat in the channel during a round or a vote, the board is reposted at the bottom (after 3 seconds of quiet, at most every 10 seconds).

**Updating an existing app:** if you set the app up before the board moved with the chat, it's missing the history scopes and message events. In the app's settings, open **App Manifest**, paste the current [slack-manifest.yaml](slack-manifest.yaml), save, then reinstall the app (**Install App → Reinstall**). Without them the game still works, but the board stays where it was first posted.

To try it alone: click **Join**, add two bots from the **Add a bot** menu, then click **Start**. A game with only bots also works as a quick demo.

## LLM bots (optional)

Bots are funnier with a local LLM. Each bot has a persona, writes 5 drafts and picks its best, and explains its vote in the game's thread. Without an LLM, bots use a word list.

1. Run an OpenAI-compatible server. LM Studio works: download a model, then start its server (`lms server start`, at `http://localhost:1234/v1`). Qwen3.5 9B tested best on an 8 GB GPU; compare models with `npm run bench:llm`, prompt styles with `npm run llm:prompts`, and bot voting against your own ranking with `npm run llm:votes`.
2. Add `LLM_BASE_URL`, `LLM_MODEL` and `LLM_NO_THINK` to `.env` (see `.env.example`). Set `LLM_NO_THINK=true` for models that think by default, such as Qwen3.5.
3. For bot comments under each persona's own name and icon, the app needs the `chat:write.customize` scope. If you created the app before it was in the manifest: in the app's settings, open **App Manifest**, paste the current [slack-manifest.yaml](slack-manifest.yaml), save, then reinstall the app (**Install App → Reinstall**). Without it, comments are still posted, just under the app's name.

On startup the app loads the model and logs whether the LLM bots are ready. If the server is down or slow, bots quietly fall back to the word list.

## Develop

```bash
npm run typecheck
npm test
```

- `src/game/`: the rules engine, with no Slack code.
- `src/slack/`: Block Kit messages and the handlers that connect Slack to the engine.
- `src/llm/`: LLM bots: the model client, prompts and the bot brain.
- `scripts/`: LLM experiments (`npm run bench:llm`, `npm run llm:prompts`, `npm run llm:game`, `npm run llm:votes`).

## Credits

The bots' word list (`src/game/data/words.json`) is the [EFF large wordlist](https://www.eff.org/deeplinks/2016/07/new-wordlists-random-passphrases) by the Electronic Frontier Foundation, used under the [Creative Commons Attribution 4.0 International License (CC BY 4.0)](https://creativecommons.org/licenses/by/4.0/), per [EFF's copyright policy](https://www.eff.org/copyright). The original file has a dice-roll number on each line; here it's reduced to a plain JSON array of the words, with no other changes.
