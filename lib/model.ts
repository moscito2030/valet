import { jungleSettings, type JungleSignup, type JungleState, type JungleCommand } from './jungle';
import { knockoutCommands, MAX_KNOCKOUT_TEAMS, type Bracket } from './knockout-schema';
import { MAX_PLAYER_BOARDS, playerBoardError } from './schedule-limits';
import { z } from 'zod';
import { chicagoSchema, type ChicagoRules } from './chicago-schema';
import { resultHcpSchema } from './recorded-hcp';
export const dateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(
    (v) => !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v,
    '日期不正確',
  );
export const seats = ['N', 'E', 'S', 'W'] as const;
export type Seat = (typeof seats)[number];
export type Kind = 'teams' | 'pairs';
export type PairMethod = 'mp' | 'crossimp' | 'butler';
export type Trim = 'none' | 'one' | 'ten-percent';
export type Vulnerability = 'None' | 'NS' | 'EW' | 'All';
export type Participant = {
  id: string;
  name: string;
  players: string;
  captain?: string;
  group?: 'NS' | 'EW';
};
export type CompetitionInfo = {
  disableAutoRefresh?: boolean;
  organizerName?: string;
  archived?: boolean;
  id: string;
  name: string;
  venue: string;
  hasStages: boolean;
  revision: number;
};
export type BoardBox = { number: number; dealer: Seat; vulnerability: Vulnerability };
export type BoardNumberChange = { number: number; before: BoardBox; after: BoardBox };
export type Board = {
  number: number;
  /** Stable internal number above. Knockout and Chicago deals have a local display number. */
  displayNumber?: number;
  /** Restore an approved nonstandard deal if its original box is used again. */
  originalBox?: BoardBox;
  group?: string;
  /** Explicit PBN group tag. */
  explicitGroup?: true;
  dealer: Seat;
  vulnerability: Vulnerability;
  deal: Record<Seat, string[]>;
  published?: boolean;
  publishedEarly?: true;
  publishedContract?: boolean;
  publishedVp?: boolean;
};
type PairSeat = { swapped: boolean; revision?: number };
export type Assignment = {
  id: string;
  round: number;
  table: number | string;
  room: 'open' | 'closed' | 'pairs';
  ns: string;
  ew: string;
  boards: number[];
  matchId: string;
  /** Chicago stake fixed when this table is paired. */
  base?: number;
  /** Results that remain settled when substituting other boards at this table. */
  lockedBoards?: number[];
  playerNames?: Partial<Record<Seat, string>>;
  /** Absent side = unconfirmed. A confirmed roster order has swapped: false. */
  seating?: { recorderSeat?: Seat; ns?: PairSeat; ew?: PairSeat };
};
export const resultSchema = z
  .object({
    assignmentId: z.string().min(1).max(100),
    board: z.number().int().min(1),
    level: z.number().int().min(0).max(7),
    strain: z.enum(['C', 'D', 'H', 'S', 'NT']),
    doubled: z.union([z.literal(1), z.literal(2), z.literal(4)]),
    declarer: z.enum(seats),
    tricks: z.number().int().min(0).max(13),
    lead: z.string().max(4).default(''),
    miniBridge: z.boolean().optional(),
    hcp: resultHcpSchema.optional(),
  })
  .strict()
  .refine(
    (r) => r.level !== 0 || (r.tricks === 0 && r.doubled === 1),
    'Pass out 必須是 0 墩、未加倍',
  );
export type ResultInput = z.infer<typeof resultSchema>;
export const adjustedGrades = ['A+', 'A', 'A−'] as const;
export type AdjustedGrade = (typeof adjustedGrades)[number];
export type AdjustedAward = Record<'ns' | 'ew', AdjustedGrade>;
export type Result = ResultInput & {
  /** Director only. Captured when the player submitted this board. */
  recorderName?: string;
  split?: { ns: ResultInput & { nsScore: number }; ew: ResultInput & { nsScore: number } };
  nsScore: number;
  /** A fixed raw score can coincide with the contract score after renumbering. */
  fixedScore?: true;
  updatedAt: string;
  status?: 'played' | 'cancelled' | 'adjusted';
  adjusted?: AdjustedAward;
};
export type Audit = {
  at: string;
  action: string;
  reason: string;
  revision: number;
  detail?: string;
  boardNumberChanges?: BoardNumberChange[];
  replacements?: { matchIds: string[]; before: Board; after: number }[];
  changes?: { key: string; before: Result | null; after: Result | null }[];
};
export type SwissPublication = {
  round: number;
  sourceRound: number;
  sourceRevision: number;
  at: string;
  pairs: [string, string][];
  bye?: string;
  basis: { id: string; vpA: number | null; vpB: number | null }[];
  byeBasis: { round: number; participantId: string; vp: number }[];
  scores: { id: string; score: number; ready: boolean }[];
};
export type SwissConfig = { mode: 'current' | 'delayed'; publications: SwissPublication[] };
const publicTimingSchema = z.enum(['manual', 'round', 'board']);
type PublicTiming = z.infer<typeof publicTimingSchema>;

