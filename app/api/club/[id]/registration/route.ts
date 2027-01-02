import { NextResponse } from 'next/server';
import { z } from 'zod';
import { invalidClubLink, openRegistration, registrationIdentity } from '@/lib/club-registration';
import { clubTokenHash, issueClubToken } from '@/lib/club-token';
import { DomainError } from '@/lib/domain-error';
import { checkOrigin, errorResponse, readJson } from '@/lib/http';
import { jungleSignup } from '@/lib/jungle';
import {
  jungleIdentityForSignup,
  jungleRegistrationLink,
  jungleSignupView,
} from '@/lib/read-models/jungle-registration';
import { playerRegistrationSchema } from '@/lib/model';
import { playerRegistration } from '@/lib/read-models/club-registration';
import { readRegistration } from '@/lib/storage/club-registration';
import { getEvent, mutateEvent, normalizedSql } from '@/lib/store';

export const dynamic = 'force-dynamic';
type Context = { params: Promise<{ id: string }> };
const headers = { 'Cache-Control': 'private, no-store' };
const proof = z.strictObject({ requestId: z.string().uuid(), recoveryKey: z.string().uuid() });
const submission = proof.partial({ recoveryKey: true }).loose();
const resume = z.strictObject({ action: z.literal('resume'), pending: proof.optional() });

// The receipt alone is not a credential. Bind the phone's secret to this stage
// and request so it cannot be used to choose (or reissue) a particular card.
function signupToken(id: string, { requestId, recoveryKey }: z.infer<typeof proof>) {
  const token = clubTokenHash(`signup:${id}:${requestId}:${recoveryKey}`);
  return { token, hash: clubTokenHash(token) };
}

function cookieName(id: string) {
  return 'valet_club_reg_' + Buffer.from(id).toString('base64url');
}

function remember(response: NextResponse, request: Request, id: string, token: string) {
  response.cookies.set(cookieName(id), token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: !!process.env.VERCEL || new URL(request.url).protocol === 'https:',
    path: '/api/club/' + encodeURIComponent(id) + '/registration',
    maxAge: token ? 30 * 24 * 3600 : 0,
  });
}

function credentials(request: Request, id: string) {
  const token = /^Bearer ([a-f0-9]{64})$/.exec(request.headers.get('authorization') ?? '')?.[1];
  if (!token) throw new DomainError('請使用報名或個人連結', 401);
  const prefix = cookieName(id) + '=';
  const cookie = request.headers
    .get('cookie')
    ?.split(';')
    .map((s) => s.trim())
    .find((s) => s.startsWith(prefix))
    ?.slice(prefix.length);
  const valid = cookie && /^[a-f0-9]{64}$/.test(cookie) ? cookie : undefined;
  return {
    token,
    tokenHash: clubTokenHash(token),
    cookie: valid,
    cookieHash: valid && clubTokenHash(valid),
  };
}

async function snapshot(id: string) {
  const sql = normalizedSql();
  if (sql) return readRegistration(sql, id);
  const { event } = await getEvent(id);
  if (event.stageArchived || event.competition?.archived) throw new DomainError('找不到賽段', 404);
  return event;
}

export async function GET(request: Request, { params }: Context) {
  try {
    const { id } = await params;
    const { tokenHash, cookieHash } = credentials(request, id);
    // A shared legacy tablet follows just the scanned link, never a phone's identity.
    const legacy = request.headers.get('X-Valet-Club-Entry') === 'legacy';
    const event = await snapshot(id);
    const view = (event.jungle ? jungleSignupView : playerRegistration)(
      event,
      tokenHash,
      legacy ? undefined : cookieHash,
    );
    if (new URL(request.url).searchParams.get('v') === view.v)
      return NextResponse.json({ unchanged: true }, { headers });
    return NextResponse.json(legacy ? { status: view.status, v: view.v } : view, { headers });
  } catch (error) {
    return errorResponse(error);
  }
}

function resumeJungle(
  request: Request,
  id: string,
  event: Awaited<ReturnType<typeof snapshot>>,
  pending?: ReturnType<typeof signupToken>,
) {
  if (request.headers.get('X-Valet-Club-Entry') !== '1') invalidClubLink();
  const { token, tokenHash, cookieHash, cookie } = credentials(request, id);
  const publicLink = event.jungle?.registration?.publicTokenHash === tokenHash;
  const known = jungleIdentityForSignup(event, cookieHash);
  const recovering = jungleIdentityForSignup(event, pending?.hash);
  const restored = known ? cookie : recovering ? pending!.token : undefined;
  const hash = publicLink
    ? known
      ? cookieHash
      : recovering
        ? pending!.hash
        : undefined
    : tokenHash;
  const view = jungleSignupView(event, tokenHash, hash);
  // Compare the cookie from this request, never the one about to be set.
  const remembered = !!hash && hash === cookieHash;
  const conflict = !!(known && hash !== cookieHash) || !!(recovering && hash !== pending!.hash);
  const response = NextResponse.json(
    {
      ...view,
      ...(publicLink && restored && { personalToken: restored }),
      ...(hash && { remembered, pendingMatches: pending?.hash === hash, conflict }),
    },
    { headers },
  );
  if (hash && !remembered && !conflict) remember(response, request, id, restored ?? token);
  return response;
}

