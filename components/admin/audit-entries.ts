import { seatNames } from '@/lib/board-labels';
import { boardRange } from '@/lib/board-groups';
import { formatDateField, taipeiDateTime } from '@/lib/date-range';
import { seats, type Audit } from '@/lib/model';
import { participantNumber } from '@/lib/participant-number';
import { displayNumber, signed } from '@/lib/score-format';
import { tableDeviceLabel, tableDevices } from '@/lib/table-device';
import { interleavedSize, roundLabel } from '@/lib/team-movement';
import { methodNames, type AdminEvent } from '../scoreboard-shared';
import { auditBoardHistory } from './audit-board-history';
import { directionLabels } from './direction-labels';

export type AuditEvent = Pick<AdminEvent, 'id' | 'assignments' | 'boards' | 'kind' | 'maxBoardNumber' | 'teamMovement' | 'knockout'>;

function auditLocations(event: AuditEvent, audit: Audit[]) {
  const number = auditBoardHistory(event, audit);
  const tables = new Map(event.assignments.map(a => [a.id, a]));
  const devices = new Map(tableDevices(event).map(d => [d.key, d.label]));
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
    if (/^p\d+$/i.test(key)) return participantNumber(key);
    const current = devices.get(key);
    if (current) return current;
    // A retired table can still be identified by its saved room and table number.
    const stored = key.match(/^\["([^"]+)","(open|closed|table)"\]$/);
    if (stored) return `第 ${stored[1]} 桌` + (stored[2] === 'open' ? ' · 開室' : stored[2] === 'closed' ? ' · 閉室' : '');
    return '收分卡';
  }
  const board = (entry: Audit, serial: number, side?: 'before' | 'after') => `牌 ${number(entry, serial, side)}`;
  function range(entry: Audit, serials: number[]) {
    const boxes = serials.map(n => number(entry, n));
    const serial = boxes.some((n, i) => n !== serials[i]) ? `（流水 ${boardRange(serials)}）` : '';
    return boardRange(boxes) + serial;
  }
  // Round names can be edited after a decision. Keep the recorded round and match.
  const match = (text: string) => text.replace(/^r(\d+)[m-](\d+)/, '第$1輪 第$2場');
  const boardCount = event.boards.length + audit.reduce((n, a) => n + (a.replacements?.length ?? 0), 0);
  return { table, device, board, match, round, range, boardCount };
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

function timingDetail(detail: string) {
  return detail.replace(/\d{4}-\d\d-\d\dT\d\d:\d\d(?::(\d\d)(\.\d+)?)?(?:Z|[+-]\d\d:?\d\d)/g,
    (iso, seconds, fraction) => {
      const at = new Date(iso);
      if (!Number.isFinite(at.getTime())) return iso;
      const { date, time } = taipeiDateTime(at);
      const extra = Number(seconds) || Number(fraction) ? ':' + seconds + (fraction ?? '') : '';
      return formatDateField(date) + ' ' + time + extra;
    }).replace(/：清除 — 清除/g, '：清除').replace(/：未設定 — 未設定/g, '：未設定')
    .replace(/；(?=第 \d+ 圈：)/g, '\n');
}

// The same mutation can append settlement, review and publication to any score or ruling.
// Retain their order and convert the serial ranges saved by publishReviewGroups.
function publicationRanges(detail: string, entry: Audit, location: Locations) {
  if (entry.action !== '公開全部成績與牌型' && entry.action !== '設定目前圈數' && !detail.includes('進入成績覆核中；公開成績與牌型'))
    return detail;
  return detail.replace(/(^|；)(公開成績與牌型|公開牌型) (\d+(?:-\d+)?(?:, \d+(?:-\d+)?)*)(?=$|；)/g,
    (text, start, verb, range: string) => {
      const serials: number[] = [];
      for (const part of range.split(', ')) {
        const [from, to = from] = part.split('-').map(Number);
        if (from > to || !Number.isSafeInteger(to) || serials.length + to - from + 1 > location.boardCount) return text;
        for (let n = from; n <= to; n++) serials.push(n);
      }
      return start + verb + ' ' + location.range(entry, serials);
    });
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
  content?: string;
  note?: string;
  tableInHeadline?: boolean;
  boardInHeadline?: boolean;
};

