import { scoreChange } from './kaeng-score.mjs';

const key = 'potmate-kaeng-score-v1';
const $ = id => document.getElementById(id);
const format = new Intl.NumberFormat('th-TH');
const signed = points => (points > 0 ? '+' : '') + format.format(points);
let state = { players: [], events: [] };
try {
  const saved = JSON.parse(localStorage.getItem(key));
  if (Array.isArray(saved?.players) && Array.isArray(saved?.events)) state = saved;
} catch {}

function notice(message) {
  $('scoreNotice').textContent = message;
}

function save(next, message) {
  try {
    localStorage.setItem(key, JSON.stringify(next));
  } catch {
    notice('บันทึกในเบราว์เซอร์ไม่ได้ กรุณาตรวจพื้นที่จัดเก็บแล้วลองอีกครั้ง');
    return;
  }
  state = next;
  render();
  notice(message);
}

function controls(label, handler, kind = '') {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'button small ' + kind;
  button.textContent = label;
  button.addEventListener('click', handler);
  return button;
}

function score(action) {
  try {
    const changes = scoreChange(state.players.length, action);
    const name = state.players[action.receiver].name;
    const message = action.type === 'win'
      ? name + ' ชนะ รับ ' + signed(changes[action.receiver]) + ' แต้ม · คนอื่นคนละ −1'
      : name + ' ไหล ' + state.players[action.payer].name + ' · รับ ' + signed(action.amount) + ' / เสีย −' + format.format(action.amount);
    const players = state.players.map((player, seat) => ({ ...player, points: player.points + changes[seat] }));
    save({ players, events: [...state.events, { message, changes }] }, message);
  } catch (error) {
    notice(error.message);
  }
}

function render() {
  const board = $('scoreboard');
  board.replaceChildren();
  const locked = state.events.length > 0;
  const canPlay = state.players.length >= 2;
  $('addPlayer').hidden = locked;
  $('rosterNote').textContent = locked ? 'ล้างแต้มก่อนเปลี่ยนรายชื่อผู้เล่น' : canPlay ? 'เลือกผู้ชนะจากรายชื่อ หรือบันทึกไหลด้านล่าง' : 'เพิ่มผู้เล่นอย่างน้อย 2 คนเพื่อเริ่มนับ';
  $('flowBox').hidden = !canPlay;
  $('undo').disabled = !locked;
  $('reset').hidden = !locked;

  const receiver = $('receiver').value;
  const payer = $('payer').value;
  $('receiver').replaceChildren(new Option('เลือกคนไหล', ''));
  $('payer').replaceChildren(new Option('เลือกคนโดนไหล', ''));
  state.players.forEach((player, seat) => {
    const card = document.createElement('article');
    card.className = 'kaeng-player';
    const name = document.createElement('strong');
    name.textContent = player.name;
    const points = document.createElement('span');
    points.className = player.points < 0 ? 'points loss' : 'points';
    points.textContent = signed(player.points);
    const win = controls('ชนะ', () => score({ type: 'win', receiver: seat }), 'primary');
    win.disabled = !canPlay;
    win.setAttribute('aria-label', player.name + ' ชนะ');
    const flow = controls('ไหล', () => {
      $('receiver').value = String(seat);
      $('payer').value = '';
      $('payer').focus();
    });
    flow.disabled = !canPlay;
    flow.setAttribute('aria-label', player.name + ' ไหล');
    card.append(name, points, win, flow);
    if (!locked) {
      const remove = controls('ลบ', () => save({ ...state, players: state.players.filter((_, i) => i !== seat) }, 'ลบรายชื่อแล้ว'), 'ghost');
      remove.setAttribute('aria-label', 'ลบ ' + player.name);
      card.append(remove);
    }
    board.append(card);
    $('receiver').append(new Option(player.name, String(seat)));
    $('payer').append(new Option(player.name, String(seat)));
  });
  $('receiver').value = receiver ?? '';
  $('payer').value = payer ?? '';

  const history = $('scoreHistory');
  history.replaceChildren();
  for (const event of state.events.slice(-30).reverse()) {
    const line = document.createElement('li');
    line.textContent = event.message;
    history.append(line);
  }
}

$('addPlayer').addEventListener('submit', event => {
  event.preventDefault();
  const name = $('playerName').value.trim();
  if (!name || state.players.some(player => player.name.toLowerCase() === name.toLowerCase())) return notice('กรอกชื่อผู้เล่นที่ยังไม่มีในรายชื่อ');
  save({ ...state, players: [...state.players, { name, points: 0 }] }, 'เพิ่ม ' + name + ' แล้ว');
  if (state.players.at(-1)?.name === name) $('playerName').value = '';
});

$('flowForm').addEventListener('submit', event => {
  event.preventDefault();
  score({ type: 'flow', receiver: $('receiver').selectedIndex - 1, payer: $('payer').selectedIndex - 1, amount: Number($('flowAmount').value) });
});

$('undo').addEventListener('click', () => {
  const event = state.events.at(-1);
  if (!event) return;
  const players = state.players.map((player, seat) => ({ ...player, points: player.points - event.changes[seat] }));
  save({ players, events: state.events.slice(0, -1) }, 'ย้อนรายการล่าสุดแล้ว');
});

$('reset').addEventListener('click', () => {
  if (confirm('ล้างแต้มและประวัติทั้งหมด โดยเก็บรายชื่อผู้เล่นไว้?')) {
    save({ players: state.players.map(player => ({ ...player, points: 0 })), events: [] }, 'เริ่มบันทึกแต้มใหม่แล้ว');
  }
});

render();
