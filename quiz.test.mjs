import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { isBuiltin } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scoreGuess } from './scoring.mjs';
import { createQuizServer } from './server.mjs';
import questions from './questions.json' with { type: 'json' };

const london = { lat: 51.5074, lng: -0.1278 };

test('scoring handles perfect guesses, partial credit, distant misses and skipped rounds', () => {
  const question = { answer: london, fullCreditMiles: 10, zeroCreditMiles: 1000 };
  assert.deepEqual(scoreGuess(question, london), { miles: 0, score: 100 });
  const partial = scoreGuess(question, { lat: 50, lng: london.lng });
  assert.ok(partial.miles > 100 && partial.miles < 110);
  assert.equal(partial.score, 90);
  assert.equal(scoreGuess(question, { lat: -33.87, lng: 151.21 }).score, 0);
  assert.deepEqual(scoreGuess(question), { miles: null, score: 0 });
});

const persistent = isBuiltin('node:sqlite');
test('room lifecycle at the site root', { timeout: 20000 }, () => checkRoom(''));
test('room lifecycle under /christ-map-tap', { timeout: 20000 }, () => checkRoom('/christ-map-tap'));

async function checkRoom(basePath) {
  const directory = await mkdtemp(join(tmpdir(), 'map-tap-'));
  let server;
  let origin;
  async function start() {
    ({ server } = createQuizServer({ password: 'test-host-only', basePath,
      database: persistent ? join(directory, 'test.sqlite') : undefined }));
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    origin = 'http://127.0.0.1:' + server.address().port;
  }
  async function stop() {
    if (!server?.listening) return;
    const closed = once(server, 'close');
    server.close();
    await closed;
  }
  async function request(path, { data, cookie, expected = 200 } = {}) {
    const response = await fetch(origin + basePath + '/api/' + path, {
      method: data ? 'POST' : 'GET',
      headers: { ...(cookie && { Cookie: cookie }), ...(data && { 'Content-Type': 'application/json' }) },
      body: data && JSON.stringify(data),
    });
    const value = await response.json();
    assert.equal(response.status, expected, JSON.stringify(value));
    if (response.headers.has('set-cookie')) {
      assert.ok(response.headers.get('set-cookie').includes('Path=' + (basePath || '/') + ';'));
    }
    return { value, cookie: response.headers.get('set-cookie')?.split(';')[0] };
  }
  try {
    await start();
    for (const route of ['/', '/host']) {
      const url = new URL(origin + basePath + route);
      const page = await fetch(url);
      assert.equal(page.status, 200);
      const html = await page.text();
      for (const asset of ['./app.js', './style.css']) {
        assert.ok(html.includes('"' + asset + '"'));
        assert.equal((await fetch(new URL(asset, url))).status, 200);
      }
    }
    assert.equal((await fetch(origin + basePath + '/jumper-pattern.png')).headers.get('content-type'), 'image/png');
    if (basePath) {
      const bare = await fetch(origin + basePath + '?room=abc', { redirect: 'manual' });
      assert.equal(bare.status, 308);
      assert.equal(bare.headers.get('location'), basePath + '/?room=abc');
      assert.equal((await fetch(origin + '/api/state')).status, 200);
    }
    const { cookie: host } = await request('login', { data: { password: 'test-host-only' } });
    const hostState = () => request('state?role=host', { cookie: host }).then(result => result.value);
    const { code } = await hostState();
    const guests = await Promise.all(Array.from({ length: 20 }, (_, index) =>
      request('join', { data: { code, name: 'Player ' + (index + 1) } })));
    assert.equal((await hostState()).players.length, 20);
    const advance = (phase, round) => request('host', { cookie: host, data: { action: 'advance', phase, round } });
    const opening = questions[0];
    await advance('lobby', 0);
    await request('join', { data: { code, name: 'Late join' }, expected: 409 });
    await Promise.all(guests.slice(0, 19).map(({ cookie }) =>
      request('guess', { cookie, data: { round: 1, point: opening.answer } })));
    const open = await hostState();
    assert.equal(open.prompt, opening.prompt);
    assert.equal(open.answer, undefined);
    assert.equal(open.answerLabel, undefined);
    assert.equal(open.players.filter(player => player.submitted).length, 19);
    assert.ok(open.players.every(player => player.guess === undefined));
    await request('guess', { cookie: guests[0].cookie, data: { round: 1, point: opening.answer }, expected: 409 });
    if (persistent) {
      await stop();
      await start();
    }
    const { value: recovered } = await request('state', { cookie: guests[0].cookie });
    assert.deepEqual(recovered.ownGuess, opening.answer);
    assert.ok(recovered.players.every(player => player.guess === undefined));
    await advance('open', 1);
    await request('guess', { cookie: guests[19].cookie, data: { round: 1, point: opening.answer }, expected: 409 });
    assert.equal((await hostState()).answer, undefined);
    assert.equal((await hostState()).answerLabel, undefined);
    await advance('locked', 1);
    const reveal = await hostState();
    assert.deepEqual(reveal.answer, opening.answer);
    assert.equal(reveal.answerLabel, 'Bethlehem, Palestine');
    assert.equal(reveal.players.find(player => player.name === 'Player 1').total, 100);
    assert.equal(reveal.players.find(player => player.name === 'Player 20').score, 0);
    await advance('revealed', 1);
    for (const [index, question] of questions.entries()) {
      if (index === 0) continue;
      const round = index + 1;
      assert.equal((await hostState()).prompt, question.prompt);
      await request('guess', { cookie: guests[0].cookie, data: { round, point: question.answer } });
      await advance('open', round);
      await advance('locked', round);
      const result = await hostState();
      assert.deepEqual(result.answer, question.answer);
      assert.ok(question.answerLabel);
      assert.equal(result.answerLabel, question.answerLabel);
      assert.equal(result.players.find(player => player.name === 'Player 1').total, round * 100);
      await advance('revealed', round);
    }
    const finished = await hostState();
    assert.equal(finished.phase, 'finished');
    assert.equal(finished.players.find(player => player.name === 'Player 1').points, questions.length);
    const reset = { action: 'reset', code, phase: 'finished', round: questions.length };
    await request('host', { cookie: guests[0].cookie, data: reset, expected: 403 });
    await request('host', { cookie: host, data: reset });
    const lobby = await hostState();
    assert.equal(lobby.phase, 'lobby');
    assert.equal(lobby.round, 0);
    assert.equal(lobby.players.length, 20);
    assert.ok(lobby.players.every(player => !player.submitted));
    assert.equal(lobby.code, code);
    const { value: returningPlayer } = await request('state?room=' + code, { cookie: guests[0].cookie });
    assert.equal(returningPlayer.player, 'Player 1');
    assert.equal(returningPlayer.phase, 'lobby');
    await advance('lobby', 0);
    await advance('open', 1);
    await advance('locked', 1);
    assert.ok((await hostState()).players.every(player => player.total === 0 && player.guess === null));
  } finally {
    await stop();
    await rm(directory, { recursive: true, force: true });
  }
}
