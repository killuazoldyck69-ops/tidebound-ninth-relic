// Tidebound controller: renders engine state, handles mouse + keyboard,
// runs Sister Vane's turn one visible step at a time, and provides the
// ?shot=title|table|victory|defeat scenes used for screenshots.
import { LANES, SUITS, KEYWORD_HELP, byId } from './data.js';
import {
  newGame, beginDuel, startTurn, canPlay, playCard, attack, legalAttacks,
  aiStep, score, log,
} from './engine.js';
import { sfx } from './audio.js';

const app = document.getElementById('app');
const status = document.getElementById('status');
const params = new URLSearchParams(location.search);
const shot = params.get('shot');

let state = newGame(Number(params.get('seed')) || 20261218);
let selectedHand = -1;   // index into player hand
let selectedLane = -1;   // your ready creature chosen to attack
let showHelp = false;
let aiTimer = null;

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// --- Interactive feedback layer: particles, floating numbers, shake. ---
const fx = document.createElement('div');
fx.id = 'fx'; fx.setAttribute('aria-hidden', 'true');
document.body.appendChild(fx);
const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

function burst(x, y, kind = 'gold', count = 14) {
  if (reducedMotion()) return;
  for (let i = 0; i < count; i++) {
    const dot = document.createElement('span');
    dot.className = `particle ${kind}`;
    const angle = Math.random() * Math.PI * 2;
    const dist = 34 + Math.random() * 74;
    dot.style.left = `${x}px`; dot.style.top = `${y}px`;
    dot.style.setProperty('--dx', `${Math.cos(angle) * dist}px`);
    dot.style.setProperty('--dy', `${Math.sin(angle) * dist - 26}px`);
    dot.style.setProperty('--spin', `${(Math.random() - 0.5) * 320}deg`);
    dot.style.animationDelay = `${Math.random() * 70}ms`;
    fx.appendChild(dot);
    setTimeout(() => dot.remove(), 950);
  }
}
function centerOf(el) {
  if (!el) return { x: innerWidth / 2, y: innerHeight / 3 };
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}
function floatAt(el, text, cls = '') {
  const { x, y } = centerOf(el);
  const div = document.createElement('div');
  div.className = `floatnum ${cls}`; div.textContent = text;
  div.style.left = `${x + (Math.random() - 0.5) * 36}px`; div.style.top = `${y - 18}px`;
  fx.appendChild(div);
  setTimeout(() => div.remove(), 1250);
}
function shake(big = false) {
  if (reducedMotion()) return;
  document.body.classList.remove('shake', 'shake-big');
  void document.body.offsetWidth; // restart the animation
  document.body.classList.add(big ? 'shake-big' : 'shake');
  setTimeout(() => document.body.classList.remove('shake', 'shake-big'), 480);
}
function denied(el) {
  sfx.invalid();
  if (el) { el.classList.remove('denied'); void el.offsetWidth; el.classList.add('denied'); }
}
function turnBanner(text) {
  const div = document.createElement('div');
  div.className = 'turn-banner'; div.textContent = text;
  fx.appendChild(div);
  setTimeout(() => div.remove(), 1400);
}
// Snapshot life/creature HP before an action; after re-render, show exactly
// what changed as floating numbers + particles on the affected card/keeper.
function snapshot() {
  const creatures = new Map();
  for (const side of ['player', 'foe']) state[side].lanes.forEach((c, lane) => {
    if (c) creatures.set(c.uid, { hp: c.hp, side, lane });
  });
  return { player: state.player.life, foe: state.foe.life, creatures };
}
function diffFx(before) {
  if (!before) return 0;
  let worst = 0;
  for (const side of ['player', 'foe']) {
    const delta = state[side].life - before[side];
    if (!delta) continue;
    const el = app.querySelector(`[data-keeper="${side}"]`);
    floatAt(el, delta > 0 ? `+${delta}` : `${delta}`, delta > 0 ? 'heal' : 'hurt');
    const { x, y } = centerOf(el);
    burst(x, y, delta > 0 ? 'heal' : 'ember', delta > 0 ? 16 : 22);
    if (delta < 0) { worst = Math.max(worst, -delta); el?.classList.add('hit-flash'); }
  }
  const now = new Map();
  for (const side of ['player', 'foe']) state[side].lanes.forEach((c, lane) => {
    if (c) now.set(c.uid, { hp: c.hp, side, lane });
  });
  for (const [uid, was] of before.creatures) {
    const cur = now.get(uid);
    const delta = (cur ? cur.hp : 0) - was.hp;
    if (!delta) continue;
    const el = app.querySelector(`[data-creature="${was.side}:${was.lane}"]`)
      || app.querySelector(`[data-lane="${was.lane}"]`);
    floatAt(el, delta > 0 ? `+${delta}` : `${delta}`, delta > 0 ? 'heal' : '');
    const { x, y } = centerOf(el);
    burst(x, y, delta > 0 ? 'heal' : 'ember', cur ? 14 : 30);
    if (delta < 0) { worst = Math.max(worst, -delta); el?.classList.add('hit-flash'); }
    if (!cur) floatAt(el, '✦', 'heal');
  }
  if (worst >= 5) shake(worst >= 8);
  return worst;
}
function celebrate(won) {
  const kind = won ? 'gold' : 'tide';
  for (let i = 0; i < 5; i++) {
    setTimeout(() => burst(innerWidth * (0.2 + i * 0.15), innerHeight * (0.3 + (i % 2) * 0.18), kind, 26), i * 130);
  }
}

