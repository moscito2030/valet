import type { Assignment, BridgeEvent, Kind, Participant, Seat } from './model';

export function splitPairNames(value: string) {
  const text = value.trim();
  const names = text
    .split(/\s*[/／、,，;；\n&＆]\s*/)
    .map((name) => name.trim())
    .filter(Boolean);
  if (names.length === 2) return names;
  // Accept two space-separated Chinese names without splitting an English full name.
  const chinesePair = text.match(/^(\p{Script=Han}{2,6})[\t \u3000]+(\p{Script=Han}{2,6})$/u);
  return chinesePair ? [chinesePair[1], chinesePair[2]] : names;
}

export function pairNames(p: Participant) {
  const names = splitPairNames(p.players.trim() || p.name);
  return names.length === 2 ? names : [p.players.trim() ? names[0] ?? '' : '', ''];
}

export const directions = { ns: ['N', 'S'], ew: ['E', 'W'] } as const;
export const sides = ['ns', 'ew'] as const;

// Publish only overrides of the default roster order. A director's nonempty
// entry is already tied to a physical seat and must never be swapped again.
export function publicPlayerNames(event: Pick<BridgeEvent, 'kind' | 'participants'>, a: Assignment) {
  if (event.kind !== 'pairs' || !a.seating) return a.playerNames;
  let names = a.playerNames;
  for (const side of sides) {
    const seated = a.seating[side];
    if (!seated) continue;
    const participant = event.participants.find(p => p.id === a[side]);
    if (!participant) continue;
    const pair = pairNames(participant);
    if (!seated.swapped && pair.every(Boolean)) continue;
    if (seated.swapped) pair.reverse();
    names = { ...names };
    for (const [i, seat] of directions[side].entries()) {
      if (!names[seat]) names[seat] = pair[i] || '未登記';
    }
  }
  return names;
}

export function tableNames(
  kind: Kind,
  participants: Participant[],
  assignment?: Assignment,
): Partial<Record<Seat, string>> {
  if (!assignment) return {};
  const names: Partial<Record<Seat, string>> = {};
  for (const side of sides) {
    const participant = participants.find(p => p.id === assignment[side]);
    if (!participant) continue;
    // A team roster does not establish the room's actual seating.
    const pair = kind === 'pairs' ? pairNames(participant) : [];
    for (const [i, seat] of directions[side].entries()) {
      names[seat] = pair[0] && pair[1] ? pair[i] : participant.name;
    }
  }
  const lineup = publicPlayerNames({ kind, participants }, assignment);
  return { ...names, ...Object.fromEntries(Object.entries(lineup ?? {}).filter(([, name]) => name)) };
}
