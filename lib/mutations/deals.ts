import { createHash } from 'node:crypto';
import { unfinishedHands } from '../board-in-play';
import { publicationGroups } from '../board-publication-ready';
import { boardRange } from '../board-groups';
import { boardPublicationFlag, teamBoardPublication } from '../board-publication';
import { DomainError } from '../domain-error';
import { dealKey } from '../deal-identity';
import { planPbnImport } from '../pbn-import';
import type { Mutation } from '../model';
import type { MutationContext } from './context';

export class PbnConfirmationRequired extends DomainError {
  constructor(public preview: { revision: number; scoredBoards: number[]; scoredConfirmation: string }) {
    super(`${boardRange(preview.scoredBoards)} 已有成績，確定更換牌型？`, 409, 'pbn-scored-confirmation-required');
  }
}

export function applyDealsCommand(
  context: MutationContext,
  command: Extract<Mutation, { action: 'board-publication' | 'public-timing' | 'pbn' }>,
) {
  const { event: e } = context;
  let detail: string | undefined;
  if (command.action === 'public-timing') {
    if (e.kind !== 'teams') throw new DomainError('只有隊制賽可設定公開時機');
    const { vp, contract, hands } = command;
    e.publicTiming = { vp, contract, hands };
    return;
  }
  if (command.action === 'board-publication') {
    const item = command.item ?? 'hands';
    const flag = boardPublicationFlag[item];
    const b = e.boards.find((b) => b.number === command.board);
    if (!b) throw new DomainError('找不到牌號');
    const group = publicationGroups(e).find((group) =>
      group.some((board) => board.number === b.number),
    )!;
    const publication = e.kind === 'teams' ? teamBoardPublication(e) : undefined;
    const targets = publication ? publication.flagGroups(group, item).find(part => part.includes(b)) : group;
    if (!targets) throw new DomainError('此牌號依設定自動公開，請先切換為手動公開。');
    if (e.jungle && command.published && targets.some(board => !publication?.eligible(board.number, item)))
      throw new DomainError('牌組內所有圈次結算後才能公開牌型。');
    const ready = !publication || publication.eligible(b.number, item);
    const manualHands = item === 'hands' && (!publication || publication.timing.hands === 'manual');
    const waiting = command.published && manualHands ? unfinishedHands(e) : undefined;
    const early = targets.filter(board => waiting?.has(board.number));
    if (early.length && !command.confirmEarly)
      throw new DomainError('還有牌沒打完，現在公開牌型會洩題，請先確認。');
    if (command.published && !ready && !early.length)
      throw new DomainError('尚未符合自動公開條件，請先切換為手動公開。');
    const previous = !targets.some(board => board[flag]) ? '隱藏'
      : !ready ? '待公開' : targets.every(board => board[flag]) ? '公開' : '部分公開';
    detail = `${targets.map((board) => `B${board.number}`).join('、')}: ${previous} → ${command.published ? '公開' : '隱藏'}`;
    for (const target of targets) {
      target[flag] = command.published;
      if (item === 'hands') delete target.publishedEarly;
    }
    for (const board of early) board.publishedEarly = true;
  } else if (command.action === 'pbn') {
    let preview;
    try {
      preview = planPbnImport(command.pbn, e, command.dealSetId);
    } catch (error) {
      throw new DomainError((error as Error).message);
    }
    const {
      added, replaced, unchanged, changes, conflicts, mismatches, nonstandardFields,
      scoredBoards, unscoredReplacements,
    } = preview;
    if (conflicts.length) throw new DomainError(conflicts.join('；'));
    if (e.knockout) {
      const retired = new Set(e.audit.flatMap(a => a.replacements?.map(r => dealKey(r.before.deal)) ?? []));
      if ([...changes.values()].some(b => retired.has(dealKey(b.deal))))
        throw new DomainError('已因洩題換下的牌型不可再次匯入');
    }
    if (unscoredReplacements.length && command.confirmOverwrite !== true)
      throw new DomainError(`請先確認替換已匯入的牌號：${boardRange(unscoredReplacements)}`);
    if (preview.sharedChanges.length && !command.confirmShared)
      throw new DomainError('請另行確認共用牌會同步變更：' + preview.sharedChanges.join('、'));
    if (mismatches.length) {
      const list = mismatches.join('；');
      if (command.confirmNonstandard !== true)
        throw new DomainError(`PBN ${nonstandardFields}與牌盒標準不符，僅特殊賽制可由裁判確認後匯入。${list}`);
      detail = `特殊賽制：裁判已確認採用 PBN 的非標準${nonstandardFields}。${list}`;
    }
    if (scoredBoards.length) {
      // A stage write also checks this full revision under the storage lock.
      // Bind consent to the file and set, even when the visible numbers match.
      const scoredConfirmation = createHash('sha256').update(JSON.stringify([
        e.id, e.revision, command.dealSetId, command.pbn, scoredBoards,
      ])).digest('hex');
      if (command.confirmScored !== true || command.scoredConfirmation !== scoredConfirmation)
        throw new PbnConfirmationRequired({ revision: e.revision, scoredBoards, scoredConfirmation });
    } else if (command.confirmScored || command.scoredConfirmation) {
      throw new DomainError('匯入內容已變更，請重新驗證並預覽。', 409);
    }
    // Merge into the existing slots, never reorder by file or regroup a subset.
    e.boards = e.boards.map(board => changes.get(board.number) ?? board);
    if (e.knockout || added.length !== e.boards.length || scoredBoards.length) {
      detail = [
        e.knockout && changes.size && `牌組 ${command.dealSetId} 匯入牌號：${boardRange([...added, ...replaced])}`,
        !e.knockout && added.length && `新增牌號：${boardRange(added)}`,
        unscoredReplacements.length && `裁判已確認替換牌號：${boardRange(unscoredReplacements)}`,
        scoredBoards.length && `裁判已確認更換牌型並保留成績：${boardRange(scoredBoards)}`,
        preview.sharedChanges.length && '確認同步變更共用牌：' + preview.sharedChanges.join('、'),
        unchanged.length && `保留相同牌號：${boardRange(unchanged)}`,
        detail,
      ].filter(Boolean).join('；');
    }
  }
  context.detail = detail;
}