function cardHtml(held, opts = {}) {
  const c = held.card ?? held;
  const suit = SUITS[c.suit];
  const atk = opts.atk ?? c.atk;
  const hp = opts.hp ?? c.hp;
  const classes = ['card', opts.small ? 'small' : '', opts.cls || ''].join(' ');
  const stats = c.kind === 'creature'
    ? `<div class="stats"><span class="stat atk" title="Attack">${atk}</span>
       <span class="keywords">${(c.keywords || []).join(' · ')}</span>
       <span class="stat hp${hp < (opts.maxHp ?? c.hp) ? ' hurt' : ''}" title="Health">${hp}</span></div>`
    : `<div class="stats"><span class="keywords">${c.spell.toUpperCase()} SPELL</span></div>`;
  const statText = c.kind === 'creature' ? ` Attack ${atk}, health ${hp}.` : '';
  return `<button type="button" class="${classes}" data-suit="${c.suit}" ${opts.attrs || ''}
      ${opts.pressed != null ? `aria-pressed="${opts.pressed}"` : ''}
      aria-label="${esc(c.name)}, ${suit.label} ${c.kind}, cost ${c.cost}.${statText} ${esc(c.text)}">
    <span class="cost">${c.cost}</span>
    <span class="suit-glyph" style="color:${suit.color}" title="${suit.label}">${suit.glyph}</span>
    ${opts.ward ? '<span class="ward-badge">WARD</span>' : ''}
    <h4>${esc(c.name)}</h4>
    <div class="art ${c.suit}">${c.glyph}</div>
    <div class="type">${suit.label} ${c.kind}${opts.blessed ? ' · blessed +1' : ''}</div>
    <div class="text">${esc(c.text)}</div>
    ${stats}
  </button>`;
}

function creatureHtml(creature, side, lane) {
  if (!creature) return `<div class="empty-slot" title="Empty lane">${LANES[lane].glyph}</div>`;
  const mine = side === 'player';
  const canAttack = mine && legalAttacks(state, 'player', lane).length > 0;
  const isTarget = selectedLane >= 0 && !mine
    && legalAttacks(state, 'player', selectedLane).some((t) => t.lane === lane);
  const spellTarget = selectedHand >= 0 && needsTarget(state.player.hand[selectedHand]?.card)
    && (state.player.hand[selectedHand].card.spell === 'buff' ? mine : true);
  const cls = [
    canAttack ? 'ready' : '',
    creature.exhausted ? 'exhausted' : '',
    selectedLane === lane && mine ? 'selected' : '',
    isTarget || spellTarget ? 'targetable' : '',
  ].join(' ');
  return cardHtml(creature, {
    small: true, cls, atk: creature.atk, hp: creature.hp, maxHp: creature.maxHp,
    blessed: creature.blessed, ward: creature.wardUp,
    attrs: `data-creature="${side}:${lane}"`,
  });
}

