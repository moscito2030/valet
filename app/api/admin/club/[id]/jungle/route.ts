import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { clubPath, issueClubToken } from '@/lib/club-token';
import { directorJungleRoster } from '@/lib/read-models/jungle-registration';
import { isDirector } from '@/lib/auth';
import { DomainError } from '@/lib/domain-error';
import { errorResponse, readJson, requireAdmin } from '@/lib/http';
import { resultSchema } from '@/lib/model';
import { jungleAdminInput, jungleBoard } from '@/lib/jungle';
import { PendingJungleVotes } from '@/lib/mutations/jungle';
import { getEvent, mutateEvent } from '@/lib/store';

const body = z.strictObject({
  revision: z.number().int().positive(),
  draftRevision: z.number().int().positive().optional(),
  input: jungleAdminInput.or(z.strictObject({ type: z.literal('score'), result: resultSchema })).or(
    jungleBoard.extend({
      type: z.literal('restore'),
      results: z.array(resultSchema).length(2).optional(),
    }),
  ),
});
const reasons = {
  'issue-registration': '簽發公開報名 QR',
  registration: '截止報名',
  roster: '儲存叢林盃名單',
  scoring: '儲存叢林盃計分設定',
  schedule: '儲存叢林盃賽程',
  draw: '分隊與簽發個人連結',
  issue: '重發個人連結',
  next: '產生下一圈',
  finish: '結束本圈並公開成績',
  score: '裁判登分與更正',
  cancel: '取消爭議牌',
  restore: '恢復爭議牌',
  open: '開放指認',
  proxy: '裁判代登指認',
  reveal: '揭曉結果',
};

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin(request);
    if (!(await isDirector())) throw new DomainError('僅限裁判操作', 403);
    const { id } = await params;
    const { revision, draftRevision, input } = body.parse(await readJson(request));
    // Only return keys actually committed by this request. A self-registration
    // keeps its original key even if the shuffle changes its position.
    const issued = new Map<string, string>();
    function issueHash() {
      const { token, hash } = issueClubToken();
      issued.set(hash, token);
      return hash;
    }
    const { event } = await mutateEvent(
      id,
      {
        action: 'jungle',
        input,
        issueHash,
        requestId: randomUUID(),
        revision,
        draftRevision,
        reason:
          input.type === 'registration' && !input.closed
            ? '重新開放報名'
            : input.type === 'reveal' && input.forceReveal
              ? '例外強制揭曉'
              : reasons[input.type],
      },
      true,
    );
    const links: Record<string, string> = {};
    const { registration, hashes } = event.jungle!;
    for (const [idKey, hash] of Object.entries(hashes)) {
      const token = issued.get(hash);
      if (token) links[idKey] = `/club/jungle?event=${encodeURIComponent(id)}#${token}`;
    }
    const qr = registration && issued.get(registration.publicTokenHash);
    return Response.json(
      {
        links,
        ...directorJungleRoster(event),
        ...(qr && { path: clubPath(id, qr), issueVersion: registration!.issueVersion }),
      },
      { headers: { 'Cache-Control': 'private, no-store' } },
    );
  } catch (error) {
    if (error instanceof PendingJungleVotes)
      return Response.json(
        { error: error.message, pending: error.pending },
        { status: error.status, headers: { 'Cache-Control': 'private, no-store' } },
      );
    return errorResponse(error);
  }
}

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    if (!(await isDirector())) throw new DomainError('僅限裁判操作', 403);
    const { event, scoreVersions } = await getEvent((await params).id);
    if (!event.jungle) throw new DomainError('找不到叢林盃賽段', 404);
    // Only expose whether restoring a settled board would leave a room empty.
    const incomplete = new Set<string>();
    for (const entry of event.audit) {
      for (const change of entry.changes ?? []) {
        if (change.after?.status === 'cancelled' && !change.before) incomplete.add(change.key);
        else incomplete.delete(change.key);
      }
    }
    return Response.json(
      {
        ...directorJungleRoster(event),
        incomplete: [...incomplete],
        players: event.jungle.players,
        spies: event.jungle.spies,
        results: event.results,
        scoreVersions,
        submitted: Object.keys(event.jungle.votes),
      },
      { headers: { 'Cache-Control': 'private, no-store' } },
    );
  } catch (error) {
    return errorResponse(error);
  }
}
