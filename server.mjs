import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual, createHash } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { createRequire, isBuiltin } from 'node:module';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { scoreGuess, validPoint } from './scoring.mjs';

const questions = JSON.parse(readFileSync(new URL('./questions.json', import.meta.url), 'utf8'));
if (!Array.isArray(questions) || questions.length < 1 || questions.length > 10) {
  throw new Error('questions.json must contain between 1 and 10 rounds.');
}
for (const question of questions) {
  question.fullCreditMiles ??= 10;
  question.zeroCreditMiles ??= 1000;
  if (typeof question.prompt !== 'string' || !question.prompt.trim() ||
      !validPoint(question.answer) || !Number.isFinite(question.fullCreditMiles) ||
      !Number.isFinite(question.zeroCreditMiles) || question.fullCreditMiles < 0 ||
      question.zeroCreditMiles <= question.fullCreditMiles) {
    throw new Error('Invalid question. Check the prompt, coordinates, and distance thresholds.');
  }
}

function openQuizDatabase(database) {
  if (!database || database === ':memory:') return null;
  if (!isBuiltin('node:sqlite')) {
    throw new Error('QUIZ_DB requires Node.js 22.13 or newer. Unset QUIZ_DB to run in memory on Node.js 20.');
  }
  const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
  const databasePath = resolve(database);
  mkdirSync(dirname(databasePath), { recursive: true });
  const db = new DatabaseSync(databasePath);
  db.exec('CREATE TABLE IF NOT EXISTS room (id INTEGER PRIMARY KEY, state TEXT NOT NULL)');
  return db;
}