// A positive amount is deducted from the total. A negative amount adds points.
export const penaltyAmountSchema = z.number().min(-10000).max(10000).multipleOf(0.01).refine(n => n !== 0);
export type Penalty = {
  id: string;
  round: number;
  amount: number;
  reason: string;
};

export type ClubSeat = {
  number: number;
  participantId: string;
  nameVersion: number;
  issueVersion: number;
};

export type ClubDeskMember = {
  id: string;
  name: string;
  tokenHash?: string;
  wantedMemberId?: string;
  lastNotice?: 'partner_matched';
  version: number;
  participantId?: string;
};

export type ClubOpenRegistration = {
  maxPairs: number;
  publicTokenHash: string;
  issueVersion: number;
  nextMemberSeq: number;
  members: ClubDeskMember[];
  nameVersions?: Record<string, number>;
};

export type BridgeEvent = {
  publicTiming?: { vp: PublicTiming; contract: PublicTiming; hands: PublicTiming };
  stageArchived?: boolean;
  // Set when a stage is attached to a competition.
  parentEventId?: string;
  stageName: string;
  stageOrder?: number;
  venueOverride?: string;
  competition?: CompetitionInfo;
  club?: {
    seats?: ClubSeat[];
    registrationClosed?: boolean;
    openRegistration?: ClubOpenRegistration;
    firstRoundPaired?: boolean;
    enabled: boolean;
    mode?: 'pair' | 'table';
    tokens: Record<string, string>;
    confirmations: Record<string, { at: string; forced: boolean; reviewVersion?: string; previousReviewVersion?: string }>;
    finalized: number[];
    /** Tables that remain public when another table reopens a previously settled KO round. */
    publishedAssignments?: string[];
  };
  id: string;
  /** Set when the event is assigned to an organizer. Absent until that migration. */
  organizerId?: string;
  name: string;
  kind: Kind;
  rankingMode?: 'single' | 'double';
  gameMode?: 'bridge' | 'minibridge' | 'chicago';
  chicago?: ChicagoRules;
  teamMethod?: 'imp' | 'bam';
  teamFormat?: 'league' | 'knockout' | 'jungle';
  jungle?: JungleState;
  bam?: { win: number; draw: number; loss: number };
  date: string;
  endDate?: string;
  venue: string;
  rounds: number;
  boardsPerRound: number;
  maxBoardNumber?: number;
  provisionalVp?: Record<string, { vp: [number, number] | null }>;
  awardPlaces?: number;
  awardPlacesNS?: number;
  awardPlacesEW?: number;
  audienceRefreshSeconds?: number;
  danmakuDefaultEnabled?: boolean;
  showScoreCandles?: boolean;
  awardDescription?: string;
  movementDescription?: string;
  movementImported?: boolean;
  teamMovement?: 'interleaved';
  byeVp?: number;
  swiss?: SwissConfig;
  knockout?: Bracket;
  currentRound?: number;
  /** Rounds with deleted results, retained for reads that omit the audit log. */
  clearedScoreRounds?: number[];
  roundPhase?: 'playing' | 'break';
  roundTimes?: Record<number, { startAt: string; endAt: string }>;
  status: 'live' | 'review' | 'finished';
  pairMethod?: PairMethod;
  /** Last full revision before the most recent pair scoring method change. */
  pairMethodChangedAfter?: number;
  neuberg?: boolean;
  adjustedSession?: boolean;
  trim?: Trim;
  penalties?: Record<string, Penalty[]>;
  demo: boolean;
  participants: Participant[];
  boards: Board[];
  assignments: Assignment[];
  results: Record<string, Result>;
  audit: Audit[];
  revision: number;
  updatedAt: string;
};
export const bamSchema = z
  .object({
    win: z.number().min(0).max(10000).multipleOf(0.01),
    draw: z.number().min(0).max(10000).multipleOf(0.01),
    loss: z.number().min(0).max(10000).multipleOf(0.01),
  })
  .strict();
export function seatCountProblem(count: number, chicago: boolean, double: boolean) {
  const min = chicago ? 2 : double ? 6 : 4;
  return Number.isInteger(count) && count >= min && count <= 80 ? null : `請填 ${min} 到 80 對`;
}

