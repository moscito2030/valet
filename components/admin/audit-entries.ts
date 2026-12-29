import { seatNames } from '@/lib/board-labels';
import { displayedBoardNumber } from '@/lib/board-navigation';
import { taipeiDateTime } from '@/lib/date-range';
import { matchTitle } from '@/lib/knockout-display';
import { seats, type Audit } from '@/lib/model';
import { participantNumber } from '@/lib/participant-number';
import { displayNumber } from '@/lib/score-format';
import { tableDeviceLabel, tableDevices } from '@/lib/table-device';
import { interleavedSize, roundLabel } from '@/lib/team-movement';
import type { AdminEvent } from '../scoreboard-shared';
import { directionLabels } from './direction-labels';

export type AuditEvent = Pick<AdminEvent, 'id' | 'assignments' | 'boards' | 'kind' | 'maxBoardNumber' | 'teamMovement' | 'knockout'>;

function auditLocations(event: AuditEvent, audit: Audit[]) {
  // Replaced knockout boards can disappear from the active deal set entirely.
  const retired = new Map<number, number>();
  for (const entry of audit)
    for (const { before } of entry.replacements ?? [])
      if (before.displayNumber !== undefined) retired.set(before.number, before.displayNumber);
  const tables = new Map(event.assignments.map(a => [a.id, a]));
  const devices = new Map(tableDevices(event).map(d => [d.key, d.label]));
  const matches = new Map(event.knockout?.rounds.flatMap(round =>
    round.matches.map(m => [m.id, matchTitle(round, m)] as const)));
  const labels = new Map<string, string>();
  const size = event.teamMovement ? interleavedSize(event) : undefined;
  const round = (number: number) => `第 ${roundLabel(event, number, size)} 圈`;
  function table(id: string, compact = true) {
    const a = tables.get(id);
    if (a && !labels.has(id))
      labels.set(id, `${round(a.round)} ${tableDeviceLabel(event, a)}`);
    const label = labels.get(id) ?? '';
    return compact ? label.replace(/第 (\S+) (圈|桌)/g, '第$1$2') : label;
  }
  function device(key: string) {
    return devices.get(key) ?? (/^p\d+$/i.test(key) ? participantNumber(key) : '收分卡');
  }
  const board = (number: number) => `牌 ${retired.get(number) ?? displayedBoardNumber(number, event)}`;
  const match = (text: string) => text.replace(/^r(\d+)[m-](\d+)/,
    (id, round, table) => matches.get(id) ?? `第${round}輪 第${table}場`);
  return { table, device, board, match, round };
}

type Locations = ReturnType<typeof auditLocations>;

