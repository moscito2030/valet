import { z } from 'zod';
import type { ResultInput } from './model';

const points = z.number().int().min(0).max(10000);
const percent = z.number().int().min(0).max(100);
const schedule = {
  totalRounds: z.number().int().min(1).max(32),
  boardsPerRound: z.number().int().min(1).max(16),
};
export const jungleScoring = z
  .strictObject({
    winPoints: points.default(5),
    tiePoints: points.default(2),
    lossPoints: points.default(0),
    correctAccusationBonus: points.default(15),
    spyMultiplier0: percent.default(100),
    spyMultiplier1: percent.default(85),
    spyMultiplier2: percent.default(60),
    spyMultiplier3: percent.default(0),
  })
  .refine(
    (s) => s.winPoints >= s.tiePoints && s.tiePoints >= s.lossPoints,
    '勝分須大於或等於和分，和分須大於或等於負分',
  );
export const jungleSettings = jungleScoring.safeExtend({
  totalRounds: schedule.totalRounds.default(3),
  boardsPerRound: schedule.boardsPerRound.default(6),
});
export type JungleSettings = z.infer<typeof jungleSettings>;

export const jungleName = z.string().trim().min(1, '姓名不可空白').max(60, '姓名最多 60 字元');
export const jungleRegistration = z
  .array(jungleName)
  .min(1, '請輸入選手姓名')
  .max(128, '最多 128 名選手')
  .refine((names) => new Set(names).size === names.length, '姓名不可重複，請加上代號區分');
export const jungleRoster = jungleRegistration.refine(
  (names) => names.length % 4 === 0,
  '人數須為 4 的倍數，無法成隊',
);

const version = z.number().int().positive();
export const jungleSignup = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('register-jungle'), name: jungleName }),
  z.strictObject({ action: z.literal('rename-jungle'), name: jungleName, version }),
  z.strictObject({ action: z.literal('withdraw-jungle'), version }),
]);
export type JungleSignup = z.infer<typeof jungleSignup>;
const edits = z.strictObject({
  add: z.array(jungleName).max(128),
  rename: z.array(z.strictObject({ id: z.uuid(), name: jungleName })).max(128),
  remove: z.array(z.uuid()).max(128),
});
export type JungleEdits = z.infer<typeof edits>;
export type JungleRow = { id: string; name: string; version: number; tokenHash?: string };
const playerId = z.string().regex(/^p[1-9]\d{0,2}$/);
export const jungleBoard = z.strictObject({
  assignmentId: z.string().min(1).max(100),
  board: z.number().int().positive(),
});
export const jungleAdminInput = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('schedule'), ...schedule }),
  z.strictObject({ type: z.literal('scoring'), settings: jungleScoring }),
  z.strictObject({ type: z.literal('issue-registration') }),
  z.strictObject({ type: z.literal('registration'), closed: z.boolean() }),
  z.strictObject({
    type: z.literal('roster'),
    names: jungleRegistration.optional(),
    edits: edits.optional(),
  }),
  z.strictObject({
    type: z.literal('draw'),
    names: jungleRoster.optional(),
    edits: edits.optional(),
    settings: jungleScoring.optional(),
  }),
  z.strictObject({ type: z.literal('issue'), playerId }),
  z.strictObject({ type: z.literal('next') }),
  z.strictObject({ type: z.literal('finish') }),
  jungleBoard.extend({ type: z.literal('cancel') }),
  z.strictObject({ type: z.literal('open') }),
  z.strictObject({ type: z.literal('proxy'), playerId, target: playerId }),
  z.strictObject({ type: z.literal('reveal'), forceReveal: z.boolean().optional() }),
]);
export type JungleAdminInput =
  | z.infer<typeof jungleAdminInput>
  | { type: 'score'; result: ResultInput }
  | (z.infer<typeof jungleBoard> & { type: 'restore'; results?: ResultInput[] });
export type JunglePlayer = { id: string; name: string; team: string };
export type JungleState = {
  settings: JungleSettings;
  roster?: string[];
  registration?: { publicTokenHash: string; issueVersion: number; rows: JungleRow[] };
  players: JunglePlayer[];
  hashes: Record<string, string>;
  spies: Record<string, string>;
  cards?: Record<string, 'seen' | 'destroyed'>;
  votes: Record<string, string>;
  voting: boolean;
};

// Internal commands only. The generic event PATCH and agent schemas never parse these.
export type JungleCommand = { requestId: string; revision: number; reason: string } & (
  | { action: 'jungle'; input: JungleAdminInput; issueHash: () => string; draftRevision?: number }
  | {
      action: 'jungle-player';
      tokenHash: string;
      input:
        | { type: 'score'; result: ResultInput }
        | { type: 'vote'; target: string; previous: string | null };
    }
);
