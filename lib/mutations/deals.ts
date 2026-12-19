import { boardGroups } from '../board-groups';
import { boardPublicationFlag, teamBoardPublication } from '../board-publication';
import { DomainError } from '../domain-error';
import { previewPbnImport } from '../imports';
import type { Mutation } from '../model';
import type { MutationContext } from './context';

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
    const group = boardGroups(e.boards, e.boardsPerRound).find((group) =>
      group.some((board) => board.number === b.number),
    )!;
    const publication = e.kind === 'teams' ? teamBoardPublication(e) : undefined;
    const controlled = publication && group.filter(board => publication.requiresFlag(board.number, item));
    const targets = controlled?.length ? controlled : group;
    const wasPublished = publication && controlled?.length
      ? targets.every(board => publication.isPublic(board, item)) : b[flag] === true;
    detail = `${targets.map((board) => `B${board.number}`).join('、')}: ${wasPublished ? '公開' : '隱藏'} → ${command.published ? '公開' : '隱藏'}`;
    for (const target of targets) target[flag] = command.published;
  } else if (command.action === 'pbn') {
    let preview;
    try {
      preview = previewPbnImport(command.pbn, e);
    } catch (error) {
      throw new DomainError((error as Error).message);
    }
    const { boards, mismatches, nonstandardFields } = preview;
    if (!e.knockout && Object.keys(e.results).length)
      throw new DomainError('已有成績時不可更換牌型與身價。請在收分前匯入。');
    if (mismatches.length) {
      const list = mismatches.join('；');
      if (command.confirmNonstandard !== true)
        throw new DomainError(`PBN ${nonstandardFields}與牌盒標準不符，僅特殊賽制可由裁判確認後匯入。${list}`);
      detail = `特殊賽制：裁判已確認採用 PBN 的非標準${nonstandardFields}。${list}`;
    }
    if (e.knockout) {
      if (boards.some((b) => !e.boards.some((old) => old.number === b.number)))
        throw new DomainError('PBN 包含尚未安排的牌號，請先追加加賽');
      if (boards.some((b) => Object.values(e.results).some((r) => r.board === b.number)))
        throw new DomainError('已收分牌號不可更換牌型與身價；請只匯入未打牌號');
      e.boards = e.boards.map((old) => {
        const board = boards.find((b) => b.number === old.number);
        return board ? { ...board, group: old.group ?? board.group,
          published: old.published === true,
          publishedContract: old.publishedContract,
          publishedVp: old.publishedVp,
        } : old;
      });
      context.detail = [
        `匯入未打牌號：${boards.map((board) => board.number).join(', ')}；保留已收分牌局`,
        detail,
      ].filter(Boolean).join('；');
      return;
    }
    if (
      boards.length !== e.boards.length ||
      boards.some((b) => !e.boards.some((x) => x.number === b.number))
    )
      throw new DomainError('PBN 需包含賽事所有牌號，且不得包含額外牌號。');
    const ordered = [...boards].sort((a, b) => a.number - b.number);
    const explicitGroups = new Set(boards.map((b) => b.group).filter(Boolean));
    let prefix = 'Auto';
    while ([...explicitGroups].some((group) => group!.startsWith(`${prefix}-`))) prefix += '_';
    e.boards = boards.map((b) => {
      const old = e.boards.find((old) => old.number === b.number)!;
      return {
        ...b,
        group:
          b.group ??
          `${prefix}-${Math.floor(ordered.findIndex((item) => item.number === b.number) / e.boardsPerRound) + 1}`,
        published: old.published === true,
        publishedContract: old.publishedContract,
        publishedVp: old.publishedVp,
      };
    });
    for (const b of e.boards) {
      if (e.boards.some((other) => other.group === b.group && !other.published))
        b.published = false;
    }
  }
  context.detail = detail;
}