export async function POST(request: Request, { params }: Context) {
  try {
    checkOrigin(request);
    const { id } = await params;
    const { token, tokenHash, cookieHash, cookie } = credentials(request, id);
    const body = await readJson(request);
    // Only an explicit same-origin QR scan can recover a phone's existing credential.
    // Ordinary polls never return a token, even when the cookie matches.
    const scan = resume.safeParse(body);
    if (scan.success) {
      const event = await snapshot(id);
      if (event.jungle)
        return resumeJungle(
          request,
          id,
          event,
          scan.data.pending && signupToken(id, scan.data.pending),
        );
      if (
        request.headers.get('X-Valet-Club-Entry') === '1' &&
        event.club?.openRegistration?.publicTokenHash !== tokenHash
      ) {
        if (event.club?.openRegistration) {
          const view = playerRegistration(event, tokenHash);
          const response = NextResponse.json(view, { headers });
          if (view.status === 'pair' && !registrationIdentity(event, cookieHash))
            remember(response, request, id, token);
          return response;
        }
        if (!event.club?.enabled || !Object.values(event.club.tokens).includes(tokenHash))
          invalidClubLink();
        return NextResponse.json({ status: 'card' }, { headers });
      }
      if (openRegistration(event).publicTokenHash !== tokenHash) invalidClubLink();
      const known = registrationIdentity(event, cookieHash);
      const pending = !known && scan.data.pending ? signupToken(id, scan.data.pending) : undefined;
      const identity = known ?? registrationIdentity(event, pending?.hash);
      const credential = pending?.token ?? cookie;
      const restored =
        identity && (identity.member ? { memberToken: credential } : { pairToken: credential });
      const response = NextResponse.json(
        { ...playerRegistration(event, tokenHash, pending?.hash ?? cookieHash), ...restored },
        { headers },
      );
      if (identity && pending) remember(response, request, id, pending.token);
      return response;
    }
    const { requestId, recoveryKey, ...payload } = submission.parse(body);
    if (['register-jungle', 'rename-jungle', 'withdraw-jungle'].includes(String(payload.action))) {
      const input = jungleSignup.parse(payload);
      const joining = input.action === 'register-jungle';
      const issued = joining ? signupToken(id, proof.parse({ requestId, recoveryKey })) : undefined;
      const reason = joining
        ? '叢林盃報名'
        : input.action === 'rename-jungle'
          ? '更改姓名'
          : '取消報名';
      await mutateEvent(id, {
        action: 'club-signup',
        requestId,
        revision: 0,
        reason,
        input,
        tokenHash,
        cookieHash,
        newTokenHash: issued?.hash,
      });
      // A receipt (including one from before an archive, removal or reissue)
      // proves delivery only. Recheck the current link before disclosing anything.
      const event = await snapshot(id);
      if (!event.jungle?.registration) invalidClubLink();
      if (issued) {
        jungleRegistrationLink(event, tokenHash);
        if (jungleIdentityForSignup(event, cookieHash) && cookieHash !== issued.hash)
          return NextResponse.json(jungleSignupView(event, tokenHash, cookieHash), { headers });
        if (!jungleIdentityForSignup(event, issued.hash))
          throw new DomainError('報名已失效，請重新掃描公開報名 QR', 409, 'registration-revoked');
        const response = NextResponse.json(
          {
            ...jungleSignupView(event, issued.hash),
            personalToken: issued.token,
          },
          { headers },
        );
        remember(response, request, id, issued.token);
        return response;
      }
      if (input.action === 'withdraw-jungle') {
        if (jungleIdentityForSignup(event, tokenHash)) throw new DomainError('請重新核對報名', 409);
        return NextResponse.json({ status: 'withdrawn' }, { headers });
      }
      return NextResponse.json(jungleSignupView(event, tokenHash), { headers });
    }
    const input = playerRegistrationSchema.parse(payload);
    const joining = input.action === 'register-single' || input.action === 'register-pair';
    const issued =
      joining && recoveryKey
        ? signupToken(id, { requestId, recoveryKey })
        : joining || input.action === 'pick'
          ? issueClubToken()
          : undefined;
    const { event } = await mutateEvent(id, {
      action: 'club-signup',
      requestId,
      reason: '俱樂部自由報名',
      revision: 0,
      input,
      tokenHash,
      cookieHash,
      newTokenHash: issued?.hash,
    });
    const withdrawing = input.action === 'withdraw-single' || input.action === 'withdraw-pair';
    if (joining && openRegistration(event).publicTokenHash !== tokenHash) invalidClubLink();
    const identity = issued && registrationIdentity(event, issued.hash);
    if (joining && !identity) {
      // Restored phone or repeated requestId. Never hand out a token that was not committed.
      if (!registrationIdentity(event, cookieHash))
        throw new DomainError('此報名已送出，請重掃報名 QR 或洽裁判', 409);
      return NextResponse.json(playerRegistration(event, tokenHash, cookieHash), { headers });
    }
    const view = withdrawing
      ? { status: 'withdrawn' }
      : playerRegistration(event, joining ? issued!.hash : tokenHash);
    const response = NextResponse.json(
      {
        ...view,
        ...(identity &&
          (identity.member ? { memberToken: issued!.token } : { pairToken: issued!.token })),
      },
      { headers },
    );
    if (joining || (withdrawing && (!cookieHash || !registrationIdentity(event, cookieHash)))) {
      remember(response, request, id, joining ? issued!.token : '');
    }
    return response;
  } catch (error) {
    return errorResponse(error);
  }
}
