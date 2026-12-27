import { z } from 'zod';
import { playerBoardError } from './schedule-limits';

export const chicagoScoringDefaults = {
  initialBankroll: 10000,
  maxUnitsPerBoard: 15,
  debtFloor: -7500,
} as const;

export const chicagoFields = {
  initialBankroll: {
    label: '初始資產',
    min: 0,
    max: 100000000,
    step: 1,
    value: chicagoScoringDefaults.initialBankroll,
  },
  baseDivisor: { label: '底注除數', min: 0.01, max: 1000000, step: 'any', value: 40 },
  minBet: { label: '最小賭注', min: 1, max: 1000000, step: 1, value: 50 },
  oneNegativeBase: { label: '單方負分底注', min: 0, max: 1000000, step: 1, value: 50 },
  // The largest possible swing before the cap is 24 IMP plus 20 HCP.
  maxUnitsPerBoard: {
    label: '單副單位上限',
    min: 1,
    max: 44,
    step: 1,
    value: chicagoScoringDefaults.maxUnitsPerBoard,
  },
  debtFloor: {
    label: '負債地板',
    min: -100000000,
    max: 0,
    step: 1,
    value: chicagoScoringDefaults.debtFloor,
  },
  totalRounds: { label: '圈數', min: 1, max: 64, step: 1, value: 6 },
  boardsPerRound: { label: '每圈副數', min: 1, max: 32, step: 1, value: 4 },
} as const;

function field(key: keyof typeof chicagoFields) {
  const { label, min, max, step, value } = chicagoFields[key];
  const message = `${label}須為 ${min} 到 ${max} 的${step === 1 ? '整數' : '數值'}`;
  const number = z.number(message).min(min, message).max(max, message);
  return (step === 1 ? number.int(message) : number).default(value);
}

export const chicagoSchema = z
  .strictObject({
    initialBankroll: field('initialBankroll'),
    baseDivisor: field('baseDivisor'),
    minBet: field('minBet'),
    oneNegativeBase: field('oneNegativeBase'),
    maxUnitsPerBoard: field('maxUnitsPerBoard'),
    debtFloor: field('debtFloor'),
    totalRounds: field('totalRounds'),
    boardsPerRound: field('boardsPerRound'),
    liveStandings: z.boolean('即時更新排行榜須為開或關').default(false),
  })
  .superRefine(({ totalRounds, boardsPerRound }, ctx) => {
    const message = playerBoardError(totalRounds, boardsPerRound);
    if (message) ctx.addIssue({ code: 'custom', message });
  });

export type ChicagoConfig = z.infer<typeof chicagoSchema>;
// Stored stages paired before these limits existed have neither field.
type Limits = Pick<ChicagoConfig, 'maxUnitsPerBoard' | 'debtFloor'>;
export type ChicagoRules = Omit<ChicagoConfig, 'totalRounds' | 'boardsPerRound' | keyof Limits> &
  Partial<Limits>;
