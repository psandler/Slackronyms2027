# Slackronyms2027 — Requirements

Status: v1, 2026-12-05. Items marked **(proposed)** were adopted as defaults (see [section 11](#11-open-questions)) and can be tuned after play-testing.

## 1. Overview

Slackronyms is a Slack game based on [Acrophobia](https://en.wikipedia.org/wiki/Acrophobia_(game)). Each round, the game shows a few random letters (say `T B S`). Players write a phrase whose words start with those letters, in order ("Tacos Before Sunrise"). Everyone then votes anonymously for their favorite answer, and points go to the answers that get votes.

It's a hobby prototype:

- It runs on Phil's machine and connects to Slack through Socket Mode, so it needs no public URL.
- It's installed in a single workspace that Phil manages.
- All state lives in memory, so restarting the app ends any game in progress.

## 2. Scope

**First cut (v1):**

- Only one game runs at a time, across the whole workspace.
- A game has 3–8 players, bots included.
- A game has 3 rounds, with 3, 4 and 5 letters.
- Scoring and the winner are covered in sections 6 and 7.
- Bots can play, for testing and for demo games.

**Deferred to a later cut:** see [section 10](#10-deferred).

## 3. Lobby and players

| Rule | Value |
|---|---|
| Games running at once | 1, across all channels |
| Minimum players to start | 3 (bots count) |
| Maximum players | 8 (bots count) |
| Who adds bots | Only the host, meaning whoever started the game |
| When bots can be added | Only while the lobby is open, and only into free seats |

- **Starting a lobby.** `/acro start` opens a lobby in the current channel. If a game is already running anywhere, the command is refused with a message that says where it's running.
- **The host doesn't automatically join.** The host has to click Join like everyone else. So a host can fill all 8 seats with bots and just watch a demo game.
- **The lobby message updates in place.** It shows the seated players and these buttons:
  - **Join:** anyone can click it. It's refused if the game is full or you're already seated.
  - **Leave:** you leave the lobby. It only works before the game starts.
  - **Add bot:** host only. It adds 1 bot.
  - **Start:** host only. It only works once 3 or more players are seated.
  - **Cancel:** host only. It ends the lobby.
- **The host stops a game** with `/acro stop`, during the lobby or mid-game. Nobody gets points, and a short message is posted.
- **Players can't join after the game has started.** Mid-game leaving or quitting is deferred.

## 4. Round flow

Each round runs **Letters → Answering → Voting → Results**. The next round starts automatically after a short pause, which is **5 seconds (proposed)**.

### 4.1 Letters

- Round *n* uses the letter count from the sequence. In v1 that's `[3, 4, 5]`. The sequence is a setting, so the full 3–7 cycle can come later.
- Letters are random, and repeats are allowed.
- **Q, X and Z are excluded (proposed).** The old game excluded them because they're hard to play.

### 4.2 Answering

- **The round message** shows the letters in large text, a countdown, and a **Submit answer** button. The button opens a pop-up form, so answers never appear in the channel.
- **The countdown text is refreshed** about every 10 seconds, and again at 5 seconds left.
- **How an answer is checked:**
  - The answer is trimmed and split on whitespace. Only pieces that contain a letter count as words, so `Tacos & Beans` is two words.
  - The word count must equal the letter count.
  - The first letter of word *i* must match letter *i*. Matching ignores case and ignores leading punctuation, so `"Tacos` counts as starting with T.
  - Answers are limited to 200 characters.
- **A rejected answer** keeps the form open and shows an error on the input that says which word failed.
- **Players can resubmit until time runs out.** The last accepted answer counts. Its submission time is the time of that last accepted answer, which matters for the speed bonus.
- **Only seated players can submit.**
- **The round message shows who has answered** (name, but not the answer).
- **Answering ends** when the timer runs out, or early once every seated player, bots included, has answered **(proposed)**. Bots answer within a few seconds (section 8), so they don't hold the round up.
- **If nobody answered,** the round is skipped and counts as played.

### 4.3 Voting

- **The ballot is shown without names.** All answers are listed in random order, one message per round, with one vote button per answer.
- **Only seated players can vote.** That includes players who didn't answer.
- **You can't vote for your own answer.** Trying it gets a private error message, and the vote isn't recorded.
- **Players can change their vote until time runs out.** The last vote counts.
- **Voting ends** when the timer runs out, or early once every eligible player, bots included, has voted **(proposed)**. A player whose own answer is the only one on the ballot isn't eligible.
- **If only one answer was submitted,** voting still runs. Other players can vote for it, though it'll often get none.

### 4.4 Results

- One results message is posted. It lists every answer with its author, the number of votes, and the points earned, broken down by type.
- **Results are ordered** by points, then by votes.
- **The running scoreboard** is posted with the results, or included in the same message.

## 5. Timers

| Phase | Value |
|---|---|
| Answering | 60 s + 10 s per letter beyond 3, so 60 / 70 / 80 s **(proposed)** |
| Voting | 30 s **(proposed)** |
| Pause between rounds | 5 s **(proposed)** |
| Lobby timeout | None in v1 |

All timer values are settings in one config module, not values scattered through the code.

## 6. Scoring

For each round:

| Source | Points |
|---|---|
| Each vote your answer receives | +1 |
| Round winner bonus (the answer with the most votes, with at least 1 vote) | + the letter count (3, 4 or 5). Tied winners **each** get the full bonus. |
| Speed bonus: the earliest-submitted answer that received at least 1 vote. Exact ties share it. | +2 **(proposed)** |
| You voted for a round-winning answer | +1 **(proposed)** |

- **The non-voting penalty.** Some players submit an answer and then don't vote in that round. Their answer still appears with its vote count, but it earns **0 points of any kind** that round.
- **Their answer still counts when deciding the round winner.** If it wins, the winner bonus is forfeited and isn't passed down to the next answer **(proposed)**. The same applies to the speed bonus.
- **The penalty only applies to authors who had something to vote for.** If their answer is the only one on the ballot, it isn't penalized.
- **Players who didn't answer can still vote**, and earn the voted-for-winner point if it applies.

Worked example (4-letter round, every author voted):

- **Answer A** gets 3 votes and is the winner, but it wasn't the fastest. A scores 3 + 4 (winner bonus) = **7**.
- **Answer B** gets 1 vote and was the fastest answer with a vote. B scores 1 + 2 (speed bonus) = **3**.
- **Answer C** gets 0 votes and scores **0**.
- **Each of the 3 players who voted for A** also gets +1.

## 7. End of game

- After the last round, the final scoreboard is posted with a winner announcement.
- **The winner** is the player with the highest total.
- **Ties produce co-winners (proposed).**
- The game is then over, and `/acro start` can open a new lobby.

## 8. Bots

- **Bots are seated players** with generated names (for example "🤖 Botsy McBotface").
- **Bots answer** at a random time 3–15 s into the answering phase. Each answer is built from random words that start with the required letters, taken from a word list kept in the repo (`src/game/data/words.json`). The list is the EFF large wordlist: 7,776 common words, which EFF screened for offensive words.
- **Bots vote** at a random time 2–10 s into voting, for a random answer that isn't their own. A bot never triggers the non-voting penalty.
- **Bots count toward early close.** Their short delays mean they never hold a round up for long.
- **A game with only bots** runs on its own and closes each phase early, so it's a quick demo.

## 9. Slack interface and technical design

**Slack interface:**

- **The command is `/acro`.** Its subcommands are `start`, `stop` and `help`.
- **`/acro` on its own, or with anything other than `start` or `stop`,** shows a private help message.
- **Everything else is buttons and pop-up forms.**
- **Players see a private confirmation when their vote is recorded,** naming the answer they voted for. The answer form shows the player's current answer, filled in, if they open it again.
- **People who aren't seated can watch,** but they can't answer or vote.
- **A failed action gets a private reply** visible only to that player (Slack calls these ephemeral messages). Shared game messages are updated in place where possible, instead of posting new ones.
- **The game posts only in its own channel.** Threads are deferred.

**Technical design:**

- **Stack:** TypeScript on Node 22+, using `@slack/bolt` in Socket Mode.
- **Code structure:** the rules engine (`src/game/`) is pure TypeScript with no Slack imports. It takes commands (join, submit, vote, tick) and returns the new state plus events. The Slack layer (`src/slack/`) turns Slack actions into commands and events into messages.
- **Time and randomness are injected** (a clock, timers and a random number generator), so tests are deterministic.
- **Configuration:** the Slack tokens come from `.env`, which is git-ignored. The Slack app is created from `slack-manifest.yaml`, as described in README.md. Bot scopes: `commands`, `chat:write`, `chat:write.public` (so the app can post in public channels without an invite) and `users:read` (for display names).
- **Tests:**
  - Unit tests cover the rules engine (Vitest), including whole simulated games run on a fake clock.
  - Integration tests cover the Slack layer against a mocked Slack client.
  - Then manual play-testing in Phil's workspace.

## 10. Deferred

- **Face-off.** The first player to reach a points threshold (classic: 30) triggers a face-off against the second-place player, played over 3 rounds of 3, 4 and 5 letters. Everyone else votes, and the face-off decides the winner.
- **Topic rounds.** An optional category is shown with the letters, for example "Movies". It's enforced only by how people vote.
- **The full letter cycle.** Round lengths go 3→7 and then repeat, with a configurable number of rounds.
- **Leaving or quitting mid-game, and rejoining.**
- **More than one game at a time** (one per channel).
- **Saving data across restarts:** stats and all-time leaderboards.
- **A profanity filter.**
- **Lobby timeout and automatic start.**

## 11. Open questions

On 2026-12-05 Phil chose to go with the **(proposed)** defaults for v1. They're implemented in `src/game/`, and the tunable values are in `src/game/settings.ts`. Any of them can be changed after play-testing.

Phil confirmed `/acro` is free in the workspace. No questions are open.
