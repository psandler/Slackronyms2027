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
- **The lobby is the first view of the game board** (section 9), updated in place. It shows the seated players and these buttons:
  - **Join:** anyone can click it. It's refused if the game is full or you're already seated.
  - **Leave:** you leave the lobby. It only works before the game starts.
  - **Add a bot:** host only. A menu lists every bot persona not yet seated (section 8), plus "Surprise me" for a random one. It's hidden once the game is full.
  - **Start:** host only. It only works once 3 or more players are seated.
  - **Cancel:** host only. It ends the lobby.
- **The host stops a game** with `/acro stop`, during the lobby or mid-game. Nobody gets points, and the board says the game was stopped.
- **Players can't join after the game has started.** Mid-game leaving or quitting is deferred.

## 4. Round flow

Each round runs **Letters → Answering → Voting → Results**. The next round starts automatically after a short pause, which is **10 seconds**, long enough to read the results on the board.

### 4.1 Letters

- Round *n* uses the letter count from the sequence. In v1 that's `[3, 4, 5]`. The sequence is a setting, so the full 3–7 cycle can come later.
- Letters are random, and repeats are allowed.
- **Q, X and Z are excluded (proposed).** The old game excluded them because they're hard to play.

### 4.2 Answering

- **The board, during answering,** shows the letters in large text, a countdown, and a **Submit answer** button. The button opens a pop-up form, so answers never appear in the channel.
- **The form shows the time left too,** refreshed along with the board (about every 10 seconds, and at 10 and 5 seconds left). When answering ends, an open form says answers are closed.
- **The countdown text is refreshed** about every 10 seconds, and again at 10 and 5 seconds left. From 10 seconds left it looks urgent: "⏰ *10s left!*" instead of "⏳ *42s* left". The same goes for voting.
- **How an answer is checked:**
  - The answer is trimmed and split on whitespace. Only pieces that contain a letter count as words, so `Tacos & Beans` is two words.
  - The word count must equal the letter count.
  - The first letter of word *i* must match letter *i*. Matching ignores case and ignores leading punctuation, so `"Tacos` counts as starting with T.
  - Answers are limited to 200 characters.
  - **No duplicates.** An answer that matches one another player already submitted this round is rejected with "Someone already wrote that one! Change at least one word." Matching ignores capitalization, punctuation and spacing. The first player to submit keeps it, so every ballot entry is different.
  - **An accepted answer is shown with every word capitalized.** The first letter of each word is made a capital; the rest stays as typed, so `nasa rocks` becomes `Nasa Rocks` and `NASA` or `McDonald's` are unchanged.
- **No spelling help in the form.** Slack's text input has no spellcheck setting, and the app can't see the text until it's submitted, so it can't suggest anything while the player types. Any underlining comes from the player's browser or operating system. A "Did you mean …?" step after submitting would be possible, but it needs a real English dictionary and isn't planned.
- **A rejected answer** keeps the form open and shows an error on the input that says which word failed.
- **Players can resubmit until time runs out.** The last accepted answer counts. Its submission time is the time of that last accepted answer, which matters for the speed bonus.
- **Only seated players can submit.**
- **The board shows who has answered** (name, but not the answer).
- **Answering ends** when the timer runs out, or early once every seated player, bots included, has answered **(proposed)**. Bots never hold the round up: once every human has answered, any bot still waiting answers at once (section 8).
- **If nobody answered,** the round is skipped and counts as played.

### 4.3 Voting

- **The ballot is shown without names.** All answers are listed in random order on the board, with one vote button per answer.
- **Only seated players can vote.** That includes players who didn't answer.
- **You can't vote for your own answer.** Trying it gets a private error message, and the vote isn't recorded.
- **Players can change their vote until time runs out.** The last vote counts.
- **Voting ends** when the timer runs out, or early once every eligible player, bots included, has voted **(proposed)**. A player whose own answer is the only one on the ballot isn't eligible.
- **If only one answer was submitted,** voting still runs. Other players can vote for it, though it'll often get none.

