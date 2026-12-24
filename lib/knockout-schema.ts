import { z } from 'zod';
import { MAX_PLAYER_BOARDS } from './schedule-limits';

export const MAX_KNOCKOUT_TEAMS = 256;
const id = z.string().min(1).max(80);
const base = {
  revision: z.number().int().positive(),
  requestId: z.string().uuid(),
  reason: z.string().trim().min(2).max(200),
};
const match = { ...base, matchId: id };
const count = z.number().int().min(1).max(16);
const imp = z.number().min(-10000).max(10000);
export const MAX_ROUND_NAME = 80;
const roundName = z.string().trim().max(MAX_ROUND_NAME);
const round = z.strictObject({
  name: roundName.optional(),
  segments: z.array(count).min(1).max(MAX_PLAYER_BOARDS),
  // True for all matches, or the one-based table numbers to separate.
  independent: z
    .union([z.boolean(), z.array(z.number().int().positive()).max(MAX_KNOCKOUT_TEAMS)])
    .optional(),
});
export const knockoutCommands = [
  z.strictObject({
    ...base,
    action: z.literal('knockout-config'),
    seeds: z.array(id).min(2).max(MAX_KNOCKOUT_TEAMS),
    rounds: z.array(round).min(1).max(Math.log2(MAX_KNOCKOUT_TEAMS)),
    thirdPlace: z.boolean().optional(),
  }),
  z.strictObject({
    ...base,
    action: z.literal('knockout-round-name'),
    round: z.number().int().positive(),
    name: roundName,
  }),
  // Legacy graphs already contain the plan. No client-supplied nodes or seats.
  z.strictObject({ ...base, action: z.literal('knockout-publish') }),
  z.strictObject({ ...match, action: z.literal('knockout-decide'), winner: id.optional() }),
  z.strictObject({ ...match, action: z.literal('knockout-reopen') }),
  z.strictObject({ ...match, action: z.literal('knockout-release'), published: z.boolean() }),
  z.strictObject({
    ...match,
    action: z.literal('knockout-forfeit'),
    loser: id,
    withdraw: z.boolean(),
  }),
  z.strictObject({
    ...match,
    action: z.literal('knockout-adjust'),
    a: imp.multipleOf(0.01),
    b: imp.multipleOf(0.01),
  }),
  z.strictObject({
    ...match,
    action: z.literal('knockout-carryover'),
    a: imp.multipleOf(0.1),
    b: imp.multipleOf(0.1),
  }),
  z.strictObject({
    ...match,
    action: z.literal('knockout-overtime'),
    boards: count,
    start: z.number().int().positive().max(99999).optional(),
  }),
  z.strictObject({
    ...base,
    action: z.literal('knockout-replace'),
    round: z.number().int().positive(),
    matchId: id.optional(),
    overtime: z.number().int().positive().optional(),
    sets: z
      .array(z.strictObject({ dealSetId: id, pbn: z.string().min(1).max(200000) }))
      .min(1)
      .max(MAX_KNOCKOUT_TEAMS),
    confirmNonstandard: z.boolean().optional(),
  }),
] as const;
export type KnockoutCommand = z.infer<(typeof knockoutCommands)[number]>;

export type Source =
  | { kind: 'team'; id: string; seed: number }
  | { kind: 'bye' }
  | { kind: 'winner' | 'loser'; id: string; legacyTeam?: string };

export type Decision = {
  winner: string | null;
  loser?: string;
  method: 'score' | 'director' | 'forfeit' | 'withdrawal' | 'bye' | 'walkover';
  published?: true;
};
export type Match = {
  id: string;
  table: number;
  a: Source;
  b: Source;
  place?: 1 | 3;
  // Only the public scheduling fields of an original node. The storage
  // document (including decision bases and reasons) stays outside the view.
  legacy?: {
    name: string;
    winnerPlace?: number;
    loserPlace?: number;
    published: boolean;
    legs: { id: string; slot: number; boards: number[]; overtime: boolean }[];
  };
  dealSet: string | null;
  started?: true;
  decision?: Decision;
  carryover?: { a: number; b: number };
  adjustment?: { a: number; b: number };
};
export type Round = {
  name?: string;
  size: number;
  segments: number[];
  // A full single-match substitution leaves no overlapping board IDs.
  splitDealSet?: true;
  matches: Match[];
  overtime: { matchId: string; dealSet: string }[];
};
// Ordered internal board IDs. Two sets can share unchanged slots after a substitution.
export type DealSet = number[];
export type Bracket = { rounds: Round[]; dealSets: Record<string, DealSet> };
