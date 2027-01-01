import { ArrowRight, Check } from 'lucide-react';
import type { ReactNode } from 'react';

export function comparedBoards(completed: number, total: number) {
  return completed === total ? '已收齊' : `已比對 ${completed} / ${total} 副`;
}

export function MatchCard({
  title,
  progress,
  onOpen,
  children,
  bottom,
  className,
  ...attributes
}: {
  title: ReactNode;
  progress: ReactNode;
  onOpen?: () => void;
  children: ReactNode;
  bottom?: ReactNode;
  className?: string;
  'data-place'?: number;
  'data-state'?: string;
}) {
  return (
    <div className={className ? 'match-card ' + className : 'match-card'} {...attributes}>
      {onOpen ? (
        <button type="button" className="match-meta" aria-haspopup="dialog" onClick={onOpen}>
          <span>{title}</span> <span>{progress}</span>
        </button>
      ) : (
        <div className="match-meta">
          {title} <span>{progress}</span>
        </div>
      )}
      {children}
      {bottom && <div className="match-bottom">{bottom}</div>}
    </div>
  );
}

export function MatchTeam({
  away,
  name,
  onSelect,
  score,
  children,
  won,
  award,
  nameClass,
}: {
  away: boolean;
  name: string;
  onSelect?: () => void;
  score: ReactNode;
  children?: ReactNode;
  won?: boolean;
  award?: ReactNode;
  nameClass?: string;
}) {
  const label = (
    <>
      <strong className={nameClass} title={nameClass ? name : undefined}>
        {name}
      </strong>
      {children && <small>{children}</small>}
    </>
  );
  return (
    <div className={`match-team ${away ? 'team-away' : 'team-home'}${won ? ' won' : ''}`}>
      {onSelect ? (
        <button className="match-team-link" onClick={onSelect}>
          {label}
        </button>
      ) : (
        <div className="match-team-link">{label}</div>
      )}
      <b>
        {award ?? (won && <Check className="winner-tick" size={14} aria-label={'勝方 ' + name} />)}
        {score}
      </b>
    </div>
  );
}

export function MatchResultsLink({ onClick, dialog }: { onClick: () => void; dialog?: string }) {
  return (
    <button
      type={dialog ? 'button' : undefined}
      className="match-results-link"
      aria-haspopup={dialog ? 'dialog' : undefined}
      aria-label={dialog}
      onClick={onClick}
    >
      {dialog ? '分節明細' : '本場成績'} <ArrowRight size={14} />
    </button>
  );
}