### 4.4 Results

- **The results replace the ballot on the board** for the pause before the next round, and are also posted in the game message's thread, as a record (section 9). They list every answer with its author, the number of votes, and the points earned, broken down by type.
- **Results are ordered** by points, then by votes.
- **The running scoreboard** is part of the results. While a round or vote is running, the board shows the scores on one line at the bottom, and during answering it also shows the last round's answers, authors and points, so results don't vanish when the next round starts.
- **Vote comments.** Bots explain their votes. Once the results are out, each comment is posted as a reply in the game message's thread, after that round's results, under the bot's persona name and emoji icon, naming the answer it voted for. The results say how many bots commented. Comments are never shown during voting, so they can't sway anyone. (The engine accepts a comment from any voter, but only bots leave one for now.)

## 5. Timers

| Phase | Value |
|---|---|
| Answering | 60 s + 10 s per letter beyond 3, so 60 / 70 / 80 s **(proposed)** |
| Voting | 30 s **(proposed)** |
| Pause between rounds | 10 s |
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

- After the last round, the board shows the final scoreboard with a winner announcement. The same announcement is posted in the game message's thread, as a record, but not sent to the channel: the board already shows it there.
- **The winner** is the player with the highest total.
- **Ties produce co-winners (proposed).**
- The game is then over, and `/acro start` can open a new lobby.

## 8. Bots

- **Bots are seated players.** Each plays a **persona**: a comic character with a name, an emoji and a style. There are 8, each seated at most once per game:

  | Persona | Style |
  |---|---|
  | 🎩 Sir Pun-a-Lot | pun lover |
  | 📎 Gary from Accounting | deadpan office worker |
  | 👾 Chaos Gremlin | absurd and surreal |
  | 🍝 Chef Gusto | food critic |
  | 🎭 Lord Dramaticus | overdramatic actor |
  | 🛸 Captain Tinfoil | conspiracy theorist |
  | 🧶 Granny Byte | wholesome grandma |
  | 📣 Play-by-Play Pete | sports commentator |

  Personas are defined in `src/game/personas.ts`. Past the 8th bot (only possible if the player cap is raised), bots get plain names like "🤖 Gizmo".