const maxPairs = z.number().int().positive().max(80);
export const createSchema = z
  .object({
    name: z.string().trim().min(2).max(80),
    kind: z.enum(['teams', 'pairs']),
    seatCount: z.number().optional(),
    clubOpenRegistrationMaxPairs: maxPairs.optional(),
    jungleOpenRegistration: z.literal(true).optional(),
    gameMode: z.enum(['bridge', 'minibridge', 'chicago']).optional(),
    chicago: chicagoSchema.optional(),
    teamMethod: z.enum(['imp', 'bam']).optional(),
    teamFormat: z.enum(['league', 'knockout', 'jungle']).optional(),
    jungle: jungleSettings.optional(),
    bam: bamSchema.optional(),
    rankingMode: z.enum(['single', 'double']).optional(),
    movementPlan: z
      .enum(['double-mitchell', 'double-mitchell-relay', 'double-barometer'])
      .optional(),
    pairMethod: z.enum(['mp', 'crossimp', 'butler']).optional(),
    neuberg: z.boolean().optional(),
    adjustedSession: z.boolean().optional(),
    trim: z.enum(['none', 'one', 'ten-percent']).optional(),
    date: dateSchema,
    endDate: dateSchema.optional(),
    venue: z.string().trim().max(80),
    venueOverride: z.string().trim().max(80).optional(),
    names: z.array(z.string().trim().min(1).max(60)).max(MAX_KNOCKOUT_TEAMS),
    rounds: z.number().int().min(1).max(MAX_PLAYER_BOARDS).optional(),
    boardsPerRound: z.number().int().min(1).max(16).optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.jungleOpenRegistration && (v.kind !== 'teams' || v.teamFormat !== 'jungle'))
      ctx.addIssue({ code: 'custom', message: '共用 QR 自助登錄僅適用叢林盃' });
    if (v.clubOpenRegistrationMaxPairs !== undefined &&
        (v.kind !== 'pairs' || v.seatCount !== undefined || v.names.length || v.rounds || v.boardsPerRound || v.movementPlan))
      ctx.addIssue({ code: 'custom', path: ['clubOpenRegistrationMaxPairs'], message: '請在未設定位子的空白雙人賽段啟用自由報名' });
    if (v.seatCount !== undefined) {
      const problem = v.kind !== 'pairs' || v.names.length || v.rounds || v.boardsPerRound || v.movementPlan
        ? '請在空白雙人賽段設定位子數'
        : seatCountProblem(v.seatCount, v.gameMode === 'chicago', v.rankingMode === 'double');
      if (problem) ctx.addIssue({ code: 'custom', path: ['seatCount'], message: problem });
    }
    if (v.teamFormat === 'jungle') {
      if (v.names.length || v.rounds || v.boardsPerRound || v.bam || v.teamMethod === 'imp' || v.gameMode === 'minibridge')
        ctx.addIssue({ code: 'custom', message: '叢林盃使用獨立設定，請於後台分隊' });
    } else if (v.jungle) ctx.addIssue({ code: 'custom', message: '僅叢林盃適用' });
    if (v.gameMode === 'chicago') {
      if (v.kind !== 'pairs' || v.rankingMode === 'double' || v.movementPlan || v.rounds || v.boardsPerRound ||
          v.pairMethod || v.neuberg !== undefined || v.trim || v.adjustedSession !== undefined)
        ctx.addIssue({ code: 'custom', message: '芝加哥限俱樂部雙人賽，請使用芝加哥計分與圈次設定' });
    } else if (v.chicago) ctx.addIssue({ code: 'custom', message: '芝加哥設定僅適用芝加哥賽段' });
    if (v.teamFormat && v.kind !== 'teams') ctx.addIssue({ code: 'custom', message: '隊制賽制不適用雙人賽' });
    if (v.teamFormat === 'knockout' && (v.kind !== 'teams' || v.teamMethod === 'bam' || v.names.length === 1))
      ctx.addIssue({ code: 'custom', message: '純 IMP 淘汰賽需至少兩隊，且使用 IMP 計分' });
    if (v.kind !== 'teams' && (v.teamMethod || v.bam))
      ctx.addIssue({ code: 'custom', message: 'BAM 計分僅適用隊制賽' });
    if (v.bam && v.teamMethod !== 'bam')
      ctx.addIssue({ code: 'custom', message: '請選擇 Board-A-Match 計分' });
    if (v.adjustedSession !== undefined && v.kind !== 'pairs')
      ctx.addIssue({ code: 'custom', path: ['adjustedSession'], message: '調整分的賽段成績修正僅適用雙人賽' });
    if (v.neuberg && (v.kind !== 'pairs' || (v.pairMethod ?? 'mp') !== 'mp'))
      ctx.addIssue({ code: 'custom', path: ['neuberg'], message: 'Neuberg 僅適用雙人賽 MP 計分' });
    if (v.rankingMode && (v.kind !== 'pairs' || v.movementPlan || v.rounds))
      ctx.addIssue({
        code: 'custom',
        message: '排名方式僅用於先建立雙人賽名單，賽程請於建立後設定',
      });
    if (v.rankingMode === 'double' && v.names.length > 0 && (v.names.length < 6 || v.names.length % 2))
      ctx.addIssue({ code: 'custom', message: 'Double Winner 需 NS/EW 各 3–40 組完整搭檔' });
    if (v.endDate && v.endDate < v.date)
      ctx.addIssue({ code: 'custom', path: ['endDate'], message: '結束日期不可早於開始日期' });
    if (v.teamFormat === 'knockout' && (v.rounds || v.boardsPerRound))
      ctx.addIssue({ code: 'custom', message: '請在淘汰賽對戰表設定各輪分節' });
    if (v.kind === 'pairs' && v.names.length > 80)
      ctx.addIssue({ code: 'custom', message: '雙人賽最多 80 對' });
    if (v.kind === 'teams' && ((v.teamFormat !== 'knockout' && v.names.length > 32) || v.movementPlan))
      ctx.addIssue({ code: 'custom', message: '隊制賽最多 32 隊，不適用雙冠軍編排' });
    const boardError = playerBoardError(v.rounds ?? 0, v.boardsPerRound ?? 0);
    if (boardError) ctx.addIssue({ code: 'custom', message: boardError });
    if (v.rounds && !v.boardsPerRound)
      ctx.addIssue({ code: 'custom', message: '設定圈數時請同時指定每圈牌數' });
    if (
      v.movementPlan &&
      (v.names.length < 6 ||
        v.names.length % 2 ||
        (v.movementPlan === 'double-mitchell-relay' && v.names.length % 4))
    )
      ctx.addIssue({ code: 'custom', message: '雙冠軍需 3–40 桌完整搭檔，共牌/中繼僅適用偶數桌' });
    if (new Set(v.names).size !== v.names.length)
      ctx.addIssue({ code: 'custom', message: '名稱不可重複' });
    if (v.names.length === 0 && (v.rounds || v.movementPlan)) ctx.addIssue({code:'custom', message:'請先設定名單，再安排賽程'});
    if (v.kind === 'teams' && v.names.length === 1) ctx.addIssue({code:'custom', message:'隊制賽至少兩隊'});
    if (v.gameMode === 'chicago' && v.names.length === 1) ctx.addIssue({ code: 'custom', message: '芝加哥至少兩對' });
    if (v.kind === 'pairs' && v.gameMode !== 'chicago' && v.names.length > 0 && v.names.length < 4)
      ctx.addIssue({ code: 'custom', message: '雙人賽至少四對' });
  });