// Lineup imports store one pair of flat JSON objects per table. Older single-table
// edits stored only the new lineup. Match whole objects so punctuation in names is safe.
function rosterDetail(detail: string, location: Locations, action: string) {
  const snapshot = /(?:(^|；)([^:：；]+)[:：] ?| (→) )(\{(?:[^"{}]|"(?:\\.|[^"\\])*")*\})/g;
  return detail.replace(snapshot, (text, separator, id, arrow, json) => {
    let names: Record<string, string>;
    try { names = JSON.parse(json); } catch { return text; }
    if (Object.values(names).some(value => typeof value !== 'string')) return text;
    let prefix = arrow ? '\n→ ' : '';
    if (id) {
      const table = action === '匯入隊伍賽員名單' ? '' : location.table(id, false);
      prefix = action === '桌次上場名單' && table ? '' : (separator ? '\n' : '') + (table || id) + '：';
    }
    if (action === '匯入隊伍賽員名單' && 'players' in names)
      return prefix + (names.players || '—') + '；隊長：' + (names.captain || '—');
    if (Object.keys(names).some(key => !Object.hasOwn(seatNames, key))) return text;
    const lineup = seats.filter(seat => names[seat]).map(seat => seatNames[seat] + ' ' + names[seat]);
    return prefix + (lineup.join(' / ') || '—');
  });
}

// Keep recorded values separate from the generated command descriptions in reason.
function auditContent({ action, detail = '', reason }: Audit, location: Locations) {
  switch (action) {
    case '收分卡確認失敗': return reason;
    case '修改搭檔名稱': return detail.replace(/^p\d+：/i, '');
    case '桌次上場名單':
    case '匯入入座名單':
    case '匯入隊伍賽員名單':
      return rosterDetail(detail, location, action);
    case '隊伍賽員名單':
    case '匯入牌型':
      return detail;
    case '逐副公開設定':
      // The headline already identifies the boards.
      return detail.match(/^B\d+(?:、B\d+)*: (.+ → .+)$/)?.[1];
    case '設定目前圈數':
    case '匯入賽程編排':
    case '發布設定':
      return detail.includes(' → ') ? detail : undefined;
  }
}

// Only convert scores in generated clauses. Names, identifiers and notes can also contain hyphens.
function scoreDetail(detail: string) {
  return detail.replace(
    /^(r\d+[m-]\d+ (?:勝方 [\w-]+，)?)(-?\d+(?:\.\d+)?) \/ (-?\d+(?:\.\d+)?) IMP(?=；|$)/,
    (_, prefix, a, b) => `${prefix}${displayNumber(a)} / ${displayNumber(b)} IMP`,
  ).replace(
    /^(移除 (?:swiss-r\d+t\d+|r\d+m\d+) |R\d+T\d+ 套用)暫定 VP (-?\d+(?:\.\d+)?):(-?\d+(?:\.\d+)?)(?=；|$)/,
    (_, prefix, a, b) => `${prefix}暫定 VP ${displayNumber(a)}:${displayNumber(b)}`,
  );
}

type Summary = {
  headline: string;
  note?: string;
  tableInHeadline?: boolean;
  boardInHeadline?: boolean;
};

// The stored reason is a command description for some actions and a handwritten note for others.
function describe(entry: Audit, location: Locations): Summary {
  const { action, reason, detail = '', changes = [] } = entry;
  const first = changes[0];
  const result = first?.after ?? first?.before;
  const sameTable = result && changes.every(c => (c.after ?? c.before)?.assignmentId === result.assignmentId);
  const table = sameTable ? location.table(result.assignmentId) : '';
  const single = changes.length === 1 && !first.before ? first.after : null;
  const correction = changes.some(c => c.before);
  // The mutation schema fills blank explanations with the action or a fixed phrase.
  const note = reason === action && (action.startsWith('匯入') || action === '清除此副成績') ? undefined : reason;
  const atTable = (text: string) => [text, table].filter(Boolean).join(' ');
  function score(headline: string, note?: string, submission = false) {
    const board = submission && single ? location.board(single.board) : '';
    const auto = detail.includes('全桌確認完成，自動結算') ? '，自動結算' : '';
    return {
      headline: (board ? `${headline} · ${board}` : headline) + auto,
      note, tableInHeadline: !!table, boardInHeadline: !!board,
    };
  }
  // Shared staff/director commands do not record a role. Free text cannot identify the actor.
  const director = (text: string, note?: string) => ({ headline: '裁判' + text, note });
  switch (action) {
    case '收分卡提交/確認': {
      const match = detail.match(/^(.+) (提交|確認)第 (\d+) 圈/);
      const actor = match ? location.device(match[1]) : '收分卡';
      const verb = correction ? '更正' : match?.[2] ?? (reason === '搭檔確認本圈' ? '確認' : '提交');
      const round = match ? location.round(Number(match[3])) : '';
      return score(`${actor} ${verb}${round}`, undefined, true);
    }
    case '桌次入座':
      return { headline: ('選手入座 ' + location.table(detail.split('；')[0])).trim() };
    case '收分卡確認失敗': {
      const match = detail.match(/^(第 \d+ 圈) · (第 .+ 桌.*)$/);
      return { headline: match ? `${match[2]} 確認${match[1]}失敗` : '收分卡確認失敗' };
    }
    case '收分/更正':
      return score(atTable(correction ? '更正' : '提交'), reason === '輸入/更正成績' ? undefined : note, true);
    case '叢林盃選手提交':
      return reason === '選手指認' ? { headline: reason } : score(atTable(correction ? '南北更正' : '南北提交'), undefined, true);
    case '叢林盃賽務':
      if (reason === '裁判登分與更正') return score(atTable(correction ? '裁判更正' : '裁判提交'), undefined, true);
      return score(atTable(reason.startsWith('裁判') ? reason : '裁判' + reason));
    case '裁判取消剩餘牌並確認本桌': {
      const match = detail.match(/^第 (\d+) 圈桌次 ([^：]+)：取消 (\d+) 副/);
      const where = match ? location.table(match[2]) || `第${match[1]}圈` : table;
      return score(`裁判${match?.[3] === '0' ? '確認' : '取消剩餘牌並確認'} ${where}`.trim());
    }
    case '裁判取消/恢復':
    case '裁定調整分':
    case '撤銷調整分':
    case '不平衡合約':
    case '清除此副成績': {
      const explanation = action === '裁判取消/恢復' && reason === '取消/恢復成績' ? undefined : note;
      let verb: string = action;
      if (action === '裁判取消/恢復')
        verb = first?.after?.status === 'cancelled' || detail.includes('Cancelled') ? '取消' : '恢復';
      if (action === '不平衡合約')
        verb = detail.includes('撤銷') || (first?.before?.split && !first.after?.split) ? '撤銷不平衡合約' : '裁定不平衡合約';
      if (action === '清除此副成績') verb = '清除成績';
      if (action === '裁定調整分' || action === '撤銷調整分' || action === '不平衡合約') verb = '裁判' + verb;
      if (!result) {
        const key = detail.match(/^([^ :]+)(?::| · B)(\d+)/);
        const headline = [verb, key && location.table(key[1]), key && location.board(Number(key[2]))].filter(Boolean).join(' ');
        return { headline, note: explanation };
      }
      return score(atTable(verb), explanation);
    }
    case '圈次結算': {
      const number = detail.match(/^第 (\d+) 圈/)?.[1];
      const round = number ? location.round(Number(number)) : '';
      if (reason === '全桌確認' || detail.includes('自動結算')) return { headline: '系統自動結算' + round };
      const makeup = reason === '補結算已確認圈次' || reason === '補結算已完成圈次，保留目前收分狀態';
      const forced = reason === '裁判核對待處理桌次後強制結算';
      const verb = forced || detail.includes('強制確認') ? '強制結算' : makeup ? '補結算' : '結算';
      return director(verb + round, forced || makeup ? undefined : reason);
    }
    case '裝置收分設定': {
      const issue = detail.match(/^重新簽發(?:桌次)? (.+?) (輸入|收分)連結/);
      return director(issue ? `重新簽發 ${location.device(issue[1])} ${issue[2]}連結` : '設定收分模式');
    }
    case '芝加哥瑞士配對': {
      const round = detail.match(/^第 \d+ 圈/)?.[0] ?? '';
      const bye = detail.match(/(p\d+) 輪空/i);
      return director(`產生${round}瑞士配對` + (bye ? `，${participantNumber(bye[1])} 輪空` : '並開始收分'));
    }
    case '公布 Swiss 對戰': {
      const match = detail.match(/^第 (\d+) 圈公布 (\d+) 場.*依據第 (\d+) 圈/);
      if (!match) return director('公布瑞士制對戰');
      const [, round, count, source] = match;
      const basis = source !== '0' ? `第 ${source} 圈` : round === '1' ? '名單順序' : '賽前同分配對';
      return director(`依據${basis}公布第 ${round} 圈 ${count} 場對戰`);
    }
    case '修改搭檔名稱':
      return director('修改 ' + participantNumber(detail.split('：')[0]) + ' 名稱');
    case '桌次上場名單':
      return { headline: ('更新上場名單 ' + location.table(detail.split('：')[0])).trim() };
    case '判罰扣分':
    case '撤銷判罰': {
      const match = detail.match(/^([pt]\d+) .* · 第 (\d+) 圈 · ([\d.]+ \S+?)(?:；|$)/i);
      if (!match) return { headline: action + ' ' + detail.replace(/^p\d+\b/, participantNumber), note: reason };
      const who = participantNumber(match[1]);
      const round = location.round(Number(match[2]));
      const headline = action === '判罰扣分'
        ? `${round}對 ${who} 判罰 ${match[3]}`
        : `撤銷 ${who} ${round}的 ${match[3]} 判罰`;
      return { headline, note: reason };
    }
    case '套用賽程編排':
      return director(reason.startsWith('指定 ') ? directionLabels(reason) : action);
    case '調整淘汰對局 IMP':
    case '淘汰賽帶分':
    case '確認淘汰賽勝負': {
      const verb = action === '淘汰賽帶分' ? '設定帶分' : action === '調整淘汰對局 IMP' ? '調整' : '確認';
      const preset = reason === '設定對戰帶分' || reason.endsWith(' 依累計 IMP 確認勝負');
      return director(verb + ' ' + location.match(scoreDetail(detail.split('；')[0])), preset ? undefined : reason);
    }
    case '淘汰對局棄權/退賽': {
      const target = detail.split('；')[0].replace(/^(r\d+[m-]\d+)\s*(t\d+) /, (_, id, team) => `${id} ${participantNumber(team)} `);
      return director('登記 ' + location.match(target), reason);
    }
    case '追加淘汰加賽':
      return director('追加 ' + location.match(detail.split('，')[0]), reason === '平手加賽' ? undefined : reason);
    case '撤回淘汰賽勝負':
      return director('撤回 ' + location.match(detail.split('；')[0]) + ' 勝負', reason);
    case 'XLSX 匯入':
      return { headline: ('匯入 XLSX ' + scoreDetail(detail)).trim() };
    case '發布設定':
      if (detail.startsWith('移除 ')) return director(scoreDetail(detail.split('；')[0])
        .replace(/^移除 (?:swiss-)?r(\d+)[tm](\d+) /, '移除第$1圈 第$2桌 '));
      if (reason === '設定給獎與賽程說明') return { headline: reason };
      return /^(修改賽段資訊|設定 K 棒與彈幕|設定隊制計分方式|設定雙人計分方式|變更最大牌號|完成覆核並結束賽段|移除暫定 VP)$/.test(reason)
        ? director(reason) : { headline: '修改發布設定', note: reason };
    case '匯入牌型':
      if (reason === '套用隨機產生牌局') return director(reason);
      return director(action, note);
    case '匯入各圈時間區間':
      return director(action, reason === '匯入圈次時間' ? undefined : note);
    case '設定圈次時間': {
      const round = detail.match(/^第 (\d+) 圈：/);
      return director(round ? `設定${location.round(Number(round[1]))}時間` : action, note);
    }
    case '逐副公開設定':
      return director(reason.replace(/^(牌 .+) (公開|隱藏)(.+)$/, '$2$1 的$3'));
    case '公開淘汰賽勝負設定':
      return director(reason.replace(/^(.+) (公開勝負|收回勝負公告)$/, '$2 $1'));
    case '設定目前圈數':
    case '賽段封存設定':
      return director(reason || action);
    case '建立賽事':
    case '設定淘汰賽對戰表':
    case '修改淘汰賽輪次名稱':
    case '公開全部成績與牌型':
    case '設定參賽名單':
      return director(action);
    case '設定 Swiss': return director('設定瑞士制逐圈配對');
    case '公開時機設定': return director('設定公開時機');
    case '芝加哥計分設定': return director('儲存芝加哥設定');
    case '隊伍賽員名單': return director('更新隊伍賽員名單', reason);
    case '匯入入座名單':
    case '匯入隊伍賽員名單':
    case '匯入成績':
    case '匯入賽程編排':
    case '洩題換牌':
      return director(action, note);
    default:
      return { headline: action, note };
  }
}

function auditRow(entry: Audit, location: Locations, time: string) {
  const { headline, note, tableInHeadline, boardInHeadline } = describe(entry, location);
  const content = auditContent(entry, location);
  const changes = (entry.changes ?? []).map(change => {
    const result = change.after ?? change.before;
    if (!result || boardInHeadline) return { ...change, label: '' };
    const table = tableInHeadline ? '' : location.table(result.assignmentId, false);
    const label = [table, location.board(result.board)].filter(Boolean).join(' ') + '：';
    return { ...change, label };
  });
  return { at: entry.at, revision: entry.revision, time, headline, content, note, changes };
}

export function auditDays(event: AuditEvent, audit: Audit[]) {
  const location = auditLocations(event, audit);
  const days = new Map<string, ReturnType<typeof auditRow>[]>();
  for (const entry of audit) {
    const { date, time } = taipeiDateTime(new Date(entry.at));
    if (!days.has(date)) days.set(date, []);
    days.get(date)!.push(auditRow(entry, location, time));
  }
  return days;
}