- **Bots are LLM bots when a local model is configured** (`LLM_BASE_URL` in `.env`, an OpenAI-compatible server such as LM Studio). Without one, they use the word list.
  - **Answering ("best of 5").** The bot writes 5 drafts in its persona's style, with each word's first letter enforced, then picks its best. The other clean drafts are kept as spares: if another player already wrote the favorite (section 4.2), the bot submits its next draft, and if every draft is taken, a word-list answer. The prompt includes example answers and the definition of a good answer below.
  - **What a good answer is.** One definition (`GOOD_ANSWER` in `src/llm/prompts.ts`) drives writing, picking the best draft and voting, so answers and votes chase the same thing. Most important first: a complete phrase that makes sense (a headline, a tiny story, an excuse or a confession; convoluted sense is fine, no sense is not); it doesn't trail off on a dangling word ("Fear Eroded Our"); it has a twist; the words fit naturally, with no filler forced in to match a letter. "Funny" alone isn't the bar.
  - **Bot answers must use real-looking words.** Each word has to be lowercase after its first letter, with no hyphens and at most 13 letters, so a bot can't glue words together ("VIPsjumpingyarn puzzlesjoyfully"). Drafts that break the rule are dropped. Human answers aren't held to this rule yet (see section 10).
  - **Voting.** Each bot sees the ballot in its own random order (so a model's lean toward the first entry evens out) and votes as a fair judge, by the definition above: its persona doesn't pick, it only gives the comment its voice. The bot first writes a short private note on which answers are complete and make sense, then picks, then writes a one-sentence comment in character (section 4.4). The note is never shown. Low temperature (0.3), so the pick is a judgement more than a coin toss.
  - **Checking the votes.** `npm run llm:votes` replays real ballots from `scripts/data/vote-ballots.json` and reports how many bot votes go to Phil's own top picks, comparing the current prompt with the old one.
  - **Fallback.** If the model fails, returns something unusable or takes longer than 20 s, that bot uses the word list for that answer or vote. A game never stalls on the LLM.
- **Word-list bots** build answers from random words that start with the required letters, from `src/game/data/words.json` (the EFF large wordlist: 7,776 common words, which EFF screened for offensive words), and vote for a random answer that isn't their own. They don't comment.
- **Timing.** A bot starts thinking as soon as a phase begins. It answers at a random time 10–50 s into answering, spread out like people's answers so bots don't always win the speed bonus, and votes at a random time 2–10 s into voting, or as soon after that as its answer is ready.
- **Bots don't keep people waiting.** Once every human has answered, the bots still waiting answer at once (as soon as their answer is ready), so the round moves on. The same goes for voting, counting only humans who can vote. In a game with only bots, there's nobody to wait for, so bots answer and vote as soon as they're ready.
- **Bots always vote**, so a bot never triggers the non-voting penalty.
- **Bots count toward early close.** Their short delays mean they rarely hold a round up for long.
- **A game with only bots** runs on its own and closes each phase early, so it's a quick demo.

## 9. Slack interface and technical design

**Slack interface:**

- **The command is `/acro`.** Its subcommands are `start`, `stop` and `help`.
- **`/acro` on its own, or with anything other than `start` or `stop`,** shows a private help message.
- **Everything else is buttons and pop-up forms.**
- **A vote gets no private confirmation;** the board's "Voted:" list shows it counted. Slack always shows private ("only visible to you") messages at the very bottom of the channel, below the board, so the game sends them only for errors, which are rare. The answer form shows the player's current answer, filled in, if they open it again.
- **People who aren't seated can watch,** but they can't answer or vote.
- **A failed action gets a private reply** visible only to that player (Slack calls these ephemeral messages). Shared game messages are updated in place where possible, instead of posting new ones.
- **Two messages per game.** `/acro start` posts the **game message** first, then the **game board** below it.
  - The game message never moves. It names the host, and its thread is the game's record. Once a round has been played, it also shows the latest round's answers, authors and points, like the board's "Last round". At the end it says the game is over (or was stopped).
  - The board shows the game as it is now, updated in place: the lobby, each round, each vote, the results, and the final scores. Updates don't notify anyone. Nothing is ever posted in the board's thread, so it can be deleted and posted again freely.
- **The board stays at the bottom.** When a person posts a top-level message in the channel while a round or a vote is open, the board is posted again at the bottom:
  - after 3 seconds with no new message, so a burst of chat moves it once;
  - at most once every 10 seconds, including when a phase starts;
  - not in the last 5 seconds of a round or vote. Chat then, in the lobby or in the pause between rounds instead moves the board when the next round or vote starts (or 10 seconds after the last move, if that's later; until then the board is updated where it is).
  - Messages, files, `/me` messages and thread replies also sent to the channel count. Other thread replies, edits, deletions and messages from apps (this one included) don't.
  - The new board is posted first, then the old one is deleted. Countdown updates and reposts take turns on one queue, so an update never targets the deleted board. If Slack refuses the new board, the move is tried again 10 seconds later. If it won't delete the old one, the delete is tried again before the board's next update, so no stale board is left with live buttons.
  - Buttons say which game and round they belong to, not which message, so a button from an old board or an earlier round is refused ("That round is over.").
  - The app only hears chat in channels it's a member of, so invite it to the game channel.
- **On the board, what to do now is always last,** at the bottom where the eye lands: the Join and Start buttons, the Submit button, or the answers with their Vote buttons. Everything else sits above it: the last round's results and the scores at the top, then the round's letters, countdown and who has answered or voted.
- **The board draws the eye without being loud.** No @-mentions, no images:
  - A small header line at the top names the game and its host.
  - No colors. The only way to color part of a message is a Slack attachment's side stripe, and Slack folds long attachments behind "Show more", which hid the Submit button. So the board is plain blocks.
  - A **"👉 Your move:"** line sits just above the buttons while answering or voting, saying what to click. The Submit and Vote buttons are green.
- **The game message's thread is the game's record:** each round's results (or a note that it was skipped), the bots' vote comments, and the game-over announcement. The game posts nothing else in the channel.

**Technical design:**

- **Stack:** TypeScript on Node 22.12+ or 24+ (Vitest's supported versions; `--env-file-if-exists` needs 22.9), using `@slack/bolt` in Socket Mode.
- **Code structure:** the rules engine (`src/game/`) is pure TypeScript with no Slack imports. It takes commands (join, submit, vote, tick) and returns the new state plus events. The Slack layer (`src/slack/`) turns Slack actions into commands and events into messages. LLM bots live in `src/llm/` (no Slack imports either) and plug into the engine's `BotBrain` interface.
- **Time and randomness are injected** (a clock, timers and a random number generator), so tests are deterministic.
- **Configuration:** the Slack tokens come from `.env`, which is git-ignored. The Slack app is created from `slack-manifest.yaml`, as described in README.md. Bot scopes: `commands`, `chat:write`, `chat:write.public` (so the app can post in public channels without an invite), `chat:write.customize` (so bot comments appear under the persona's name and icon; without it they're posted plainly, naming the bot), `users:read` (for display names), and `channels:history` and `groups:history` (to hear chat in public and private channels, for the `message.channels` and `message.groups` events that keep the board at the bottom).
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
- **A setup screen on `/acro start` (to do).** A pop-up form where the host configures the game before the lobby opens. At minimum: **add X random bots** in one go. Likely also: number of rounds, answer and vote times, and picking specific personas.
- **The no-glued-words rule for human answers.** Bots already follow it (section 8): each word is lowercase after its first letter, with no hyphens and at most 13 letters. Applying it to people as-is would reject real words, so it needs exceptions first. Candidates:
  - `Mc` or `Mac` followed by a capitalized name: McDonald's, MacArthur.
  - A leading `O'` followed by a capitalized name: O'Brien.
  - A small allow-list of brand spellings: iPhone, eBay, YouTube, PowerPoint.
  - Acronyms in all capitals: NASA, VIPs.
  - Real hyphenated words (self-aware, X-ray), possibly allowed if each part is short.
  - Long real words (Underestimated, Mathematically) probably need a dictionary check rather than a length cap.

  Until then, other players judge glued-together answers with their votes.
- **Masked mode ("Spot the bots").** An option at start, such as `/acro start masked`; normal games stay as they are. Everyone, humans and bots alike, plays under a random alias ("Velvet Otter"), so nobody knows who wrote what, or who is a bot. Aliases go to everyone rather than human-sounding names to bots only, so no one is misled about a bot being a coworker.
  - **The game in the game.** Before the final reveal, each human guesses which aliases are bots, and scores a point for each right guess. Then the reveal maps every alias to its player or persona.
  - **Hiding the bots' tells:**
    - Bots answer and vote with human-like timing, spread across most of the timer, not all in the first few seconds.
    - The board shows a count of answers and votes, not names.
    - Personas are toned down, or saved for the reveal.
    - Vote comments are dropped, credited to aliases, or opened to humans as an optional comment, so comments don't mark the bots.
    - It needs the LLM: word-list answers are easy to spot.
    - A "surprise me" bot count (0 to 3) keeps even the host guessing.
  - **Trade-offs.** People will still give themselves away by chatting in the channel, which is part of the fun. Anonymity can loosen the content line in a work Slack; the final reveal keeps people accountable.

## 11. Open questions

On 2026-12-05 Phil chose to go with the **(proposed)** defaults for v1. They're implemented in `src/game/`, and the tunable values are in `src/game/settings.ts`. Any of them can be changed after play-testing.

Phil confirmed `/acro` is free in the workspace. No questions are open.