function needsTarget(card) {
  return card && card.kind === 'spell' && (card.spell === 'damage' || card.spell === 'buff');
}

function keeperHtml(side) {
  const k = state[side];
  const mine = side === 'player';
  const faceTarget = selectedLane >= 0 && !mine
    && legalAttacks(state, 'player', selectedLane).some((t) => t.lane === null);
  const spellFace = selectedHand >= 0 && !mine
    && state.player.hand[selectedHand]?.card.spell === 'damage';
  const pips = Array.from({ length: 7 }, (_, i) =>
    `<span class="pip${i < k.energy ? ' on' : ''}"></span>`).join('');
  return `<div class="keeper${faceTarget || spellFace ? ' targetable' : ''}${k.life <= 6 && state.phase === 'play' ? ' low' : ''}"
      data-keeper="${side}" role="button" tabindex="0"
      aria-pressed="${!!(faceTarget || spellFace)}"
      aria-label="${esc(k.name)}, ${Math.max(0, k.life)} life, ${k.energy} of ${k.maxEnergy} energy${faceTarget || spellFace ? '. Activate to target.' : ''}">
    <div class="avatar${mine ? ' you' : ''}">${mine ? '⚓' : '☾'}</div>
    <div class="who"><b>${esc(k.name)}</b><small>${esc(k.title)}</small></div>
    <div class="life">${Math.max(0, k.life)}<small>LIFE</small></div>
    <div>
      <div class="pips" role="img" aria-label="Energy ${k.energy} of ${k.maxEnergy}" title="Energy ${k.energy}/${k.maxEnergy}">${pips}</div>
      <div class="meta">◆ <b>${k.relics}</b> relic shards · deck <b>${k.deck.length}</b> · score <b>${score(state, side)}</b></div>
    </div>
  </div>`;
}

function promptText() {
  if (state.phase === 'title') return '';
  if (state.phase === 'over') return state.winner === 'player' ? 'The Ninth Relic is yours.' : 'Sister Vane keeps the Ninth Relic — this time.';
  if (state.active !== 'player') return 'Sister Vane is thinking…';
  if (selectedHand >= 0) {
    const c = state.player.hand[selectedHand].card;
    if (c.kind === 'creature') return `Choose an empty shrine lane for ${c.name} (matching suit = +1 ATK). Esc cancels.`;
    if (c.spell === 'damage') return `Choose a target for ${c.name}: any creature, or Sister Vane herself.`;
    if (c.spell === 'buff') return `Choose one of your creatures for ${c.name}.`;
    return `Click ${c.name} again to cast it.`;
  }
  if (selectedLane >= 0) return 'Choose a glowing target to attack, or click your creature again to stand down.';
  const playable = state.player.hand.some((_, i) => canPlay(state, 'player', i));
  const ready = state.player.lanes.some((_, i) => legalAttacks(state, 'player', i).length);
  if (playable && ready) return 'Play a glowing card, or click a gold-rimmed creature to attack. E ends your turn.';
  if (playable) return 'Play a glowing card from your hand. E ends your turn.';
  if (ready) return 'Click a gold-rimmed creature to attack. E ends your turn.';
  return 'Nothing left to do — press E or End Turn.';
}

