import type { Seat } from './model';

export const seatNames: Record<Seat, string> = { N: '北', E: '東', S: '南', W: '西' };
export const sideNames = { NS: '南北', EW: '東西' };
export const sideCodes = { NS: 'NS', EW: 'EW' };

// Match whole tokens so URLs, filenames and movement codes like EW-R0505.ROV stay intact.
export function publicDirectionText(text: string) {
  return text.replace(/(?:(?<=\p{Script=Han}) )?[\w./?&=#%+-]+(?: (?=\p{Script=Han}))?/gu, token => {
    const label = token.trim();
    if (!/^(NS|EW)([/-](NS|EW))?$/.test(label)) return token;
    return label.replaceAll('NS', sideNames.NS).replaceAll('EW', sideNames.EW);
  });
}

export const vulNames: Record<string, string> = {
  None: '雙方無身價',
  NS: '南北有身價',
  EW: '東西有身價',
  All: '雙方有身價',
};
