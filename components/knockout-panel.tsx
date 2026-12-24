'use client';

import type { BridgeEvent } from '@/lib/model';
import { knockoutScore, matchName, sourceTeam } from '@/lib/knockout';
import { teamMatchScores } from '@/lib/scoring';

export function KnockoutPanel({
  event,
  busy,
  save,
}: {
  event: BridgeEvent;
  busy: boolean;
  save: (p: Record<string, unknown>) => Promise<boolean | undefined>;
}) {
  if (event.teamFormat !== 'knockout') return null;
  const seeds = event.participants.map((p) => p.id);
  const ko = event.knockout;
  if (seeds.length < 2) return <p>請先設定參賽名單。</p>;
  if (!ko)
    return (
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const data = new FormData(e.currentTarget);
          const fields = data.getAll('segments').map((s) => String(s).trim());
          const rounds = fields
            .slice(0, fields.findLastIndex(Boolean) + 1)
            .map((s) => ({ segments: s.split('+').map(Number) }));
          void save({
            action: 'knockout-config',
            seeds,
            rounds,
            thirdPlace: data.has('thirdPlace'),
            reason: '依名單種子序建立淘汰賽',
          });
        }}
      >
        {Array.from({ length: Math.ceil(Math.log2(seeds.length)) }, (_, i) => (
          <label className="field" key={i}>
            第 {i + 1} 輪副數（分節用 +）
            <input
              required={i === 0}
              name="segments"
              defaultValue="8"
              placeholder="留空略過後續輪次"
            />
          </label>
        ))}
        {seeds.length >= 4 && (
          <label>
            <input type="checkbox" name="thirdPlace" />
            季軍賽
          </label>
        )}
        <button className="button" disabled={busy}>
          依名單種子序建立對戰表
        </button>
      </form>
    );
  const projection = teamMatchScores(event);
  const name = (id?: string | null) =>
    event.participants.find((p) => p.id === id)?.name ?? (id === null ? '輪空' : '待定');
  return (
    <>
      {ko.rounds.map((round) =>
        round.matches.map((m) => {
          const score = knockoutScore(m, projection);
          const a = sourceTeam(ko, m.a),
            b = sourceTeam(ko, m.b);
          const decision = m.decision;
          const submit = (action: string, extra: object = {}) =>
            void save({
              action,
              matchId: m.id,
              reason: matchName(round, m) + ' 裁判操作',
              ...extra,
            });
          return (
            <section key={m.id} className="import-export-section">
              <h4>
                {matchName(round, m)} · {name(a)} / {name(b)}
              </h4>
              {a && b && (
                <>
                  <p>
                    {score.a} / {score.b} IMP · {score.complete ? '已收齊' : '收分中'}
                  </p>
                  {decision ? (
                    <div className="button-row">
                      <strong>勝方 {name(decision.winner)}</strong>
                      <button
                        className="button subtle"
                        disabled={busy}
                        onClick={() =>
                          submit('knockout-release', { published: !decision.published })
                        }
                      >
                        {decision.published ? '隱藏勝負' : '公開勝負'}
                      </button>
                      <button
                        className="button subtle"
                        disabled={busy || event.status === 'finished'}
                        onClick={() => submit('knockout-reopen')}
                      >
                        撤銷確認
                      </button>
                    </div>
                  ) : (
                    score.complete &&
                    (score.tied ? (
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          const data = new FormData(e.currentTarget);
                          void submit('knockout-overtime', {
                            boards: Number(data.get('boards')),
                            reason: '平手加賽',
                          });
                        }}
                      >
                        <label>
                          加賽副數
                          <input
                            type="number"
                            min={1}
                            max={16}
                            name="boards"
                            required
                            defaultValue={1}
                          />
                        </label>
                        <button className="button" disabled={busy}>
                          追加加賽
                        </button>
                      </form>
                    ) : (
                      <button
                        className="button"
                        disabled={busy}
                        onClick={() => submit('knockout-decide')}
                      >
                        確認勝負
                      </button>
                    ))
                  )}
                </>
              )}
            </section>
          );
        }),
      )}
    </>
  );
}