function overlayHtml() {
  if (showHelp) {
    return `<div class="overlay"><div class="panel" role="dialog" aria-modal="true" aria-label="Tidebound">
      <div class="crest">✦</div><h2>How to play</h2>
      <div class="help-list">
        <p>◆ Reduce Sister Vane from <b>20 life</b> to zero before she does the same to you.</p>
        <p>◆ Each turn your energy grows (to 7) and refills. Cards cost energy; you draw one card a turn.</p>
        <p>◆ Creatures fight from three shrine lanes. A creature on its matching shrine gets <b>+1 attack</b>.</p>
        <p>◆ Click a ready creature, then a glowing enemy. Guard creatures must be attacked first; with no Guard in the way you may strike the keeper directly.</p>
        <p>◆ ${Object.values(KEYWORD_HELP).join(' ')}</p>
        <p>◆ Keys: <b>1–8</b> pick a hand card, <b>E</b> end turn, <b>H</b> help, <b>M</b> mute, <b>R</b> new duel, <b>Esc</b> cancel.</p>
      </div>
      <button class="btn big" data-action="help">Back to the duel</button>
    </div></div>`;
  }
  if (state.phase === 'title') {
    return `<div class="overlay"><div class="panel" role="dialog" aria-modal="true" aria-label="Tidebound">
      <div class="crest">⚓ ✦ ☾</div>
      <h1>TIDEBOUND</h1><h2>The Ninth Relic</h2>
      <p>Eight relics sleep beneath the harbour. The ninth is guarded by Sister Vane,
      keeper of the drowned shrines — and she duels with cards. Outplay her across
      three shrines, claim her relic shards, and bring the Ninth Relic home.</p>
      <div class="rules">
        <div class="rule-chip"><b>3 Shrine Lanes</b>Ember, Tide and Thorn. Matching suits bless your creatures with +1 attack.</div>
        <div class="rule-chip"><b>20 Life Each</b>Creatures, spells and keywords: Rush, Guard, Drain, Pierce, Ward.</div>
        <div class="rule-chip"><b>One Duel</b>A complete card game vs Sister Vane. No account, no network, just the table.</div>
      </div>
      <button class="btn big" data-action="start">⚓ Begin the Duel</button>
      <div class="keys">Mouse or keys 1–8 · E end turn · H help · M mute</div>
    </div></div>`;
  }
  if (state.phase === 'over') {
    const won = state.winner === 'player';
    return `<div class="overlay"><div class="panel" role="dialog" aria-modal="true" aria-label="Tidebound">
      <div class="crest">${won ? '✦ ⚓ ✦' : '☾'}</div>
      <h1>${won ? 'VICTORY' : 'DEFEAT'}</h1>
      <h2>${won ? 'The Ninth Relic is yours' : 'The tide keeps its secret'}</h2>
      <p>${won
        ? 'Sister Vane bows over the drowned shrines and presses the Ninth Relic into your hand. It is warm, and somewhere below the harbour, something ancient turns over in its sleep.'
        : 'Your last light gutters out over the shrines. Sister Vane gathers the cards with a small, kind smile. "The tide returns," she says. "So may you."'}</p>
      <div class="final-score">Final score — You <b>${score(state, 'player')}</b> · Sister Vane <b>${score(state, 'foe')}</b>
      · Relic shards ${state.player.relics}–${state.foe.relics} · Turns ${state.turn}</div>
      <button class="btn big" data-action="restart">↻ Duel Again</button>
      <div class="keys">Press R for a fresh shuffle</div>
    </div></div>`;
  }
  return '';
}

