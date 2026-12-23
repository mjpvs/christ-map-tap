const byId = id => document.getElementById(id);
const heading = byId('heading');
const details = byId('details');
const panel = byId('map-panel');
const mapActions = byId('map-actions');
const mapStatus = byId('map-status');
const status = byId('status');
const baseUrl = new URL('./', import.meta.url);
const isHost = location.pathname === new URL('host', baseUrl).pathname;
const code = new URLSearchParams(location.search).get('room') ?? '';
const stateUrl = new URL('api/state', baseUrl);
stateUrl.search = new URLSearchParams({ role: isHost ? 'host' : 'player', room: code });
const world = { center: [0, 15], zoom: 1, bearing: 0, pitch: 0 };
const guessLinks = 'guess-links';
let state;
let snapshot;
let busy = false;
let revision = 0;
let connectionLost = false;
let map;
let stylePromise;
let mapRequest = 0;
let mapScene;
let draft;
let confirm;
let markers = [];

function el(tag, value, className) {
  const node = document.createElement(tag);
  if (value != null) node.textContent = value;
  if (className) node.className = className;
  return node;
}
function button(label, handler, secondary = false) {
  const node = el('button', label, secondary ? 'secondary' : '');
  node.type = 'button';
  node.addEventListener('click', handler);
  return node;
}
async function refresh(fromPoll = false) {
  const startedAt = revision;
  const response = await fetch(stateUrl, { cache: 'no-store' });
  const next = await response.json();
  if (fromPoll && (busy || revision !== startedAt)) return;
  if (!response.ok) throw new Error(next.error);
  if (connectionLost) {
    connectionLost = false;
    status.textContent = '';
  }
  const serialized = JSON.stringify(next);
  if (snapshot !== serialized) {
    if (next.round !== state?.round) draft = null;
    state = next;
    snapshot = serialized;
    render();
  }
}
async function poll() {
  try {
    if (!busy) await refresh(true);
  } catch (error) {
    connectionLost = true;
    status.textContent = error.message + ' Retrying…';
  } finally {
    setTimeout(poll, 1000);
  }
}
async function act(path, input, control) {
  if (busy) return;
  busy = true;
  revision++;
  control.disabled = true;
  status.textContent = '';
  try {
    const response = await fetch(new URL('api/' + path, baseUrl), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error);
    await refresh();
  } catch (error) {
    status.textContent = error.message;
  } finally {
    busy = false;
    control.disabled = false;
  }
}
function hostAction(action, control, id) {
  act('host', { action, id, code: state.code, phase: state.phase, round: state.round }, control);
}
function form(label, type, autocomplete, buttonText, handler) {
  const node = el('form');
  const input = el('input');
  Object.assign(input, { type, autocomplete, required: true, id: 'quiz-input' });
  input.maxLength = type === 'password' ? 512 : 24;
  const caption = el('label', label);
  caption.htmlFor = input.id;
  const submit = el('button', buttonText);
  node.append(caption, input, submit);
  node.addEventListener('submit', event => {
    event.preventDefault();
    handler(input.value, submit);
  });
  return node;
}
function title(text, description) {
  heading.replaceChildren(el('h1', text));
  if (description) heading.append(el('p', description, 'muted'));
}
function joinLink() {
  const url = new URL(baseUrl);
  url.searchParams.set('room', state.code);
  const link = el('input');
  Object.assign(link, { value: url.href, readOnly: true, id: 'join-link' });
  const label = el('label', 'Player join link');
  label.htmlFor = link.id;
  const copy = button('Copy link', async () => {
    link.select();
    try {
      await navigator.clipboard.writeText(link.value);
      status.textContent = 'Join link copied.';
    } catch {
      status.textContent = 'Join link selected. Copy it with your keyboard.';
    }
  }, true);
  const group = el('div', null, 'join-link');
  group.append(label, link, copy);
  heading.append(group);
}
function roster() {
  const list = el('ul', null, 'roster');
  for (const player of state.players) {
    const row = el('li');
    row.append(el('strong', player.name));
    if (state.phase === 'lobby' && state.host) {
      const remove = button('Remove', event => hostAction('remove', event.currentTarget, player.id), true);
      remove.setAttribute('aria-label', 'Remove ' + player.name);
      row.append(remove);
    } else if (state.phase !== 'lobby') {
      row.append(el('span', player.submitted ? 'Submitted' : state.phase === 'open' ? 'Waiting' : 'Missed',
        player.submitted ? 'submitted' : 'muted'));
    }
    list.append(row);
  }
  details.append(list);
}
function scoreboard() {
  const finished = state.phase === 'finished';
  const players = [...state.players].sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
  const table = el('table');
  const header = table.createTHead().insertRow();
  for (const label of finished ? ['Player', 'Total', 'Points'] : ['Player', 'Distance', 'Round', 'Total']) {
    header.append(el('th', label));
  }
  const rows = table.createTBody();
  for (const player of players) {
    const row = rows.insertRow();
    const number = state.players.findIndex(entry => entry.id === player.id) + 1;
    const name = player.guess && !finished ? number + '. ' + player.name : player.name;
    const nameCell = row.insertCell();
    if (player.guess && !finished) {
      nameCell.append(button(name, () => map?.easeTo({
        center: [player.guess.lng, player.guess.lat], zoom: Math.max(map.getZoom(), 5),
      }), true));
    } else {
      nameCell.textContent = name;
    }
    if (!finished) {
      row.insertCell().textContent = player.miles === null ? 'Missed' : Math.round(player.miles).toLocaleString() + ' mi';
      row.insertCell().textContent = player.score;
    }
    row.insertCell().textContent = player.total + ' / ' + state.count * 100;
    if (finished) row.insertCell().textContent = player.points + ' / 10';
  }
  details.append(table);
}
function render() {
  byId('identity').textContent = state.host ? 'Host' : state.player ?? '';
  details.hidden = true;
  details.replaceChildren();
  const signedIn = state.host || (!isHost && state.player);
  const scene = signedIn && state.phase === 'revealed' ? 'reveal:' + state.round :
    signedIn && !state.host && ['open', 'locked'].includes(state.phase) ? 'guess:' + state.round : null;
  panel.hidden = !scene;
  if (scene !== mapScene) {
    mapScene = scene;
    const request = ++mapRequest;
    clearMarkers();
    updateGuessLinks();
    if (scene) queueMicrotask(() => {
      if (request === mapRequest) showMap(scene, request);
    });
  }
  if (!signedIn) {
    if (isHost) {
      title('Host sign-in');
      heading.append(form('Host password', 'password', 'current-password', 'Sign in',
        (password, control) => act('login', { password }, control)));
    } else if (state.canJoin) {
      title('Join the quiz');
      heading.append(form('Display name', 'text', 'nickname', 'Join quiz',
        (name, control) => act('join', { name, code }, control)));
    } else {
      title(state.admitted ? 'The lobby is closed' : 'Join the quiz',
        state.admitted ? 'If you already joined, reopen the link in the same browser.' : 'Open the join link from your host.');
    }
    return;
  }
  const submitted = state.players.filter(player => player.submitted).length;
  const phase = state.phase;
  if (phase === 'lobby') {
    title(state.host ? 'Quiz lobby' : 'You’re in, ' + state.player, state.host ?
      state.players.length + ' joined' : 'Waiting for the host to start.');
    if (state.host) joinLink();
  } else if (phase === 'finished') {
    title('Final results');
  } else {
    const description = phase === 'revealed' ? 'Round results' : state.host ?
      submitted + ' of ' + state.players.length + ' submitted' :
      phase === 'locked' ? 'Answers locked. Waiting for the reveal.' :
      state.ownGuess ? 'Guess confirmed. Waiting for the reveal.' : 'Tap the map to place your guess.';
    title(state.prompt, 'Question ' + state.round + ' of ' + state.count + ' · ' + description);
  }
  if (state.host) {
    const actions = el('div', null, 'host-actions');
    if (phase !== 'finished') {
      const labels = { lobby: 'Start quiz', open: 'Lock answers', locked: 'Reveal results',
        revealed: state.round === state.count ? 'Show final results' : 'Next question' };
      const advance = button(labels[phase], event => {
        if (phase === 'open' && !window.confirm(
          'Lock answers? Players can no longer submit guesses for this round. Missing guesses will score 0.'
        )) return;
        hostAction('advance', event.currentTarget);
      });
      advance.disabled = phase === 'lobby' && !state.players.length;
      actions.append(advance);
    }
    actions.append(button('Reset quiz', event => {
      if (window.confirm('Reset the quiz? Everyone will return to the lobby. Guesses and scores will be cleared.')) {
        hostAction('reset', event.currentTarget);
      }
    }, true));
    heading.append(actions);
  }
  if (phase === 'revealed' || phase === 'finished' || state.host || phase === 'lobby') {
    details.hidden = false;
    if (phase === 'revealed' || phase === 'finished') scoreboard();
    else roster();
  }
  if (scene) {
    renderMapActions();
    if (scene.startsWith('guess') && map) drawGuess();
  }
}
async function loadStyle() {
  const response = await fetch('https://tiles.openfreemap.org/styles/positron');
  if (!response.ok) throw new Error('Could not load the map style.');
  const style = await response.json();
  style.layers = style.layers.filter(layer => layer.type !== 'symbol');
  style.sources[guessLinks] = { type: 'geojson', data: { type: 'FeatureCollection', features: [] } };
  style.layers.push({
    id: guessLinks,
    type: 'line',
    source: guessLinks,
    paint: {
      'line-color': '#1c5090',
      'line-width': 2,
      'line-opacity': 0.75,
      'line-dasharray': [2, 2],
    },
  });
  return style;
}
async function showMap(scene, request) {
  mapStatus.textContent = map ? '' : 'Loading map…';
  try {
    if (!window.maplibregl) throw new Error('MapLibre could not be loaded. Reload this page.');
    if (!map) {
      stylePromise ??= loadStyle();
      const style = await stylePromise;
      if (request !== mapRequest) return;
      map = new window.maplibregl.Map({
        container: 'map', style, ...world, maxZoom: 16,
        dragRotate: false, pitchWithRotate: false, touchPitch: false,
      });
      map.touchZoomRotate.disableRotation();
      map.once('load', updateGuessLinks);
      new ResizeObserver(() => map.resize()).observe(byId('map'));
      map.addControl(new window.maplibregl.NavigationControl({ showCompass: false }));
      map.on('click', event => {
        if (state.host || state.phase !== 'open' || state.ownGuess || busy) return;
        const point = event.lngLat.wrap();
        draft = { lng: point.lng, lat: point.lat };
        drawGuess();
        confirm.disabled = false;
      });
      map.on('error', () => {
        if (!panel.hidden) mapStatus.textContent = 'Some map data could not load. Try zooming again.';
      });
    }
    if (request !== mapRequest) return;
    mapStatus.textContent = '';
    map.resize();
    map.jumpTo(world);
    if (scene.startsWith('reveal')) {
      addMarker(state.answer, '★', 'answer', state.answerLabel || 'Correct answer');
      state.players.forEach((player, index) => {
        if (player.guess) addMarker(player.guess, index + 1, 'guess', player.name);
      });
      fitGuesses();
    } else {
      drawGuess();
    }
  } catch (error) {
    stylePromise = null;
    if (request !== mapRequest) return;
    mapStatus.replaceChildren(document.createTextNode(error.message + ' '),
      button('Retry map', () => showMap(scene, ++mapRequest), true));
  }
}
function clearMarkers() {
  for (const marker of markers) marker.remove();
  markers = [];
}
function updateGuessLinks() {
  const source = map?.getSource(guessLinks);
  if (!source) return;
  const features = [];
  if (mapScene?.startsWith('reveal')) {
    for (const { guess } of state.players) {
      if (!guess) continue;
      const answer = state.answer;
      const delta = answer.lng - guess.lng;
      const start = [guess.lng, guess.lat];
      const end = [answer.lng, answer.lat];
      let geometry = { type: 'LineString', coordinates: [start, end] };
      if (Math.abs(delta) > 180) {
        // Split at the date line so nearby guesses on opposite sides connect locally.
        const edge = delta > 0 ? -180 : 180;
        const wrappedAnswer = answer.lng + 2 * edge;
        const span = wrappedAnswer - guess.lng;
        if (span === 0) {
          geometry.coordinates = [start, [guess.lng, answer.lat]];
        } else {
          const latitude = guess.lat + (answer.lat - guess.lat) * (edge - guess.lng) / span;
          geometry = { type: 'MultiLineString', coordinates: [[start, [edge, latitude]], [[-edge, latitude], end]] };
        }
      }
      features.push({ type: 'Feature', properties: {}, geometry });
    }
  }
  source.setData({ type: 'FeatureCollection', features });
}
function addMarker(point, label, kind, title) {
  const node = el('div', label, 'pin ' + kind);
  node.title = title;
  node.setAttribute('aria-label', title);
  markers.push(new window.maplibregl.Marker({ element: node }).setLngLat([point.lng, point.lat]).addTo(map));
}
function drawGuess() {
  clearMarkers();
  const point = state.ownGuess ?? draft;
  if (point) addMarker(point, '●', 'guess', state.ownGuess ? 'Confirmed guess' : 'Your guess');
}
function fitGuesses() {
  if (!map) return;
  const points = [state.answer, ...state.players.map(player => player.guess).filter(Boolean)];
  const longitudes = points.map(point => point.lng).sort((a, b) => a - b);
  let largestGap = -1;
  let west = longitudes[0];
  for (let i = 0; i < longitudes.length; i++) {
    const next = longitudes[i + 1] ?? longitudes[0] + 360;
    if (next - longitudes[i] > largestGap) {
      largestGap = next - longitudes[i];
      west = next > 180 ? next - 360 : next;
    }
  }
  const latitudes = points.map(point => point.lat);
  map.fitBounds([[west, Math.min(...latitudes)], [west + 360 - largestGap, Math.max(...latitudes)]],
    { padding: 44, maxZoom: 9, duration: 0 });
}
function renderMapActions() {
  mapActions.replaceChildren();
  if (state.phase === 'revealed') {
    mapActions.append(el('span', '★ ' + (state.answerLabel || 'Correct answer'), 'map-legend'),
      button('Fit all guesses', fitGuesses, true));
  } else if (state.phase === 'open' && !state.ownGuess) {
    confirm = button('Confirm guess', event =>
      act('guess', { round: state.round, point: draft }, event.currentTarget));
    confirm.disabled = !draft;
    mapActions.append(confirm);
  }
}

poll();
