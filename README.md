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

Then type `/acro start` in a channel. In a private channel, first invite the app with `/invite @Slackronyms`.

To try it alone: click **Join**, add two bots, then click **Start**. A game with only bots also works as a quick demo.

## Develop

```bash
npm run typecheck
npm test
```

- `src/game/`: the rules engine, with no Slack code.
- `src/slack/`: Block Kit messages and the handlers that connect Slack to the engine.

## Credits

The bots' word list (`src/game/data/words.json`) is the [EFF large wordlist](https://www.eff.org/deeplinks/2016/07/new-wordlists-random-passphrases) by the Electronic Frontier Foundation, used under the [Creative Commons Attribution 4.0 International License (CC BY 4.0)](https://creativecommons.org/licenses/by/4.0/), per [EFF's copyright policy](https://www.eff.org/copyright). The original file has a dice-roll number on each line; here it's reduced to a plain JSON array of the words, with no other changes.