function render() {
  const foe = state.foe;
  const foeBacks = foe.hand.map(() => '<div class="card-back">✦</div>').join('');
  const lanes = LANES.map((lane, i) => {
    const dropOk = selectedHand >= 0
      && state.player.hand[selectedHand]?.card.kind === 'creature'
      && !state.player.lanes[i];
    return `<section class="lane ${lane.suit}${dropOk ? ' drop-ok' : ''}" data-lane="${i}"
      ${dropOk ? `tabindex="0" role="button" aria-label="Play selected creature to ${lane.name}"` : ''}
      aria-label="${lane.name}. ${lane.hint}">
      <h3>${lane.glyph} ${lane.name}</h3><div class="hint">${lane.hint}</div>
      <div class="slot">${creatureHtml(foe.lanes[i], 'foe', i)}</div>
      <div class="vs">— ✦ —</div>
      <div class="slot">${creatureHtml(state.player.lanes[i], 'player', i)}</div>
    </section>`;
  }).join('');
  const hand = state.player.hand.map((held, i) => {
    const playable = canPlay(state, 'player', i);
    const cls = [playable ? 'playable' : 'unaffordable', selectedHand === i ? 'selected' : '', 'dealt'].join(' ');
    const fan = (i - (state.player.hand.length - 1) / 2) * 2.4;
    return cardHtml(held, { cls, pressed: selectedHand === i,
      attrs: `data-hand="${i}" draggable="${playable}" style="--fan:${fan}deg;--deal:${i * 65}ms"` });
  }).join('');
  const logHtml = state.log.map((line) => `<p>${esc(line)}</p>`).join('');

  app.innerHTML = `
    <div class="bar">
      ${keeperHtml('foe')}
      <div class="foe-hand" title="Sister Vane's hand">${foeBacks}<span class="meta">× ${foe.hand.length}</span></div>
      <div class="spacer"></div>
      <span class="meta">Turn <b>${state.turn}</b> · ${state.active === 'player' ? 'Your move' : 'Her move'}</span>
      <button class="btn ghost" data-action="help" aria-label="How to play (H)">? Help</button>
      <label class="volume" title="Sound volume">♪
        <input type="range" data-volume min="0" max="100" step="5"
          value="${Math.round(sfx.volume * 100)}" aria-label="Sound volume">
      </label>
      <button class="btn ghost" data-action="mute" aria-pressed="${sfx.muted}"
        aria-label="${sfx.muted ? 'Unmute sound' : 'Mute sound'} (M)">${sfx.muted ? '♪ Off' : '♪ On'}</button>
    </div>
    <div id="table">${lanes}</div>
    <div id="prompt" aria-hidden="true">${esc(promptText())}</div>
    <div id="hand-row">
      <div id="log"><b>Duel log</b>${logHtml}</div>
      <div id="hand">${hand || '<span class="meta">Your hand is empty.</span>'}</div>
      <div style="display:flex;flex-direction:column;gap:8px;align-items:stretch">
        ${keeperHtml('player')}
        <button class="btn" data-action="end" aria-label="End your turn (E)" ${state.active !== 'player' || state.phase !== 'play' ? 'disabled' : ''}>End Turn ⏎</button>
      </div>
    </div>
    ${overlayHtml()}`;
  status.textContent = promptText();
  document.body.classList.toggle('danger', state.phase === 'play' && state.player.life <= 6);
  // Move focus into a freshly opened overlay (not on every re-render).
  const overlayKey = showHelp ? 'help' : state.phase !== 'play' ? state.phase : '';
  if (overlayKey && overlayKey !== render._overlay && !shot) {
    app.querySelector('.overlay .btn.big')?.focus({ preventScroll: true });
  }
  render._overlay = overlayKey;
}

function clearSelection() { selectedHand = -1; selectedLane = -1; }

function afterAction(sound, before = null) {
  clearSelection();
  if (sound) sfx[sound]();
  render();
  diffFx(before);
  if (state.phase === 'over') {
    sfx[state.winner === 'player' ? 'win' : 'lose']();
    celebrate(state.winner === 'player');
  }
}

function endPlayerTurn() {
  if (state.phase !== 'play' || state.active !== 'player') return;
  clearSelection();
  sfx.turn(); turnBanner('Sister Vane');
  startTurn(state, 'foe');
  render();
  clearTimeout(aiTimer);
  const step = () => {
    if (state.phase !== 'play') { render(); return; }
    const before = snapshot();
    const result = aiStep(state);
    render();
    const dealt = diffFx(before);
    if (state.phase === 'over') { sfx[state.winner === 'player' ? 'win' : 'lose'](); celebrate(state.winner === 'player'); }
    else if (dealt) sfx.hurt(); else sfx.click();
    if (result === 'acted' && state.phase === 'play') {
      aiTimer = setTimeout(step, 850);
    } else if (state.phase === 'play') {
      aiTimer = setTimeout(() => { startTurn(state, 'player'); sfx.draw(); turnBanner('Your turn'); render(); }, 650);
    }
  };
  aiTimer = setTimeout(step, 750);
}