export function createQuizServer({ database, password, secureCookies = false, basePath = '' } = {}) {
  basePath = basePath.replace(/\/$/, '');
  if (basePath && !/^(\/[\w-]+)+$/.test(basePath)) {
    throw new Error('BASE_PATH must be an absolute URL path such as /christ-map-tap.');
  }
  const db = openQuizDatabase(database);
  const save = db?.prepare('INSERT OR REPLACE INTO room (id, state) VALUES (1, ?)');
  const stored = db?.prepare('SELECT state FROM room WHERE id = 1').get();
  let room = stored ? JSON.parse(stored.state) : null;
  const questionVersion = createHash('sha256').update(JSON.stringify(questions)).digest('hex');
  const token = () => randomBytes(24).toString('hex');
  const hostKey = password || token();
  const hostSession = password
    ? createHash('sha256').update('quiz-host-session:' + hostKey).digest('hex') : token();
  const digest = value => createHash('sha256').update(value).digest();
  const matches = (a, b) => typeof a === 'string' && timingSafeEqual(digest(a), digest(b));
  function newRoom() {
    return { code: randomBytes(5).toString('hex'), phase: 'lobby', round: -1, players: [], guesses: [], questionVersion };
  }
  function commit(next) {
    save?.run(JSON.stringify(next));
    room = next;
  }
  if (!room || (room.phase === 'lobby' && room.questionVersion !== questionVersion)) {
    commit(room ? { ...room, questionVersion } : newRoom());
  }

  function view(state, host, player, admitted, code) {
    const base = { count: questions.length, host, admitted, player: player?.name ?? null };
    if (!host && !player) return { ...base, canJoin: admitted && state.phase === 'lobby' };
    const revealed = state.phase === 'revealed' || state.phase === 'finished';
    const question = questions[state.round];
    const current = state.guesses[state.round] ?? {};
    const players = state.players.map(({ id, name }) => {
      const entry = { id, name, submitted: Object.hasOwn(current, id) };
      if (!revealed) return entry;
      const total = state.guesses.reduce((sum, guesses, index) =>
        sum + scoreGuess(questions[index], guesses[id]).score, 0);
      return { ...entry, guess: current[id] ?? null, ...scoreGuess(question, current[id]),
        total, points: Math.floor((total + 50) / 100) };
    });
    return {
      ...base, code, phase: state.phase, round: state.round + 1,
      prompt: question?.prompt, answer: revealed ? question.answer : undefined,
      answerLabel: revealed ? question.answerLabel : undefined,
      players, ownGuess: player ? current[player.id] : undefined,
    };
  }

  const files = new Map([
    ['/', ['index.html', 'text/html']],
    ['/host', ['index.html', 'text/html']],
    ['/style.css', ['style.css', 'text/css']],
    ['/jumper-pattern.png', ['jumper-pattern.png', 'image/png']],
    ['/app.js', ['app.js', 'text/javascript']],
  ]);
  function fail(status, message) {
    throw Object.assign(new Error(message), { status });
  }
  async function body(request) {
    if (request.headers['content-type']?.split(';')[0] !== 'application/json') {
      fail(415, 'Expected a JSON request.');
    }
    let contents = '';
    request.setEncoding('utf8');
    for await (const chunk of request) {
      contents += chunk;
      if (contents.length > 4096) fail(413, 'Request too large.');
    }
    try {
      const value = JSON.parse(contents);
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
      return value;
    } catch {
      fail(400, 'Invalid request.');
    }
  }
  function setCookie(response, key, value) {
    const secure = secureCookies ? '; Secure' : '';
    response.setHeader('Set-Cookie', `${key}=${value}; Path=${basePath || '/'}; HttpOnly; SameSite=Strict; Max-Age=86400${secure}`);
  }
  function json(response, value, status = 200) {
    response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    response.end(JSON.stringify(value));
  }

  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url, 'http://localhost');
      if (basePath && url.pathname === basePath) {
        response.writeHead(308, { Location: basePath + '/' + url.search });
        return response.end();
      }
      const route = basePath && url.pathname.startsWith(basePath + '/')
        ? url.pathname.slice(basePath.length) : url.pathname;
      response.setHeader('X-Content-Type-Options', 'nosniff');
      response.setHeader('Referrer-Policy', 'same-origin');
      if (request.method === 'GET' && files.has(route)) {
        const [file, type] = files.get(route);
        response.writeHead(200, { 'Content-Type': type.startsWith('text/') ? type + '; charset=utf-8' : type, 'Cache-Control': 'no-cache' });
        return response.end(readFileSync(new URL('./public/' + file, import.meta.url)));
      }
      const input = request.method === 'POST' ? await body(request) : {};
      const cookies = Object.fromEntries((request.headers.cookie ?? '').split(';').map(part => part.trim().split('=')));
      const host = matches(cookies.quiz_host, hostSession);
      const player = room.players.find(entry => entry.session === cookies.quiz_player);
      const admitted = (url.searchParams.get('room') ?? input.code) === room.code;
      if (request.method === 'GET' && route === '/api/state') {
        if (room.questionVersion !== questionVersion) fail(409, 'Restore the question file used to start this quiz.');
        return json(response, view(room, host && url.searchParams.get('role') === 'host', player, admitted, host ? room.code : undefined));
      }
      if (request.method !== 'POST') fail(404, 'Page not found.');
      if (route === '/api/login') {
        if (!matches(input.password, hostKey)) fail(401, 'Incorrect host password.');
        setCookie(response, 'quiz_host', hostSession);
        return json(response, { ok: true });
      }
      if (room.questionVersion !== questionVersion) fail(409, 'Restore the question file used to start this quiz.');
      const next = structuredClone(room);
      if (route === '/api/join') {
        if (!admitted) fail(403, 'Open the join link shared by your host.');
        if (player) return json(response, { ok: true });
        if (room.phase !== 'lobby') fail(409, 'The lobby is closed.');
        const name = typeof input.name === 'string' ? input.name.trim() : '';
        if (!name || name.length > 24) fail(400, 'Enter a name up to 24 characters.');
        if (room.players.some(entry => entry.name.toLowerCase() === name.toLowerCase())) {
          fail(409, 'That name is already taken.');
        }
        const session = token();
        next.players.push({ id: token(), name, session });
        commit(next);
        setCookie(response, 'quiz_player', session);
      } else if (route === '/api/guess') {
        if (!player) fail(403, 'Join the quiz first.');
        if (room.phase !== 'open' || input.round !== room.round + 1) fail(409, 'This round is closed.');
        if (!validPoint(input.point)) fail(400, 'Choose a point on the map.');
        const guesses = next.guesses[room.round];
        if (Object.hasOwn(guesses, player.id)) fail(409, 'Your guess is already confirmed.');
        guesses[player.id] = { lat: input.point.lat, lng: input.point.lng };
        commit(next);
      } else if (route === '/api/host') {
        if (!host) fail(403, 'Sign in as host first.');
        if (input.phase !== room.phase || input.round !== room.round + 1) {
          fail(409, 'The room has moved on. Check the current round.');
        }
        if (input.action === 'reset') {
          if (!admitted) fail(409, 'The quiz has already changed. Refresh before resetting.');
          commit({ ...room, phase: 'lobby', round: -1, guesses: [] });
          return json(response, { ok: true });
        }
        if (input.action === 'remove' && room.phase === 'lobby') {
          next.players = next.players.filter(entry => entry.id !== input.id);
        } else if (input.action === 'advance') {
          switch (room.phase) {
            case 'lobby':
            case 'revealed':
              if (!room.players.length) fail(409, 'Wait for a player to join.');
              if (room.round + 1 === questions.length) {
                next.phase = 'finished';
                break;
              }
              next.round++;
              next.guesses.push({});
              next.phase = 'open';
              break;
            case 'open': next.phase = 'locked'; break;
            case 'locked': next.phase = 'revealed'; break;
            default: fail(409, 'This quiz has finished.');
          }
        } else {
          fail(400, 'That action is unavailable.');
        }
        commit(next);
      } else {
        fail(404, 'Page not found.');
      }
      json(response, { ok: true });
    } catch (error) {
      if (!error.status) console.error(error);
      if (!response.headersSent) json(response, { error: error.status ? error.message : 'Something went wrong.' }, error.status || 500);
      else response.end();
    }
  });

  server.on('close', () => db?.close());
  return { server, hostKey };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { server, hostKey } = createQuizServer({
    database: process.argv.includes('--fresh') ? ':memory:' : process.env.QUIZ_DB || undefined,
    password: process.env.HOST_PASSWORD,
    secureCookies: process.env.SECURE_COOKIES === '1',
    basePath: process.env.BASE_PATH,
  });
  server.listen(Number(process.env.PORT ?? 3000), process.env.HOST ?? '0.0.0.0', () => {
    const port = server.address().port;
    console.log(`Quiz ready at http://localhost:${port}/host`);
    if (!process.env.HOST_PASSWORD) console.log(`Host password: ${hostKey}`);
  });
}