const publishGroupsSchema = z.array(z.number().int().positive()).max(MAX_PLAYER_BOARDS * MAX_KNOCKOUT_TEAMS);
const reviewPublicationSchema = z.union([
  z.literal('prompt'),
  z.object({ publishGroups: publishGroupsSchema }).strict(),
]);
export const reviewPublicationRequestSchema = z.looseObject({
  reviewPublication: reviewPublicationSchema.optional(),
});
export type ReviewPublication = z.infer<typeof reviewPublicationSchema>;

export const seatingSubmission = z.strictObject({
  requestId: z.string().uuid(),
  round: z.number().int().positive(),
  assignmentId: z.string().min(1).max(100),
  revision: z.number().int().nonnegative(),
  recorderSeat: z.enum(seats).optional(),
  seating: z.union([
    z.strictObject({ swap: z.boolean() }),
    z.strictObject({ swapped: z.strictObject({ ns: z.boolean(), ew: z.boolean() }) }),
    z.strictObject({ players: z.record(z.enum(seats), z.number().int().nonnegative().nullable()) }),
  ]),
});
export type SeatingSubmission = z.infer<typeof seatingSubmission>;

// Use the position in the sorted roster so a name swap during offline play
// does not change the recorder or require storing names on the device.
export const scoreRecorder = z.strictObject({
  seat: z.enum(seats),
  sortedIndex: z.number().int().nonnegative().nullable(),
});
export type ScoreRecorder = z.infer<typeof scoreRecorder>;

const seatNameFields = z.tuple([z.string().trim(), z.string().trim()]);
export const registrationSubmission = z.strictObject({
  requestId: z.string().uuid(),
  nameVersion: z.number().int().nonnegative(),
  names: seatNameFields,
});

const stageCommand = {
  requestId: z.string().uuid(),
  revision: z.number().int().positive(),
  reason: z.string().trim().min(2).max(200),
};

export const maxBoardNumberSchema = z.number().int().min(0);
const confirmBoardNumber = z.strictObject({
  revision: stageCommand.revision,
  maxBoardNumber: maxBoardNumberSchema,
}).optional();