function onHand(i) {
  if (state.active !== 'player' || state.phase !== 'play') return;
  const held = state.player.hand[i];
  if (!held) return;
  if (!canPlay(state, 'player', i)) {
    log(state, held.card.cost > state.player.energy
      ? `${held.card.name} costs ${held.card.cost} energy — you have ${state.player.energy}.`
      : 'No empty shrine lane for that creature.');
    render();
    denied(app.querySelector(`[data-hand="${i}"]`));
    return;
  }
  if (selectedHand === i && !needsTarget(held.card) && held.card.kind === 'spell') {
    const before = snapshot();
    if (playCard(state, 'player', i)) afterAction(held.card.spell === 'heal' ? 'heal' : 'spell', before);
    return;
  }
  selectedHand = selectedHand === i ? -1 : i;
  selectedLane = -1;
  if (selectedHand >= 0) sfx.select(); else sfx.deselect();
  render();
}

function onLane(i) {
  if (selectedHand >= 0 && state.player.hand[selectedHand]?.card.kind === 'creature') {
    const before = snapshot();
    if (playCard(state, 'player', selectedHand, { lane: i })) afterAction('play', before);
    else denied(app.querySelector(`[data-lane="${i}"]`));
  }
}

function onCreature(side, lane) {
  if (state.active !== 'player' || state.phase !== 'play') return;
  if (selectedHand >= 0) {
    const c = state.player.hand[selectedHand].card;
    const before = snapshot();
    if (c.spell === 'damage' && playCard(state, 'player', selectedHand, { side, lane })) afterAction('spell', before);
    else if (c.spell === 'buff' && side === 'player' && playCard(state, 'player', selectedHand, { lane })) afterAction('shield', before);
    else denied(app.querySelector(`[data-creature="${side}:${lane}"]`));
    return;
  }
  if (side === 'player') {
    if (legalAttacks(state, 'player', lane).length) {
      selectedLane = selectedLane === lane ? -1 : lane;
      if (selectedLane >= 0) sfx.select(); else sfx.deselect();
      render();
    } else {
      const c = state.player.lanes[lane];
      if (c) log(state, c.exhausted ? `${c.card.name} has already attacked this turn.` : `${c.card.name} is still gathering itself — it attacks next turn (Rush cards strike at once).`);
      render();
      denied(app.querySelector(`[data-creature="player:${lane}"]`));
    }
    return;
  }
  if (selectedLane >= 0) {
    const before = snapshot();
    if (attack(state, 'player', selectedLane, lane)) afterAction('attack', before);
    else denied(app.querySelector(`[data-creature="${side}:${lane}"]`));
  }
}

function onKeeper(side) {
  if (state.active !== 'player' || state.phase !== 'play' || side !== 'foe') return;
  if (selectedHand >= 0 && state.player.hand[selectedHand]?.card.spell === 'damage') {
    const before = snapshot();
    if (playCard(state, 'player', selectedHand, { side: 'foe', lane: null })) afterAction('spell', before);
    return;
  }
  if (selectedLane >= 0) {
    const before = snapshot();
    if (attack(state, 'player', selectedLane, null)) afterAction('attack', before);
    else { log(state, 'A Guard creature blocks the way — strike it first.'); render(); denied(app.querySelector('[data-keeper="foe"]')); }
  }
}

app.addEventListener('click', (e) => {
  const action = e.target.closest('[data-action]')?.dataset.action;
  if (action === 'start') { beginDuel(state); sfx.play(); render(); return; }
  if (action === 'restart') { clearTimeout(aiTimer); state = newGame(); beginDuel(state); clearSelection(); render(); return; }
  if (action === 'help') { showHelp = !showHelp; render(); return; }
  if (action === 'mute') { sfx.toggleMute(); render(); return; }
  if (action === 'end') { endPlayerTurn(); return; }
  const handEl = e.target.closest('[data-hand]');
  if (handEl) { onHand(Number(handEl.dataset.hand)); return; }
  const creatureEl = e.target.closest('[data-creature]');
  if (creatureEl) {
    const [side, lane] = creatureEl.dataset.creature.split(':');
    onCreature(side, Number(lane));
    return;
  }
  const keeperEl = e.target.closest('[data-keeper]');
  if (keeperEl) { onKeeper(keeperEl.dataset.keeper); return; }
  const laneEl = e.target.closest('[data-lane]');
  if (laneEl) onLane(Number(laneEl.dataset.lane));
});

