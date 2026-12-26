import { sideNames } from '@/lib/board-labels';

// Generated schedule notes and older audit descriptions use the data codes.
// Keep the stored text, import headers and user-entered names unchanged.
export function directionLabels(text: string) {
  return text.replace(/\bNS\b/g, sideNames.NS).replace(/\bEW\b/g, sideNames.EW);
}
