import { GitFork } from 'lucide-react';

export function MatchStatus({ state, badge = false }: { state: string; badge?: boolean }) {
  return (
    <span className={badge ? 'badge match-status' : 'match-status muted'} data-state={state}>
      {state}
    </span>
  );
}

export function EmptyCompetition({ title }: { title: string }) {
  return (
    <section className="panel empty compact competition-empty">
      <GitFork size={30} aria-hidden />
      <h3>{title}</h3>
    </section>
  );
}