// Pointer polish: 3D tilt + moving shine on hand cards, a press ring and a
// soft tick on every control, and drag-a-card-onto-its-target play.
app.addEventListener('pointermove', (e) => {
  const card = e.target.closest?.('#hand .card');
  if (!card || reducedMotion()) return;
  const r = card.getBoundingClientRect();
  const px = (e.clientX - r.left) / r.width, py = (e.clientY - r.top) / r.height;
  card.style.setProperty('--ry', `${(px - 0.5) * 14}deg`);
  card.style.setProperty('--rx', `${(0.5 - py) * 11}deg`);
  card.style.setProperty('--mx', `${px * 100}%`);
  card.style.setProperty('--my', `${py * 100}%`);
});
app.addEventListener('pointerout', (e) => {
  const card = e.target.closest?.('#hand .card');
  if (card && !card.contains(e.relatedTarget)) {
    card.style.setProperty('--rx', '0deg'); card.style.setProperty('--ry', '0deg');
  }
});
app.addEventListener('pointerdown', (e) => {
  const control = e.target.closest?.('button, .keeper, .lane.drop-ok');
  if (!control) return;
  if (control.disabled) { denied(control); return; }
  sfx.press();
  if (!reducedMotion()) {
    const ring = document.createElement('span');
    ring.className = 'press-ring';
    ring.style.left = `${e.clientX}px`; ring.style.top = `${e.clientY}px`;
    fx.appendChild(ring);
    setTimeout(() => ring.remove(), 550);
  }
});
app.addEventListener('input', (e) => {
  if (e.target.matches?.('[data-volume]')) sfx.setVolume(Number(e.target.value) / 100);
});
app.addEventListener('change', (e) => {
  if (e.target.matches?.('[data-volume]')) { sfx.click(); render(); }
});
let dragIndex = -1;
app.addEventListener('dragstart', (e) => {
  const el = e.target.closest?.('[data-hand]');
  if (!el || state.active !== 'player' || state.phase !== 'play') return;
  dragIndex = Number(el.dataset.hand);
  if (!canPlay(state, 'player', dragIndex)) { e.preventDefault(); denied(el); return; }
  selectedHand = dragIndex; selectedLane = -1; // no re-render: it would kill the drag
  document.body.classList.add('dragging');
  app.querySelectorAll('.lane').forEach((laneEl, i) => {
    if (state.player.hand[dragIndex].card.kind === 'creature' && !state.player.lanes[i]) laneEl.classList.add('drop-ok');
  });
  e.dataTransfer?.setData('text/plain', String(dragIndex));
  if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
  sfx.select();
});
app.addEventListener('dragover', (e) => {
  if (dragIndex < 0) return;
  const target = e.target.closest?.('[data-lane], [data-creature], [data-keeper="foe"]');
  if (target) { e.preventDefault(); target.classList.add('drag-over'); }
});
app.addEventListener('dragleave', (e) => e.target.closest?.('.drag-over')?.classList.remove('drag-over'));
app.addEventListener('drop', (e) => {
  if (dragIndex < 0) return;
  e.preventDefault();
  const creatureEl = e.target.closest?.('[data-creature]');
  const keeperEl = e.target.closest?.('[data-keeper="foe"]');
  const laneEl = e.target.closest?.('[data-lane]');
  const card = state.player.hand[selectedHand]?.card;
  dragIndex = -1; document.body.classList.remove('dragging');
  if (card?.kind === 'creature' && laneEl) onLane(Number(laneEl.dataset.lane));
  else if (creatureEl) { const [side, lane] = creatureEl.dataset.creature.split(':'); onCreature(side, Number(lane)); }
  else if (keeperEl) onKeeper('foe');
  else if (card && !needsTarget(card)) onHand(selectedHand); // dropped spell casts itself
  else render();
});
app.addEventListener('dragend', () => {
  if (dragIndex >= 0) { dragIndex = -1; document.body.classList.remove('dragging'); render(); }
});
// Enter/Space activates keeper portraits and highlighted lanes like a click.
app.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  const keeperEl = e.target.closest?.('[data-keeper]');
  const laneEl = e.target.closest?.('.lane.drop-ok');
  if (keeperEl) { e.preventDefault(); e.stopPropagation(); onKeeper(keeperEl.dataset.keeper); }
  else if (laneEl) { e.preventDefault(); e.stopPropagation(); onLane(Number(laneEl.dataset.lane)); }
});

