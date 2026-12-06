import type { BallotEntry, GameEvent } from './events.js';
import type { Game } from './game.js';
import { checkAnswer } from './letters.js';
import { findPersona, type Persona } from './personas.js';
import { pick, randomBetween, type Random } from './random.js';
import type { Cancel, Scheduler } from './scheduler.js';
import { defaultWordBank, type WordBank } from './wordBank.js';

export type MaybePromise<T> = T | Promise<T>;

export interface AnswerRequest {
  botId: string;
  persona: Persona | undefined;
  letters: readonly string[];
}

export interface VoteRequest {
  botId: string;
  persona: Persona | undefined;
  letters: readonly string[];
  /** The ballot without the bot's own answer. */
  ballot: readonly BallotEntry[];
}

export interface VoteDecision {
  ballotId: string;
  /** Why the bot picked it, shown with the results. */
  comment?: string;
}

/** Decides what a bot says. Can answer at once (the word list) or take time (an LLM). */
export interface BotBrain {
  answer(request: AnswerRequest): MaybePromise<string>;
  vote(request: VoteRequest): MaybePromise<VoteDecision>;
}

/** The simple brain: random words for each letter, and a random vote. Never fails. */
export class WordListBrain implements BotBrain {
  constructor(
    private readonly random: Random,
    private readonly words: WordBank = defaultWordBank,
  ) {}

  answer({ letters }: AnswerRequest): string {
    return letters.map((l) => this.words.wordFor(l, this.random)).join(' ');
  }

  vote({ ballot }: VoteRequest): VoteDecision {
    return { ballotId: pick(this.random, ballot).id };
  }
}

export interface BotDeps {
  scheduler: Scheduler;
  random: Random;
  /** Defaults to the word list. */
  brain?: BotBrain;
  /** Used when the brain fails, gives an unusable reply or takes too long. Defaults to the word list. */
  fallback?: BotBrain;
  /** How long a slow brain gets before the fallback steps in. */
  thinkTimeoutMs?: number;
  onBrainError?: (error: unknown) => void;
  words?: WordBank;
}

const DEFAULT_THINK_TIMEOUT_MS = 20_000;

function isPromise<T>(value: MaybePromise<T>): value is Promise<T> {
  return typeof (value as Promise<T> | undefined)?.then === 'function';
}

/**
 * Plays every bot seated in a game. Each bot starts thinking as soon as a phase begins,
 * and acts at a random moment within the bot delay window in the settings, or as soon
 * after it as its brain is ready. Bots always answer and vote, and never vote for themselves.
 */
export class BotDriver {
  private pending: Cancel[] = [];
  private readonly unsubscribe: () => void;
  private readonly brain: BotBrain;
  private readonly fallback: BotBrain;

  constructor(
    private readonly game: Game,
    private readonly deps: BotDeps,
  ) {
    this.fallback = deps.fallback ?? new WordListBrain(deps.random, deps.words);
    this.brain = deps.brain ?? this.fallback;
    this.unsubscribe = game.subscribe((event) => this.onEvent(event));
  }

  private onEvent(event: GameEvent): void {
    switch (event.type) {
      case 'roundStarted':
        this.cancelPending();
        for (const bot of this.bots()) {
          const request: AnswerRequest = { botId: bot.id, persona: bot.persona, letters: event.letters };
          this.act({
            round: event.round,
            phase: 'answering',
            delay: this.game.settings.botAnswerDelayMs,
            think: () => this.brain.answer(request),
            fallback: () => this.fallback.answer(request) as string,
            usable: (text) => checkAnswer(event.letters, text, this.game.settings.maxAnswerLength).ok,
            apply: (text) => this.game.submitAnswer(bot.id, text),
          });
        }
        break;

      case 'votingStarted':
        this.cancelPending();
        for (const bot of this.bots()) {
          const own = this.game.ownBallotId(bot.id);
          const ballot = event.ballot.filter((b) => b.id !== own);
          if (ballot.length === 0) continue;
          const request: VoteRequest = { botId: bot.id, persona: bot.persona, letters: event.letters, ballot };
          this.act({
            round: event.round,
            phase: 'voting',
            delay: this.game.settings.botVoteDelayMs,
            think: () => this.brain.vote(request),
            fallback: () => this.fallback.vote(request) as VoteDecision,
            usable: (decision) => ballot.some((b) => b.id === decision.ballotId),
            apply: (decision) => this.game.vote(bot.id, decision.ballotId, decision.comment),
          });
        }
        break;

      case 'gameOver':
      case 'gameCancelled':
        this.cancelPending();
        this.unsubscribe();
        break;
    }
  }

  /**
   * Thinks, waits for the bot's moment, then acts, but only if the game is still in the
   * same round and phase. A brain that throws, rejects, replies with something unusable
   * or takes longer than the timeout is replaced by the fallback.
   */
  private act<T>(plan: {
    round: number;
    phase: 'answering' | 'voting';
    delay: readonly [number, number];
    think: () => MaybePromise<T>;
    fallback: () => T;
    usable: (value: T) => boolean;
    apply: (value: T) => void;
  }): void {
    let decided: { value: T } | null = null;
    let due = false;
    let done = false;

    const perform = () => {
      if (done || !decided) return;
      done = true;
      if (this.game.roundNumber === plan.round && this.game.phase === plan.phase) plan.apply(decided.value);
    };
    const decide = (value: T | undefined) => {
      if (decided) return;
      decided = { value: value !== undefined && plan.usable(value) ? value : plan.fallback() };
      if (due) perform();
    };
    const failed = (error: unknown) => {
      this.deps.onBrainError?.(error);
      decide(undefined);
    };

    try {
      const thought = plan.think();
      if (isPromise(thought)) {
        thought.then(decide, failed);
        this.pending.push(this.deps.scheduler.schedule(this.deps.thinkTimeoutMs ?? DEFAULT_THINK_TIMEOUT_MS, () => decide(undefined)));
      } else {
        decide(thought);
      }
    } catch (error) {
      failed(error);
    }

    const [min, max] = plan.delay;
    this.pending.push(
      this.deps.scheduler.schedule(randomBetween(this.deps.random, min, max), () => {
        due = true;
        perform();
      }),
    );
  }

  private bots() {
    return this.game
      .getPlayers()
      .filter((p) => p.isBot)
      .map((p) => ({ id: p.id, persona: p.personaId ? findPersona(p.personaId) : undefined }));
  }

  private cancelPending(): void {
    for (const cancel of this.pending) cancel();
    this.pending = [];
  }
}