const memberId = z.string().regex(/^m[1-9]\d*$/);
const memberVersion = z.number().int().positive().optional();
const singleName = z.string().trim().min(1).max(56);
export const playerRegistrationSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('register-single'), name: singleName }),
  z.strictObject({ action: z.literal('register-pair'), names: seatNameFields }),
  z.strictObject({ action: z.literal('pick'), wantedMemberId: memberId, version: memberVersion }),
  z.strictObject({ action: z.literal('cancel-pick'), version: memberVersion }),
  z.strictObject({ action: z.literal('rename-single'), name: singleName, version: memberVersion }),
  z.strictObject({ action: z.literal('withdraw-single'), version: memberVersion }),
  z.strictObject({ action: z.literal('rename-pair'), names: seatNameFields,
    nameVersion: registrationSubmission.shape.nameVersion }),
  z.strictObject({ action: z.literal('withdraw-pair') }),
]);
export const registrationControls = [
  z.strictObject({ action: z.literal('club-registration'), registrationClosed: z.boolean() }),
  z.strictObject({ action: z.literal('registration-limit'), maxPairs }),
  z.strictObject({ action: z.literal('desk-add'), name: singleName }),
  z.strictObject({ action: z.literal('desk-rename'), memberId, name: singleName }),
  z.strictObject({ action: z.literal('desk-remove'), memberId }),
  z.strictObject({ action: z.literal('remove-pair'), pair: z.string().min(1) }),
  z.strictObject({ action: z.literal('revoke-pair'), pair: z.string().min(1) }),
] as const;
export const registrationIssues = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('issue-registration'), maxPairs: maxPairs.optional() }),
  z.strictObject({ action: z.literal('desk-pair'), memberIds: z.tuple([memberId, memberId]) }),
  z.strictObject({ action: z.literal('register-pair'), names: seatNameFields }),
]);

// Only the dedicated routes can attach credentials. Never accept hashes via PATCH.
type RegistrationCommand = { requestId: string; revision: number; reason: string } & (
  | { action: 'club-issue'; input: z.infer<typeof registrationIssues>; tokenHash: string }
  | { action: 'club-signup'; input: z.infer<typeof playerRegistrationSchema> | JungleSignup;
      tokenHash: string; cookieHash?: string; newTokenHash?: string }
);