document.addEventListener('keydown', (e) => {
  if (e.target.closest?.('input, textarea, select')) return;
  const key = e.key.toLowerCase();
  if (key === 'escape') { clearSelection(); showHelp = false; render(); }
  else if (key === 'h') { showHelp = !showHelp; render(); }
  else if (key === 'm') { sfx.toggleMute(); render(); }
  else if (key === 'r' && state.phase !== 'title') {
    clearTimeout(aiTimer); state = newGame(); beginDuel(state); clearSelection(); render();
  } else if (key === 'enter' && state.phase === 'title') { beginDuel(state); render(); }
  else if ((key === 'e' || key === 'enter') && state.phase === 'play') endPlayerTurn();
  else if (key === '+' || key === '=') { sfx.setVolume(sfx.volume + 0.1); render(); }
  else if (key === '-') { sfx.setVolume(sfx.volume - 0.1); render(); }
  else if (/^[1-8]$/.test(key)) onHand(Number(key) - 1);
});

// --- Screenshot scenes: real game states, arranged for the camera. ---
function place(side, cardId, lane, opts = {}) {
  const c = byId[cardId];
  const blessed = LANES[lane].suit === c.suit;
  state[side].lanes[lane] = {
    uid: 900 + lane + (side === 'foe' ? 10 : 0), card: c, lane,
    atk: (opts.atk ?? c.atk) + (blessed && opts.atk == null ? 1 : 0),
    hp: opts.hp ?? c.hp, maxHp: c.hp, blessed,
    ready: opts.ready ?? true, exhausted: opts.exhausted ?? false,
    wardUp: c.keywords.includes('ward'),
  };
}

function shotScene(name) {
  beginDuel(state);
  state.turn = 6;
  state.player.life = 14; state.foe.life = 11;
  state.player.energy = 4; state.player.maxEnergy = 6;
  state.foe.energy = 2; state.foe.maxEnergy = 6;
  state.player.relics = 3; state.foe.relics = 2;
  state.player.damageDealt = 9; state.foe.damageDealt = 6;
  place('foe', 'coral-knight', 1);
  place('foe', 'ash-archer', 0, { hp: 1 });
  place('player', 'magma-hound', 0);
  place('player', 'briar-warden', 2, { hp: 4 });
  state.player.hand = ['phoenix-matriarch', 'sunflare', 'star-fox', 'moonwell', 'comet-rider']
    .map((id, i) => ({ uid: 800 + i, card: byId[id] }));
  state.foe.hand = state.foe.hand.slice(0, 4);
  state.log = [
    'Magma Hound is ready — Pierce threatens Sister Vane through the Ash Archer.',
    'Sister Vane plays Coral Knight to the Tide Shrine — shrine blessing +1 ATK.',
    'Briar Warden drains 3 and restores your life to 14.',
    'Starfall singes every enemy creature for 2.',
  ];
  if (name === 'victory') {
    state.foe.life = 0; state.phase = 'over'; state.winner = 'player';
  }
  if (name === 'defeat') {
    state.player.life = 0; state.foe.life = 6; state.phase = 'over'; state.winner = 'foe';
  }
}

if (shot === 'title') {
  // Title overlay over a dressed table.
  shotScene('table');
  state.phase = 'title';
} else if (shot) {
  shotScene(shot);
}
render();
