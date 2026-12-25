import assert from 'node:assert/strict';

async function getCompetition(call, id) {
  const list = await call('/api/competitions');
  assert.equal(list.status, 200);
  const competition = list.body.competitions.find(c => c.id === id);
  assert.ok(competition);
  return competition;
}

export async function createSmokeStage(call, stage) {
  const created = await call('/api/competitions', 'POST', { name: stage.name, venue: stage.venue });
  assert.equal(created.status, 201);
  const competition = await getCompetition(call, created.body.id);
  assert.deepEqual(competition.stages, []);
  const added = await call(`/api/competitions/${competition.id}/stages`, 'POST', {
    stage: { ...stage, venue: '' },
    revision: competition.revision,
  });
  assert.equal(added.status, 201);
  assert.equal(added.headers.get('cache-control'), 'no-store');
  return { id: added.body.id, competitionId: competition.id };
}

export async function removeSmokeCompetition(call, competitionId, name, stageId) {
  const competition = await getCompetition(call, competitionId);
  assert.equal(competition.name, name);
  const stages = competition.stages.map(({ id, revision }) => ({ id, revision }));
  assert.ok(stages.every(stage => stage.id === stageId));
  const deleted = await call('/api/admin/competitions', 'DELETE', {
    competitions: [{ id: competitionId, confirmName: name, revision: competition.revision, stages }],
  });
  assert.equal(deleted.status, 200);
}