export const mutationSchema = z.discriminatedUnion('action', [
  z.strictObject({
    ...stageCommand, action: z.literal('club-seats-setup'), seatCount: z.number(),
    rankingMode: z.enum(['single', 'double']).optional(),
  }),
  ...registrationControls.map(schema => schema.extend(stageCommand)),
  z.strictObject({
    ...stageCommand, action: z.literal('club-seat-fill'),
    participantId: z.string().min(1), names: seatNameFields,
  }),
  z.strictObject({
    ...stageCommand, action: z.literal('issue-seats'),
    cards: z.array(z.strictObject({
      participantId: z.string().min(1), tokenHash: z.string().regex(/^[a-f0-9]{64}$/),
    })).min(1).max(80),
  }),
  registrationSubmission.extend({
    action: z.literal('club-register'),
    reason: stageCommand.reason,
    revision: z.number().int().nonnegative(),
    tokenHash: z.string().regex(/^[a-f0-9]{64}$/),
  }),
  z.strictObject({ ...stageCommand, action: z.literal('chicago-config'), chicago: chicagoSchema }),
  z.strictObject({ ...stageCommand, action: z.literal('chicago-next') }),
  z.object({
    action: z.literal('adjusted-score'),
    revision: z.number().int().min(1),
    requestId: z.string().uuid(),
    reason: z.string().trim().min(2).max(200),
    assignmentId: z.string().min(1).max(100),
    board: z.number().int().min(1),
    award: z.object({ ns: z.enum(adjustedGrades), ew: z.enum(adjustedGrades) }).strict().nullable(),
  }).strict(),
  ...knockoutCommands,
 z.object({action:z.literal('participants-setup'),revision:z.number().int().min(1),requestId:z.string().uuid(),reason:z.string().trim().min(2).max(200),names:z.array(z.string().trim().min(1).max(60)).max(MAX_KNOCKOUT_TEAMS),rankingMode:z.enum(['single','double']).optional()}).strict(),
  z
    .object({
      action: z.literal('pair-name'),
      revision: z.number().int().min(1),
      requestId: z.string().uuid(),
      reason: z.string().trim().min(2).max(200),
      participantId: z.string().min(1).max(100),
      name: z.string().trim().min(1).max(60),
    })
    .strict(),
  z
    .object({
      action: z.literal('swiss-config'),
      revision: z.number().int().min(1),
      requestId: z.string().uuid(),
      reason: z.string().trim().min(2).max(200),
      mode: z.enum(['current', 'delayed']),
      rounds: z.number().int().min(1).max(MAX_PLAYER_BOARDS),
      boardsPerRound: z.number().int().min(1).max(16),
      byeVp: z.number().min(0).max(160000).multipleOf(0.01),
    })
    .strict(),
  z
    .object({
      action: z.literal('swiss-publish'),
      revision: z.number().int().min(1),
      requestId: z.string().uuid(),
      reason: z.string().trim().min(2).max(200),
      round: z.number().int().min(1).max(MAX_PLAYER_BOARDS),
      partial: z.boolean(),
    })
    .strict(),

  z
    .object({
      action: z.literal('team-setup-import'),
      revision: z.number().int().min(1),
      requestId: z.string().uuid(),
      reason: z.string().trim().max(200).optional().transform(value => value || '匯入賽前設定'),
      csv: z.string().min(1).max(200000),
      confirmBoardNumber,
    })
    .strict(),
  z
    .object({
      action: z.literal('rosters-import'),
      revision: z.number().int().min(1),
      requestId: z.string().uuid(),
      reason: z
        .string()
        .trim()
        .max(200)
        .optional()
        .transform((value) => value || '匯入隊伍賽員名單'),
      csv: z.string().min(1).max(200000),
    })
    .strict(),
  z
    .object({
      action: z.literal('lineups-import'),
      revision: z.number().int().min(1),
      requestId: z.string().uuid(),
      reason: z
        .string()
        .trim()
        .max(200)
        .optional()
        .transform((value) => value || '匯入入座名單'),
      confirmAdditions: z.boolean().optional(),
      csv: z.string().min(1).max(200000),
    })
    .strict(),
  z
    .object({
      action: z.literal('stage-archive'),
      revision: z.number().int().min(1),
      requestId: z.string().uuid(),
      reason: z.string().trim().min(2).max(200),
      archived: z.boolean(),
    })
    .strict(),
  z
    .object({
      action: z.literal('results-import'),
      revision: z.number().int().min(1),
      requestId: z.string().uuid(),
      reason: z
        .string()
        .trim()
        .max(200)
        .optional()
        .transform((value) => value || '匯入成績'),
      confirmOverwrite: z.string().length(64).optional(),
      csv: z.string().min(1).max(200000),
    })
    .strict(),
  z
    .object({
      action: z.literal('round-times-import'),
      revision: z.number().int().min(1),
      requestId: z.string().uuid(),
      reason: z
        .string()
        .trim()
        .max(200)
        .optional()
        .transform((value) => value || '匯入圈次時間'),
      csv: z.string().min(1).max(200000),
    })
    .strict(),
  z
    .object({
      action: z.literal('movement-plan'),
      revision: z.number().int().min(1),
      requestId: z.string().uuid(),
      reason: z.string().trim().min(2).max(200),
      plan: z.string().min(1).max(80),
      pairMovement: z
        .object({
          groupOrder: z
            .array(z.number().int().min(1).max(MAX_PLAYER_BOARDS))
            .min(1)
            .max(MAX_PLAYER_BOARDS)
            .optional(),
          barometer: z.boolean().optional(),
          phantom: z.number().int().min(1).max(80).optional(),
          pairOrder: z.array(z.string().min(1).max(80)).min(3).max(80).optional(),
        })
        .strict()
        .optional(),
      arrowSwitchRound: z.number().int().min(0).max(MAX_PLAYER_BOARDS).optional(),
      interleavedGroups: z
        .array(
          z
            .array(z.array(z.string().min(1).max(80)).min(3).max(5))
            .min(1)
            .max(10),
        )
        .min(1)
        .max(MAX_PLAYER_BOARDS / 2)
        .optional(),
      byeVp: z.number().min(0).max(160000).multipleOf(0.01).optional(),
      rounds: z.number().int().min(1).max(MAX_PLAYER_BOARDS).optional(),
      boardsPerRound: z.number().int().min(1).max(16).optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal('team-roster'),
      revision: z.number().int(),
      requestId: z.string().uuid(),
      reason: z.string().min(2).max(200),
      participantId: z.string(),
      players: z.array(z.string().trim().min(1).max(80)).max(30),
      captain: z.string().trim().max(80),
    })
    .strict(),
  z
    .object({
      action: z.literal('table-lineup'),
      revision: z.number().int(),
      requestId: z.string().uuid(),
      reason: z.string().min(2).max(200),
      assignmentId: z.string(),
      playerNames: z
        .object({
          N: z.string().trim().max(80),
          E: z.string().trim().max(80),
          S: z.string().trim().max(80),
          W: z.string().trim().max(80),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      action: z.literal('club-config'),
      revision: z.number().int(),
      requestId: z.string().uuid(),
      reason: z.string().min(2).max(200),
      enabled: z.boolean(),
      mode: z.enum(['pair', 'table']).optional(),
      deviceKey: z.string().max(300).optional(),
      participantId: z.string().optional(),
      tokenHash: z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .optional(),
    })
    .strict(),
  seatingSubmission.extend({
    action: z.literal('club-seat'),
    reason: z.string().min(2).max(200),
    tokenHash: z.string().regex(/^[a-f0-9]{64}$/),
  }),
  z
    .object({
      action: z.literal('club-play'),
      revision: z.number().int(),
      requestId: z.string().uuid(),
      reason: z.string().min(2).max(200),
      tokenHash: z.string().regex(/^[a-f0-9]{64}$/),
      round: z.number().int().min(1),
      confirm: z.boolean(),
      reviewVersion: z.string().max(32000).optional(),
      recorder: scoreRecorder.optional(),
      result: resultSchema.optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal('club-complete-table'),
      revision: z.number().int(),
      requestId: z.string().uuid(),
      reason: z.string().min(2).max(200),
      assignmentId: z.string().min(1),
      round: z.number().int().min(1),
    })
    .strict(),
  z
    .object({
      action: z.literal('club-finalize'),
      revision: z.number().int(),
      requestId: z.string().uuid(),
      reason: z.string().min(2).max(200),
      round: z.number().int().min(1),
      force: z.boolean(),
    })
    .strict(),
  z
    .object({
      action: z.literal('round-control'),
      revision: z.number().int().min(1),
      requestId: z.string().uuid(),
      reason: z.string().trim().min(2).max(200),
      round: z.number().int().min(0).max(MAX_PLAYER_BOARDS),
      phase: z.enum(['playing', 'break']),
      publishGroups: publishGroupsSchema.optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal('round-timing'),
      revision: z.number().int().min(1),
      requestId: z.string().uuid(),
      reason: z.string().trim().min(2).max(200),
      round: z.number().int().min(1).max(MAX_PLAYER_BOARDS),
      startAt: z.string().datetime({ offset: true }).nullable(),
      endAt: z.string().datetime({ offset: true }).nullable(),
    })
    .strict(),
  z
    .object({
      action: z.literal('board-publication'),
      revision: z.number().int().min(1),
      requestId: z.string().uuid(),
      reason: z.string().trim().min(2).max(200),
      board: z.number().int().min(1),
      published: z.boolean(),
      item: z.enum(['vp', 'contract', 'hands']).optional(),
      confirmEarly: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal('review-publication'),
      revision: z.number().int().min(1),
      requestId: z.string().uuid(),
      reason: z.string().trim().min(2).max(200),
      publishGroups: publishGroupsSchema.min(1),
    })
    .strict(),
  z
    .object({
      action: z.literal('public-timing'),
      revision: z.number().int().min(1),
      requestId: z.string().uuid(),
      reason: z.string().trim().min(2).max(200),
      vp: publicTimingSchema,
      contract: publicTimingSchema,
      hands: publicTimingSchema,
    })
    .strict(),
  z
    .object({
      action: z.literal('split-contract'),
      revision: z.number().int().min(1),
      requestId: z.string().uuid(),
      reason: z.string().trim().min(2).max(200),
      assignmentId: z.string().min(1).max(100),
      board: z.number().int().min(1),
      contracts: z.object({ ns: resultSchema, ew: resultSchema }).strict().nullable(),
    })
    .strict(),
  z
    .object({
      action: z.literal('clear-result'),
      revision: z.number().int().min(1),
      requestId: z.string().uuid(),
      reason: z
        .string()
        .trim()
        .max(200)
        .optional()
        .transform((value) => value || '清除此副成績'),
      assignmentId: z.string().min(1).max(100),
      board: z.number().int().min(1),
    })
    .strict(),
  z
    .object({
      action: z.literal('ruling'),
      revision: z.number().int().min(1),
      requestId: z.string().uuid(),
      reason: z
        .string()
        .trim()
        .max(200)
        .optional()
        .transform((value) => value || '取消/恢復成績'),
      assignmentId: z.string().min(1).max(100),
      board: z.number().int().min(1),
      cancelled: z.boolean(),
      result: resultSchema.optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal('penalty'),
      pairMethod: z.enum(['mp', 'crossimp', 'butler']).optional(),
      revision: z.number().int().min(1),
      requestId: z.string().uuid(),
      reason: z.string().trim().min(2).max(200),
      participantId: z.string().min(1).max(100),
      round: z.number().int().positive(),
      amount: penaltyAmountSchema,
    })
    .strict(),
  z
    .object({
      action: z.literal('revoke-penalty'),
      pairMethod: z.enum(['mp', 'crossimp', 'butler']).optional(),
      revision: z.number().int().min(1),
      requestId: z.string().uuid(),
      reason: z.string().trim().min(2).max(200),
      participantId: z.string().min(1).max(100),
      penaltyId: z.string().min(1).max(120),
    })
    .strict(),
  z
    .object({
      action: z.literal('results'),
      revision: z.number().int().min(1),
      requestId: z.string().uuid(),
      reason: z
        .string()
        .trim()
        .max(200)
        .optional()
        .transform((value) => value || '輸入/更正成績'),
      results: z.array(resultSchema).min(1).max(2000),
    })
    .strict(),
  z
    .object({
      action: z.literal('settings'),
      revision: z.number().int().min(1),
      requestId: z.string().uuid(),
      reason: z.string().trim().min(2).max(200),
      status: z.enum(['live', 'review', 'finished']),
      teamMethod: z.enum(['imp', 'bam']).optional(),
      bam: bamSchema.optional(),
      pairMethod: z.enum(['mp', 'crossimp', 'butler']).optional(),
      neuberg: z.boolean().optional(),
      adjustedSession: z.boolean().optional(),
      trim: z.enum(['none', 'one', 'ten-percent']).optional(),
      maxBoardNumber: maxBoardNumberSchema.optional(),
      confirmBoardNumber,
      removeProvisionalVp: z.string().min(1).max(100).optional(),
      awardPlacesNS: z.number().int().min(0).max(32).optional(),
      awardPlacesEW: z.number().int().min(0).max(32).optional(),
      awardPlaces: z.number().int().min(0).max(32).optional(),
      audienceRefreshSeconds: z.number().int().min(15).max(120).optional(),
      danmakuDefaultEnabled: z.boolean().optional(),
      showScoreCandles: z.boolean().optional(),
      awardDescription: z.string().trim().max(2000).optional(),
      movementDescription: z.string().trim().max(4000).optional(),
      date: dateSchema.optional(),
      endDate: dateSchema.nullable().optional(),
      stageName: z.string().trim().min(1).max(80).optional(),
      venueOverride: z.string().trim().max(80).nullable().optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal('pbn'),
      revision: z.number().int().min(1),
      requestId: z.string().uuid(),
      reason: z
        .string()
        .trim()
        .max(200)
        .optional()
        .transform((value) => value || '匯入牌型'),
      dealSetId: z.string().min(1).max(80).optional(),
      pbn: z.string().min(1).max(200000),
      confirmNonstandard: z.boolean().optional(),
      confirmOverwrite: z.boolean().optional(),
      confirmShared: z.boolean().optional(),
      confirmScored: z.boolean().optional(),
      scoredConfirmation: z.string().length(64).optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal('movement'),
      revision: z.number().int().min(1),
      requestId: z.string().uuid(),
      reason: z
        .string()
        .trim()
        .max(200)
        .optional()
        .transform((value) => value || '匯入賽程編排'),
      csv: z.string().min(1).max(200000),
    })
    .strict(),
]);
// Server-only, after checking the tablet and its current assignment. Never accepted in JSON.
export type TabletGrant = { hash: string; lease: string; key: string; label: string; size: number };
export type Mutation = (z.infer<typeof mutationSchema> | JungleCommand | RegistrationCommand) & { tablet?: TabletGrant };
export type InteractiveMutation = Mutation & { reviewPublication?: ReviewPublication };
export type StoredEvent = { event: BridgeEvent; requests: string[]; projection: Projection };
export type Standing = {
  /** Chicago only. Missing rounds are still awaiting publication. */
  roundDeltas?: Record<number, number>;
  group?: 'NS' | 'EW';
  id: string;
  name: string;
  players: string;
  rank: number;
  score: number | null;
  secondary: number | null;
  played: number;
  total: number;
  penalty?: number;
  provisional?: true;
};
export type MatchScore = {
  id: string;
  round: number;
  a: string;
  b: string;
  bamBoards?: Record<number, [number, number]>;
  bamA?: number | null;
  bamB?: number | null;
  impsA: number;
  impsB: number;
  marginA: number;
  marginB: number;
  // Public IMPs used for the displayed VP, even when contracts are hidden.
  boardImps?: Record<number, [number, number]>;
  runningImps?: [number, number];
  split: boolean;
  // Present when split: compared IMPs without the uneven boards, and what those boards gave each side.
  ruling?: { imps: [number, number]; awards: [number, number] };
  // Public snapshots only: VP appears as boards come in, without waiting for a release.
  vpLive?: true;
  // Public match status, independent of score publication.
  confirmed?: true;
  hasComparedScore?: true;
  completed: number;
  total: number;
  provisional?: true;
  vpA: number | null;
  vpB: number | null;
};
export type PairScore = {
  ns: number | null;
  ew: number | null;
  top: number;
  provisional: boolean;
  datum?: number;
  cancelled?: boolean;
};
export type Projection = {
  byes?: { round: number; participantId: string; vp: number | null; awarded: boolean }[];
  standings: Standing[];
  matches: MatchScore[];
  pairScores: Record<string, PairScore>;
  received: number;
  expected: number;
};
export type PublicEvent = Omit<BridgeEvent, 'jungle' | 'audit' | 'clearedScoreRounds' | 'club' | 'boards' | 'publicTiming' | 'penalties'> & {
  jungleCup?: ReturnType<typeof import('./read-models/jungle').publicJungle>;
  chicagoTables?: import('./chicago-history').ChicagoTable[];
  hasStarted?: boolean;
  // Rounds with activity beyond the current collection round.
  additionalStartedRounds?: number[];
  penalties?: Record<string, (Pick<Penalty, 'round' | 'amount'> & { reason?: string })[]>;
  clubEnabled?: boolean;
  // Boards with a stored result, keyed by assignment. Includes unconfirmed club
  // entries. Values are counts only; contracts stay in `results`.
  enteredBoards?: Record<string, number>;
  // A receipt per scheduled cell, independent of contract publication.
  hasResult?: Record<string, true>;
  // Those stored boards totaled per participant, using the standings 完成 rule.
  // Counts only. Ranking and scores stay on the published projection.
  receivedByParticipant?: Record<string, number>;
  resultCounts?: import('./result-status').ResultCounts;
  collectionProgress?: ReturnType<typeof import('./round-progress').roundProgress>;
  boards: (Omit<Board, 'deal' | 'publishedContract' | 'publishedVp'> & { deal?: Board['deal'] })[];
  projection: Projection;
};
export const resultKey = (assignment: string, board: number) => `${assignment}:${board}`;
