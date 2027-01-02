import type { z } from 'zod';
import type { BridgeEvent, createSchema } from '../model';
import { setupOpenRegistration } from '../mutations/club-registration';
import { issueClubToken } from '../club-token';
import { issueJungleRegistration } from '../mutations/jungle-registration';
import { buildEvent } from './base-event';

export function createEvent(input: z.input<typeof createSchema>, id?: string): BridgeEvent {
  return createStage(input, id).event;
}

export function createStage(input: z.input<typeof createSchema>, id: string = crypto.randomUUID()) {
  const event = buildEvent(input, id);
  if (input.jungleOpenRegistration) {
    const { token, hash } = issueClubToken();
    issueJungleRegistration(event, hash);
    return { event, publicToken: token };
  }
  if (input.clubOpenRegistrationMaxPairs === undefined) return { event };
  const { token, hash } = issueClubToken();
  setupOpenRegistration(event, input.clubOpenRegistrationMaxPairs, hash);
  return { event, publicToken: token };
}
