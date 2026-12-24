import { GitFork } from 'lucide-react';

export function MatchStatus({ state, className = '' }: { state: string; className?: string }) {
  return (
    <span className={`match-status ${className}`.trim()} data-state={state}>
      {state}
    </span>
  );
}

export function EmptyCompetition({ title }: { title: string }) {
  return (
    <section className="panel competition-empty">
      <GitFork size={30} aria-hidden />
      <h3>{title}</h3>
    </section>
  );
}
