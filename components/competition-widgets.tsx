import { GitFork } from 'lucide-react';

export function MatchStatus({ state }: { state: string }) {
  return (
    <span className="badge match-status" data-state={state}>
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
