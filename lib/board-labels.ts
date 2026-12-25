import type { Seat } from './model';

export const seatNames: Record<Seat, string> = { N: '北', E: '東', S: '南', W: '西' };
export const sideNames = { NS: '南北', EW: '東西' };
export const sideCodes = { NS: 'NS', EW: 'EW' };
export const vulNames: Record<string, string> = {
  None: '雙方無身價',
  NS: '南北有身價',
  EW: '東西有身價',
  All: '雙方有身價',
};