// A missing content override keeps the entire detail. Only consume the part already
// shown in the headline or in a result. New clauses survive without an allowlist.
function describe(entry: Audit, location: Locations): Summary {
  const { action, reason, detail = '', changes = [] } = entry;
  const first = changes[0];
  const result = first?.after ?? first?.before;
  const sameTable = result && changes.every(c => (c.after ?? c.before)?.assignmentId === result.assignmentId);
  const table = sameTable ? location.table(result.assignmentId) : '';
  const single = changes.length === 1 && !first.before ? first.after : null;
  const correction = changes.some(c => c.before);
  const clause = detail.split('；', 1)[0];
  const rest = detail.slice(clause.length + 1);
  const note = (...presets: string[]) => reason === action || presets.includes(reason) ? undefined : reason;
  const atTable = (text: string) => [text, table].filter(Boolean).join(' ');
  function score(headline: string, note?: string, submission = false, content?: string) {
    const board = submission && single ? location.board(entry, single.board) : '';
    const auto = detail.match(/(第 \d+ 圈)全桌確認完成，自動結算/);
    if (auto) headline = headline.replace(/第 ?\d+-\d+ ?圈/, auto[1]);
    return {
      headline: (board ? `${headline} · ${board}` : headline) + (auto ? '，自動結算' : ''),
      content, note, tableInHeadline: !!table, boardInHeadline: !!board,
    };
  }
  // Shared staff/director commands do not record a role. Free text cannot identify the actor.
  const director = (text: string, note?: string, content?: string) => ({ headline: '裁判' + text, note, content });
  switch (action) {
    case '收分卡提交/確認': {
      const match = clause.match(/^(.+) (提交|確認)第 (\d+) 圈$/);
      const actor = match ? location.device(match[1]) : '收分卡';
      const verb = correction ? '更正' : match?.[2] ?? (reason === '搭檔確認本圈' ? '確認' : '提交');
      const round = match ? location.round(Number(match[3])) : '';
      return score(`${actor} ${verb}${round}`, note('搭檔確認本圈', '搭檔輸入/更正'), true, match ? rest : detail);
    }
    case '桌次入座': {
      const seat = location.table(clause);
      return { headline: ('選手入座 ' + seat).trim(), content: seat ? rest : detail, note: note('收分卡入座') };
    }
    case '收分卡確認失敗': {
      const match = clause.match(/^(第 \d+ 圈) · (第 .+ 桌.*)$/);
      return { headline: match ? `${match[2]} 確認${match[1]}失敗` : action,
        content: [match ? rest : detail, reason].filter(Boolean).join('\n') };
    }
    case '收分/更正':
      return score(atTable(correction ? '更正' : '提交'), note('輸入/更正成績'), true);
    case '叢林盃選手提交':
      return reason === '選手指認' ? { headline: reason } : score(atTable(correction ? '南北更正' : '南北提交'), note('南北登分'), true);
    case '叢林盃賽務': {
      if (reason === '裁判登分與更正') return score(atTable(correction ? '裁判更正' : '裁判提交'), undefined, true);
      const content = detail.replace(/^r(\d+)-(t\d+)-(t\d+) · 牌 (\d+)（兩室）/,
        (_, r, home, away, n) => `${location.round(+r)} ${participantNumber(home)} / ${participantNumber(away)} · ${location.board(entry, +n)}（兩室）`);
      return score(atTable(reason.startsWith('裁判') ? reason : '裁判' + reason), undefined, false, content);
    }
    case '裁判取消剩餘牌並確認本桌': {
      const match = detail.match(/^第 (\d+) 圈桌次 ([^：]+)：取消 (\d+) 副/);
      const where = match ? location.table(match[2]) || `第${match[1]}圈` : table;
      const content = match && location.table(match[2]) ? detail.slice(detail.indexOf('：') + 1) : detail;
      return score(`裁判${match?.[3] === '0' ? '確認' : '取消剩餘牌並確認'} ${where}`.trim(),
        note('裁判取消本桌剩餘牌局並確認輸入'), false, content);
    }
    case '裁判取消/恢復':
    case '裁定調整分':
    case '撤銷調整分':
    case '不平衡合約':
    case '清除此副成績': {
      let verb: string = action;
      if (action === '裁判取消/恢復')
        verb = first?.after?.status === 'cancelled' || clause.includes('Cancelled') ? '取消' : '恢復';
      if (action === '不平衡合約')
        verb = clause.includes('撤銷') || (first?.before?.split && !first.after?.split) ? '撤銷不平衡合約' : '裁定不平衡合約';
      if (action === '清除此副成績') verb = '清除成績';
      if (action === '裁定調整分' || action === '撤銷調整分' || action === '不平衡合約') verb = '裁判' + verb;
      const key = clause.match(/^(.+?)(?::| · B)(\d+)(?:: | · |$)/);
      const explanation = action === '裁判取消/恢復' ? note('取消/恢復成績') : note();
      if (!key) return score(atTable(verb), explanation);
      const where = location.table(key[1]) || key[1];
      const board = location.board(entry, Number(key[2]));
      const value = directionLabels(clause.slice(key[0].length)).replace(/^Cancelled$/, '已取消');
      const shown = changes.some(c => c.key === key[1] + ':' + key[2]);
      const duplicate = shown && /^(已取消|清除成績，恢復為未收分|南北\/東西 分別指定合約|南北 A[+−]? \/ 東西 A[+−]?)$/.test(value);
      const target = result && !shown ? where + ' ' + board : '';
      const content = [[target, duplicate ? '' : value].filter(Boolean).join('：'), rest].filter(Boolean).join('；');
      return result ? score(atTable(verb), explanation, false, content)
        : { headline: [verb, where, board].join(' '), content, note: explanation };
    }
    case '圈次結算': {
      const round = clause.match(/^第 \d+ 圈/)?.[0] ?? '';
      if (reason === '全桌確認' || clause.includes('自動結算'))
        return { headline: '系統自動結算' + round, note: note('全桌確認') };
      const forced = '裁判核對待處理桌次後強制結算';
      const makeup = ['補結算已確認圈次', '補結算已完成圈次，保留目前收分狀態'];
      const verb = reason === forced || clause.includes('強制確認') ? '強制結算' : makeup.includes(reason) ? '補結算' : '結算';
      return director(verb + round, note(forced, ...makeup));
    }
    case '設定位子數': return director('設定參賽名單');
    case '簽發位子連結': return director(`簽發位子 ${detail} 連結`, undefined, '');
    case '位子登錄姓名':
    case '代填位子姓名':
      return { headline: clause, content: rest };
    case '裝置收分設定': {
      const issue = clause.match(/^重新簽發(?:桌次)? (.+?) (輸入|收分)連結$/);
      return director(issue ? `重新簽發 ${location.device(issue[1])} ${issue[2]}連結` : '設定收分模式',
        note('設定收分模式'), issue ? rest : detail);
    }
    case '芝加哥瑞士配對': {
      const match = clause.match(/^(第 \d+ 圈) · (\d+ 桌)(?: · (p\d+) 輪空)?$/i);
      const bye = match?.[3];
      return director(`產生${match?.[1] ?? ''}瑞士配對` + (bye ? `，${participantNumber(bye)} 輪空` : '並開始收分'),
        note('產生瑞士配對並開始收分'), match ? [match[2], rest].filter(Boolean).join('；') : detail);
    }
    case '公布 Swiss 對戰': {
      const match = clause.match(/^第 (\d+) 圈公布 (\d+) 場$/);
      const memo = note('公布瑞士制整圈對戰');
      if (!match) return director('公布瑞士制對戰', memo);
      return director(`公布第 ${match[1]} 圈 ${match[2]} 場對戰`, memo, rest);
    }
    case '修改搭檔名稱': {
      const pair = detail.match(/^(p\d+)：/i);
      return director(pair ? '修改 ' + participantNumber(pair[1]) + ' 名稱' : action,
        note('更正雙人賽搭檔名稱'), pair ? detail.slice(pair[0].length) : detail);
    }
    case '桌次上場名單':
      return { headline: ('更新上場名單 ' + location.table(detail.split('：')[0])).trim(),
        content: rosterDetail(detail, location, action), note: note('更新本桌東南西北姓名') };
    case '匯入入座名單':
    case '匯入隊伍賽員名單':
      return director(action, note(), rosterDetail(detail, location, action));
    case '判罰扣分':
    case '判罰加分':
    case '撤銷判罰': {
      const match = detail.match(/^([pt]\d+) (.*) · 第 (\d+) 圈 · (-?\d+(?:\.\d+)?) (\S+?)(；.*|$)/i);
      if (!match) return { headline: action, content: detail.replace(/^p\d+\b/, participantNumber), note: reason };
      const [, id, name, number, stored, unit, extra] = match;
      const amount = `${signed(-Number(stored))} ${unit}`;
      const who = participantNumber(id);
      const round = location.round(Number(number));
      const headline = action === '撤銷判罰'
        ? `撤銷 ${who} ${round}的 ${amount} 判罰`
        : `${round}對 ${who} 判罰 ${amount}`;
      return { headline, content: name + extra, note: reason };
    }
    case '套用賽程編排':
      return director(reason.startsWith('指定 ') ? directionLabels(reason) : action,
        reason.startsWith('指定 ') ? undefined : note(), directionLabels(detail));
    case '調整淘汰對局 IMP':
    case '淘汰賽帶分':
    case '確認淘汰賽勝負': {
      const verb = action === '淘汰賽帶分' ? '設定帶分' : action === '調整淘汰對局 IMP' ? '調整' : '確認';
      const title = action === '確認淘汰賽勝負' && reason.match(/^(.+) 依累計 IMP 確認勝負$/)?.[1];
      const memo = action === '淘汰賽帶分' ? note('設定對戰帶分') : title ? undefined : note();
      return director(verb + ' ' + location.match(scoreDetail(clause)), memo, [title, rest].filter(Boolean).join('；'));
    }
    case '淘汰對局棄權/退賽': {
      const target = clause.replace(/^(r\d+[m-]\d+)\s*(t\d+) /, (_, id, team) => `${id} ${participantNumber(team)} `);
      return director('登記 ' + location.match(target), reason, rest);
    }
    case '追加淘汰加賽': {
      const [target, ...suffix] = clause.split('，');
      return director('追加 ' + location.match(target), note('平手加賽'), [suffix.join('，'), rest].filter(Boolean).join('；'));
    }
    case '撤回淘汰賽勝負':
      return director('撤回 ' + location.match(clause) + ' 勝負', reason, rest);
    case '洩題換牌':
      return director(action, note(), detail.replace(/^(第 \d+ 輪) r\d+[m-](\d+)，/, '$1 第 $2 場，')
        .replace(/替補 ([\d,]+)，/, (_, numbers: string) => '替補 ' + numbers.split(',').join(', ') + '，'));
    case 'XLSX 匯入':
      return { headline: ('匯入 XLSX ' + scoreDetail(clause)).trim(), content: rest, note: note() };
    case '發布設定': {
      if (clause.startsWith('移除 ')) return director(scoreDetail(clause)
        .replace(/^移除 (?:swiss-)?r(\d+)[tm](\d+) /, '移除第$1圈 第$2桌 '), note('移除暫定 VP'), rest);
      if (reason === '設定給獎與賽程說明') return { headline: reason };
      const content = detail.replace(/^雙人計分改為 (mp|crossimp|butler)(?=；|$)/,
        (_, method: keyof typeof methodNames) => '雙人計分改為 ' + methodNames[method]);
      return /^(修改賽段資訊|設定 K 棒與彈幕|設定彈幕|設定隊制計分方式|設定雙人計分方式|變更最大牌號|完成覆核並結束賽段|移除暫定 VP)$/.test(reason)
        ? director(reason, undefined, content) : { headline: '修改發布設定', content, note: note() };
    }
    case '匯入牌型':
      return reason === '套用隨機產生牌局' ? director(reason) : director(action, note());
    case '匯入各圈時間區間':
      return director(action, note('匯入圈次時間'), timingDetail(detail));
    case '設定圈次時間': {
      const round = detail.match(/^第 (\d+) 圈：/);
      return director(round ? `設定${location.round(Number(round[1]))}時間` : action, note(),
        timingDetail(detail).slice(round?.[0].length ?? 0));
    }
    case '逐副公開設定': {
      const scope = clause.match(/^B(\d+(?:、B\d+)*): (.+)$/);
      const target = reason.match(/^牌 (.+) (公開|隱藏)(.+)$/);
      if (!scope) return target ? director(`${target[2]}牌 ${target[1]} 的${target[3]}`) : director(action, note());
      const range = location.range(entry, scope[1].split('、B').map(Number));
      const value = target && target[1] === range ? scope[2] : `牌 ${range}：${scope[2]}`;
      const content = [value, rest].filter(Boolean).join('；');
      return target ? director(`${target[2]}牌 ${target[1]} 的${target[3]}`, undefined, content) : director(action, note(), content);
    }
    case '公開淘汰賽勝負設定':
      return director(reason.replace(/^(.+) (公開勝負|收回勝負公告)$/, '$2 $1'), undefined, location.match(detail));
    case '設定目前圈數':
      return director(reason || action);
    case '賽段封存設定':
      return director(reason || action, undefined, detail === reason ? '' : detail);
    case '建立賽事':
      return director(action, undefined, [reason, detail].filter(Boolean).join('；'));
    case '設定淘汰賽對戰表': return director(action, note('依種子序建立淘汰賽對戰表'));
    case '設定參賽名單': return director(action, note('設定賽段參賽名單'));
    case '設定 Swiss': return director('設定瑞士制逐圈配對', note('設定瑞士制逐圈配對'));
    case '公開時機設定': return director('設定公開時機', note('設定公開時機'));
    case '芝加哥計分設定': return director('儲存芝加哥設定', note('儲存芝加哥設定'));
    case '隊伍賽員名單': return director('更新隊伍賽員名單', note());
    case '修改淘汰賽輪次名稱':
    case '退掉全部平板':
    case '公開全部成績與牌型':
    case '匯入成績':
    case '匯入賽程編排':
      return director(action, note());
    default:
      return { headline: action, note: note() };
  }
}

function auditRow(entry: Audit, location: Locations, time: string) {
  const { headline, note, content = entry.detail, tableInHeadline, boardInHeadline } = describe(entry, location);
  const changes = (entry.changes ?? []).map(change => {
    const result = change.after ?? change.before;
    if (!result || boardInHeadline) return { ...change, label: '', afterLabel: '' };
    const table = tableInHeadline ? '' : location.table(result.assignmentId, false);
    const before = location.board(entry, result.board, 'before');
    const after = location.board(entry, result.board);
    const label = [table, change.before ? before : after].filter(Boolean).join(' ') + '：';
    const afterLabel = change.before && change.after && before !== after ? after + '：' : '';
    return { ...change, label, afterLabel };
  });
  return { at: entry.at, revision: entry.revision, time, headline, note, changes,
    content: content && publicationRanges(content, entry, location) };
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
