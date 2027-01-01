import { SuitSymbol } from './suit-symbol';
const suits = {
  s: { symbol: '♠', label: '黑桃', red: false },
  h: { symbol: '♥', label: '紅心', red: true },
  d: { symbol: '♦', label: '方塊', red: true },
  c: { symbol: '♣', label: '梅花', red: false },
} as const;

const countOrScoreUnit = /^[\t\p{Zs}]*(?:[墩張號分副點%％]|IMP|MP|VP)/iu;

function commentParts(text: string) {
  const parts = text.split(/(![shdc])/gi);
  // Even parts follow suit tokens. Formatting in order keeps both ranks in !s10!h10.
  for (let i = 2; i < parts.length; i += 2) {
    if (!/^(?:10|１０)/.test(parts[i]) || /\p{Nd}$/u.test(parts[i - 2])) continue;
    const rest = parts[i].slice(2);
    if (/^(?:\p{Nd}|,\p{Nd}{3})/u.test(rest) || countOrScoreUnit.test(rest)) continue;
    // A period can start a decimal (10.5) or separate the next bid (!s10.4!h).
    if (/^[.．]\p{Nd}/u.test(rest)) {
      const nextBid = rest.slice(1) + (parts[i + 1] ?? '');
      if (!/^[1-7](?:NT|![shdc])/i.test(nextBid)) continue;
    }
    parts[i] = 'T' + rest;
  }
  return parts;
}

/** Render shorthand as React text nodes, never interpret user content as HTML. */
export function CommentText({ text }: { text: string }) {
  return (
    <>
      {commentParts(text).map((part, index) => {
        if (index % 2 === 0) return part;
        const suit = suits[part[1].toLowerCase() as keyof typeof suits];
        return (
          <span
            key={index}
            data-suit={part[1].toUpperCase()}
            className={`discussion-suit${suit.red ? ' discussion-suit-red' : ''}`}
          >
            <SuitSymbol suit={part[1].toUpperCase()} label={suit.label} />
          </span>
        );
      })}
    </>
  );
}
