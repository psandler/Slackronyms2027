import type { GameEvent } from './events.js';
import type { Game } from './game.js';
import { pick, randomBetween, type Random } from './random.js';
import type { Cancel, Scheduler } from './scheduler.js';
import { defaultWordBank, type WordBank } from './wordBank.js';

export interface BotDeps {
  scheduler: Scheduler;
  random: Random;
  words?: WordBank;
}

/**
 * Plays every bot seated in a game. Bots answer and vote at a random moment within
 * the bot delay windows in the settings. Bots always vote, and never for themselves.
 */
export class BotDriver {
  private pending: Cancel[] = [];
  private readonly unsubscribe: () => void;

  constructor(
    private readonly game: Game,
    private readonly deps: BotDeps,
  ) {
    this.unsubscribe = game.subscribe((event) => this.onEvent(event));
  }

  private onEvent(event: GameEvent): void {
    switch (event.type) {
      case 'roundStarted':
        this.cancelPending();
        for (const bot of this.bots()) {
          this.later(this.game.settings.botAnswerDelayMs, () => this.game.submitAnswer(bot.id, this.answer(event.letters)));
        }
        break;
      case 'votingStarted':
        this.cancelPending();
        for (const bot of this.bots()) {
          const own = this.game.ownBallotId(bot.id);
          const choices = event.ballot.filter((b) => b.id !== own);
          if (choices.length === 0) continue;
          this.later(this.game.settings.botVoteDelayMs, () => this.game.vote(bot.id, pick(this.deps.random, choices).id));
        }
        break;
      case 'gameOver':
      case 'gameCancelled':
        this.cancelPending();
        this.unsubscribe();
        break;
    }
  }

  private bots() {
    return this.game.getPlayers().filter((p) => p.isBot);
  }

  private answer(letters: readonly string[]): string {
    const words = this.deps.words ?? defaultWordBank;
    return letters.map((l) => words.wordFor(l, this.deps.random)).join(' ');
  }

  private later([min, max]: readonly [number, number], action: () => void): void {
    this.pending.push(this.deps.scheduler.schedule(randomBetween(this.deps.random, min, max), action));
  }

  private cancelPending(): void {
    for (const cancel of this.pending) cancel();
    this.pending = [];
  }
}
