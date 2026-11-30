const $ = id => document.getElementById(id);
const DENOMS = [1000, 5000, 10000, 50000, 100000, 500000, 1000000];
const format = value => new Intl.NumberFormat('en-US').format(value);
const short = value => value >= 1000000 ? `${value / 1000000}m` : `${value / 1000}k`;
let session = null;
let room = null;
let busy = false;
let lastRevision = -1;
let noticeTimer;
let resultMode = null;
let resultSelection = [];
let resultHand = null;
const playerCount = () => room.players.filter(Boolean).length;
const activeSeats = () => room.players.map((player, seat) => player && !room.foldedSeats[seat] ? seat : -1).filter(seat => seat >= 0);
const streetNames = { between: 'พักระหว่างมือ', preflop: 'Preflop', flop: 'Flop', turn: 'Turn', river: 'River', showdown: 'Showdown' };
const streetGuides = { between: 'เปลี่ยนบลายด์หรือชวนเพื่อนเพิ่มได้ก่อนเริ่มมือ', preflop: 'แจกไพ่คนละ 2 ใบ แล้วเริ่มเดิมพัน', flop: 'เปิดไพ่กองกลาง 3 ใบ', turn: 'เปิดไพ่กองกลางใบที่ 4', river: 'เปิดไพ่กองกลางใบที่ 5', showdown: 'เปิดไพ่กองกลางให้ครบ 5 ใบ แล้วบันทึกผลของแต่ละกอง' };
const canChooseResult = () => !room.poker || room.poker.street === 'showdown';
const maxBet = () => Math.max(...room.contributions);
const canBet = seat => playerCount() >= 2 && !room.pending && room.waitingNext === null && !room.foldedSeats[seat] && !room.allIn[seat] && room.players[seat].balance > 0 && (room.responder === seat || room.responder === null && (room.turn === null || room.turn === seat)) && room.players.some((player, other) => other !== seat && player && !room.foldedSeats[other] && !room.allIn[other] && player.balance > 0);

function notify(text, error = false) {
  const el = $('message');
  el.textContent = text;
  el.classList.toggle('error', error);
  el.style.display = 'block';
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { el.style.display = 'none'; }, 4000);
}
async function api(path, options = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (session?.token) headers.Authorization = `Bearer ${session.token}`;
  const response = await fetch(path, { ...options, headers, cache: 'no-store' });
  let data;
  try { data = await response.json(); } catch { throw new Error('อ่านผลจากเซิร์ฟเวอร์ไม่ได้'); }
  if (!response.ok) { const error = new Error(data.error || 'ทำรายการไม่สำเร็จ'); error.httpStatus = response.status; throw error; }
  return data;
}
function saveSession() { localStorage.setItem('potmate-session', JSON.stringify(session)); }
function clearSession() {
  localStorage.removeItem('potmate-session');
  session = null; room = null; lastRevision = -1; resultMode = null;
  $('room').hidden = true; $('entry').hidden = false;
}
function button(label, type, disabled = false, extraClass = '') {
  const el = document.createElement('button');
  el.type = 'button'; el.className = `button ${extraClass}`; el.textContent = label; el.disabled = disabled;
  el.addEventListener('click', () => action(type));
  return el;
}
function drawPlayer(seat) {
  const target = document.createElement('section');
  target.id = `player${seat}`;
  target.className = 'panel player';
  const p = room.players[seat];
  const isMe = seat === room.seat;
  target.classList.toggle('me', isMe);
  target.classList.toggle('on-turn', (room.responder ?? room.turn) === seat);
  (isMe && room.started ? $('mySeat') : $('seats')).append(target);
  const head = document.createElement('div'); head.className = 'player-head';
  const avatar = document.createElement('div'); avatar.className = 'avatar'; avatar.textContent = String(seat + 1);
  const info = document.createElement('div');
  const name = document.createElement('div'); name.className = 'player-name'; name.textContent = p?.name || `รอผู้เล่น ${seat + 1}`;
  const role = document.createElement('div'); role.className = 'player-role'; role.textContent = p ? `${isMe ? 'คุณ' : `ผู้เล่น ${seat + 1}`}${room.foldedSeats[seat] ? ' · หมอบ' : room.allIn[seat] ? ' · ALL-IN' : p.balance === 0 ? ' · ชิปหมด' : ''}${room.responder === seat || room.turn === seat ? ' · ถึงตา' : ''}` : 'ยังไม่มีผู้เล่น';
  info.append(name, role); head.append(avatar, info); target.append(head);
  if (room.poker && room.poker.street !== 'between') {
    const badges = document.createElement('div'); badges.className = 'seat-badges';
    for (const [position, label] of [['button', 'D'], ['smallSeat', 'SB'], ['bigSeat', 'BB']]) {
      if (room.poker[position] !== seat) continue;
      const badge = document.createElement('span'); badge.textContent = label; badges.append(badge);
    }
    head.append(badges);
  }
  const balance = document.createElement('div'); balance.className = 'balance'; balance.textContent = p ? format(p.balance) : '—'; target.append(balance);
  const caption = document.createElement('div'); caption.className = 'caption'; caption.textContent = `ชิปคงเหลือ · ลงในรอบนี้ ${format(room.contributions[seat])}`; target.append(caption);
  if (!isMe || !room.started) return;
  const poker = room.poker;
  const options = poker?.options;
  const locked = busy || !!session?.pending || !!room.pending;
  const myTurn = room.turn === seat && poker?.street !== 'between' && poker?.street !== 'showdown';
  const freeToAct = myTurn && room.waitingNext === null && !locked;
  const legalChip = amount => amount <= p.balance && (amount === options.due || (amount === p.balance && amount < options.due) || (options.canRaise && amount > options.due && (amount + room.contributions[seat] >= options.minTotal || amount === p.balance)));
  const tray = document.createElement('div'); tray.className = 'chips';
  DENOMS.forEach((value, index) => {
    const chip = document.createElement('button'); chip.type = 'button'; chip.className = `chip c${index}`; chip.textContent = short(value);
    chip.setAttribute('aria-label', `วางชิป ${format(value)}`);
    chip.disabled = poker ? !freeToAct || !legalChip(value) : !canBet(seat) || p.balance < value || locked;
    chip.draggable = !chip.disabled;
    let dragging = false;
    chip.addEventListener('click', () => { if (!dragging) action('bet', value); });
    chip.addEventListener('dragstart', event => {
      if (chip.disabled) return event.preventDefault();
      dragging = true;
      event.dataTransfer.setData('text/plain', String(value));
      event.dataTransfer.effectAllowed = 'move';
    });
    chip.addEventListener('dragend', () => setTimeout(() => { dragging = false; }, 50));
    tray.append(chip);
  });
  target.append(tray);
  const controls = document.createElement('div'); controls.className = 'player-buttons';
  if (poker) {
    if (myTurn) {
      if (room.waitingNext === seat) controls.append(button('ส่งตา →', 'next', locked, 'primary'));
      else {
        if (options.due) controls.append(button(`ตาม ${format(Math.min(options.due, p.balance))}`, 'call', locked, 'primary'));
        else controls.append(button('เช็ก', 'check', locked, 'primary'));
        controls.append(button(`All-in ${format(p.balance)}`, 'all_in', locked || !legalChip(p.balance)));
        controls.append(button('หมอบ', 'fold', locked, 'danger'));
        if (options.canRaise && p.balance + room.contributions[seat] >= options.minTotal) {
          const form = document.createElement('form'); form.className = 'wager';
          const label = document.createElement('label'); label.textContent = 'ยอดรวมที่ต้องการลงในรอบนี้';
          const input = document.createElement('input'); input.type = 'number'; input.required = true;
          input.min = String(options.minTotal); input.max = String(room.contributions[seat] + p.balance);
          input.placeholder = format(options.minTotal); input.disabled = locked;
          const submit = document.createElement('button'); submit.textContent = options.currentBet ? 'เพิ่มเดิมพัน' : 'ลงเดิมพัน';
          submit.className = 'button'; submit.disabled = locked;
          label.append(input); form.append(label, submit);
          form.addEventListener('submit', event => {
            event.preventDefault();
            action('bet', Number(input.value) - room.contributions[seat]);
          });
          target.append(form);
        }
      }
    }
  } else {
    if (room.responder === seat && !room.pending) {
      const due = maxBet() - room.contributions[seat];
      controls.append(button(`${due > p.balance ? 'Call All-in' : 'Call'} ${format(Math.min(due, p.balance))}`, 'call', busy || !!session?.pending, 'primary'));
    }
    if (room.waitingNext === seat) controls.append(button('Next → ส่งตาให้คนถัดไป', 'next', busy || !!session?.pending, 'primary'));
    else controls.append(button('Check', 'check', !canBet(seat) || room.responder !== null || room.checkedSeats[seat] || busy || !!session?.pending));
    controls.append(button(`All-in ${format(p.balance)}`, 'all_in', !canBet(seat) || busy || !!session?.pending));
    controls.append(button('หมอบ', 'fold', room.pot === 0 || room.foldedSeats[seat] || room.allIn[seat] || room.responder !== seat || !!room.pending || busy || !!session?.pending, 'danger'));
  }
  const canClaim = canChooseResult() && playerCount() >= 2 && (room.pot > 0 || activeSeats().length === 1) && !room.foldedSeats[seat] && room.responder === null && room.turn === null && room.waitingNext === null && !room.pending && !busy && !session?.pending;
  if (!poker || poker.street === 'showdown') {
    controls.append(button('บันทึกผู้ชนะ', 'open_win', !canClaim, 'primary'));
    controls.append(button('บันทึกผลเสมอ', 'open_tie', !canClaim || activeSeats().length < 2 || room.pot === 0));
  }
  target.append(controls);
}
function drawDecision() {
  const target = $('decision'); target.replaceChildren();
  if (!room.pending) { target.hidden = true; return; }
  target.hidden = false;
  const title = document.createElement('h2'); title.textContent = room.pending.outcome === 'tie' ? 'ยืนยันผลเสมอ' : 'ยืนยันผู้ชนะ';
  const copy = document.createElement('p');
  const claimant = room.players[room.pending.claimant]?.name || 'ผู้เล่น';
  const payouts = room.pending.shares.map((amount, seat) => amount ? `${room.players[seat].name} ${format(amount)}` : '').filter(Boolean).join(' · ');
  copy.textContent = `${claimant} เสนอผล · กองกลาง ${format(room.pending.pot)} ชิป · ค่าธรรมเนียม ${format(room.pending.fee)} ชิป · รับสุทธิ: ${payouts || 'ไม่มีชิปในกอง'} · ยืนยันแล้ว ${(room.pending.confirmed || [room.pending.claimant]).length}/${playerCount()} คน`;
  const controls = document.createElement('div'); controls.className = 'buttons';
  if (room.pending.claimant === room.seat) controls.append(button('ถอนคำขอ', 'cancel_claim', busy || !!session?.pending));
  else if (!(room.pending.confirmed || []).includes(room.seat)) controls.append(button('ยืนยันผล', 'confirm', busy || !!session?.pending, 'primary'), button('ไม่ยืนยัน', 'reject', busy || !!session?.pending, 'danger'));
  target.append(title, copy, controls);
}
function openResult(mode) {
  if (!room || !canChooseResult() || room.pending || room.responder !== null || room.waitingNext !== null || room.turn !== null) return;
  resultMode = mode; resultHand = room.hand;
  resultSelection = room.pots.map(pot => {
    const preferred = pot.eligible.includes(room.seat) ? room.seat : pot.eligible[0];
    if (mode === 'tie' && pot.eligible.length > 1 && pot.eligible.includes(room.seat)) return [room.seat, pot.eligible.find(seat => seat !== room.seat)];
    return preferred === undefined ? [] : [preferred];
  });
  drawResultEditor();
  $('resultEditor').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}
function drawResultEditor() {
  const target = $('resultEditor'); target.replaceChildren();
  if (!resultMode || !room || room.pending || room.turn !== null || room.waitingNext !== null || room.responder !== null || room.hand !== resultHand) { target.hidden = true; return; }
  target.hidden = false;
  const heading = document.createElement('h2'); heading.textContent = resultMode === 'tie' ? 'เลือกคนที่เสมอ' : 'เลือกผู้ชนะ';
  const help = document.createElement('p'); help.textContent = 'เลือกผู้รับชิปในแต่ละกอง หากมีหลายคนเสมอกันให้เลือกหลายชื่อ ทุกคนในห้องต้องยืนยันก่อนแจกชิป';
  target.append(heading, help);
  for (const [index, pot] of room.pots.entries()) {
    const box = document.createElement('fieldset'); box.className = 'pot-choice';
    const legend = document.createElement('legend'); legend.textContent = `${index === 0 ? 'กองหลัก' : `กองย่อย ${index}`} · ${format(pot.amount)} ชิป`;
    box.append(legend);
    for (const seat of pot.eligible) {
      const label = document.createElement('label');
      const input = document.createElement('input'); input.type = 'checkbox'; input.checked = resultSelection[index].includes(seat);
      input.addEventListener('change', () => {
        resultSelection[index] = input.checked ? [...resultSelection[index], seat] : resultSelection[index].filter(selected => selected !== seat);
      });
      label.append(input, document.createTextNode(room.players[seat].name)); box.append(label);
    }
    target.append(box);
  }
  if (!room.pots.length) { const empty = document.createElement('p'); empty.textContent = 'กองกลางไม่มีชิป สามารถจบมือได้'; target.append(empty); }
  const controls = document.createElement('div'); controls.className = 'buttons';
  const submit = button('เสนอผลให้ทุกคนยืนยัน', 'submit_result', false, 'primary');
  controls.append(submit, button('ยกเลิก', 'cancel_result'));
  target.append(controls);
}
function drawHistory() {
  const target = $('history'); target.replaceChildren();
  if (!room.history.length) { const empty = document.createElement('p'); empty.className = 'empty'; empty.textContent = 'ยังไม่มีรายการ'; target.append(empty); return; }
  for (const event of room.history) {
    const row = document.createElement('div'); row.className = 'entry';
    const main = document.createElement('div'); main.textContent = event.text;
    const meta = document.createElement('small'); meta.textContent = `มือ ${event.hand} · รอบเดิมพัน ${event.bettingRound} · กองกลางหลังรายการ ${format(event.potAfter)}`;
    main.append(meta);
    const time = document.createElement('time'); time.dateTime = event.at; time.textContent = new Date(event.at).toLocaleString('th-TH', { dateStyle: 'short', timeStyle: 'short' });
    row.append(main, time); target.append(row);
  }
}
function render() {
  if (!room) return;
  $('entry').hidden = true; $('room').hidden = false;
  $('roomCode').textContent = room.code;
  $('round').textContent = `ตาเล่น ${room.hand} · รอบเบ็ต ${room.bettingRound}`;
  $('potAmount').textContent = format(room.pot);
  $('feePreview').textContent = `ค่าธรรมเนียมโต๊ะ 0.5% · ${format(Math.floor(room.pot * 0.005))}`;
  $('feesTotal').textContent = `ค่าธรรมเนียมสะสม ${format(room.fees)} ชิป`;
  $('turnStatus').textContent = playerCount() < 2 ? 'รอผู้เล่นคนที่ 2 เข้าห้อง' : room.pending ? `รอการยืนยันผล ${(room.pending.confirmed || []).length}/${playerCount()}` : room.waitingNext === room.seat ? 'คุณ Check แล้ว · กด Next เพื่อส่งตา' : room.waitingNext !== null ? `รอ ${room.players[room.waitingNext].name} กด Next` : room.responder === room.seat ? `ถึงตาคุณ · Call ${format(Math.min(maxBet() - room.contributions[room.seat], room.players[room.seat].balance))} หรือ Raise/หมอบ` : room.responder !== null ? `รอ ${room.players[room.responder].name} ตอบเบ็ต` : room.turn === room.seat ? 'ถึงตาคุณ · Bet หรือ Check' : room.turn !== null ? `รอ ${room.players[room.turn].name} Bet หรือ Check` : activeSeats().length === 1 ? 'เหลือผู้เล่นคนเดียว · เสนอผลเพื่อจบตาเล่น' : 'เปิด Bet หรือ Check ได้';
  const poker = room.poker;
  $('pokerTools').hidden = !poker;
  if (poker) {
    const between = poker.street === 'between';
    $('blindLevel').textContent = `บลายด์ ${format(poker.sb)} / ${format(poker.bb)}`;
    $('handGuide').textContent = streetGuides[poker.street];
    $('round').textContent = `มือที่ ${room.hand} · ${streetNames[poker.street]}`;
    if (!room.pending) {
      $('turnStatus').textContent = room.turn === room.seat
        ? room.waitingNext === room.seat ? 'เช็กแล้ว · กดส่งตา' : poker.options.due ? `ตาคุณ · ต้องตาม ${format(Math.min(poker.options.due, room.players[room.seat].balance))} ชิป` : 'ตาคุณ · เช็กหรือลงเดิมพัน'
        : room.turn !== null ? `ตาของ ${room.players[room.turn].name}` : between ? 'รอเริ่มมือถัดไป' : 'ระบุผลจากไพ่บนโต๊ะ';
    }
    $('blindForm').hidden = !between || room.seat !== 0;
    $('saveBlinds').disabled = busy || !!session?.pending;
    $('dealHand').hidden = !between || !room.started || room.seat !== 0;
    $('dealHand').disabled = busy || !!session?.pending || room.players.filter(player => player.balance > 0).length < 2;
    const blindKey = `${room.code}/${poker.sb}/${poker.bb}`;
    if ($('blindForm').dataset.level !== blindKey) {
      $('blindForm').dataset.level = blindKey;
      $('editSB').value = poker.sb;
      $('editBB').value = poker.bb;
    }
  }
  $('lobby').hidden = room.started;
  $('gameTable').hidden = !room.started;
  $('round').parentElement.hidden = !room.started;
  $('playersTitle').textContent = `ผู้เล่นในห้อง · ${playerCount()} คน`;
  $('lobbyStatus').textContent = playerCount() < 2 ? 'ส่งรหัสให้เพื่อนเข้าร่วมอย่างน้อย 1 คน' : room.seat === 0 ? 'พร้อมเริ่มได้เลย หรือชวนเพื่อนเพิ่ม' : 'รอเจ้าของห้องกดเริ่มเกม';
  $('startGame').hidden = room.seat !== 0;
  $('startGame').disabled = playerCount() < 2 || busy || !!session?.pending;
  $('mySeat').replaceChildren();
  $('seats').replaceChildren();
  room.players.forEach((player, seat) => { if (player) drawPlayer(seat); });
  if (room.started && room.players.length === 1) $('playersTitle').parentElement.hidden = true;
  else $('playersTitle').parentElement.hidden = false;
  drawDecision(); drawResultEditor(); drawHistory();
}
function setRoom(data) {
  if (data.room.revision <= lastRevision && room) return;
  const previous = room;
  room = data.room; lastRevision = room.revision; render();
  if (!previous || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  if (!previous.started && room.started) $('gameTable').animate([{ opacity: 0, transform: 'translateY(12px)' }, {}], 480);
  if (previous.pot === room.pot) return;
  const grew = room.pot > previous.pot;
  const paid = room.hand > previous.hand;
  $('potDrop').animate([{ transform: 'scale(1)' }, { transform: 'scale(1.045)', filter: 'brightness(1.22)' }, {}], 460);
  if (!grew && !paid) return;
  const event = room.history.find(item => ['bet', 'all_in', 'call', 'blind'].includes(item.kind));
  const pot = $('potDrop').getBoundingClientRect();
  const recipients = grew ? [event?.actor] : room.players.flatMap((p, seat) => p.balance > (previous.players[seat]?.balance ?? 0) ? [seat] : []);
  for (const seat of recipients.slice(0, 8)) {
    const player = $(`player${seat}`)?.getBoundingClientRect();
    if (!player) continue;
    const x = player.left + player.width / 2 - (pot.left + pot.width / 2);
    const y = player.top + player.height / 2 - (pot.top + pot.height / 2);
    const chip = document.createElement('span');
    const denomination = DENOMS.indexOf(event?.amount);
    chip.className = `chip flying-chip c${denomination < 0 ? 3 : denomination}`;
    chip.setAttribute('aria-hidden', 'true');
    $('potDrop').append(chip);
    const far = { transform: `translate(${x}px, ${y}px) rotate(-200deg) scale(.75)`, opacity: 0 };
    const near = { transform: 'translate(0,0) rotate(0) scale(1)', opacity: 1 };
    const flight = chip.animate(grew ? [far, near, { ...near, opacity: 0 }] : [near, far], { duration: 640, easing: 'ease-out' });
    flight.finished.then(() => chip.remove(), () => chip.remove());
  }
}
async function refresh() {
  if (!session) return;
  try {
    const data = await api(`/api/rooms/${encodeURIComponent(session.code)}`);
    $('connection').textContent = 'เชื่อมต่อแล้ว';
    setRoom(data);
    if (session.pending && data.room.processedIds.includes(session.pending.id)) {
      session.pending = null; saveSession(); render();
    }
  } catch (error) {
    $('connection').textContent = 'ขาดการเชื่อมต่อ';
    if (/สิทธิ์|ไม่พบห้อง/.test(error.message)) { clearSession(); notify(error.message, true); }
  }
}
async function transmitPending() {
  if (!session?.pending || busy) return;
  busy = true; render();
  try {
    const data = await api(`/api/rooms/${encodeURIComponent(session.code)}/actions`, { method: 'POST', body: JSON.stringify(session.pending) });
    setRoom(data);
    session.pending = null; saveSession();
  } catch (error) {
    if (error.httpStatus) { session.pending = null; saveSession(); notify(error.message, true); }
    else notify('การเชื่อมต่อสะดุด กำลังตรวจรายการเดิมก่อนส่งซ้ำ', true);
    await refresh();
  }
  finally { busy = false; render(); }
}
function action(type, value) {
  if (type === 'open_win' || type === 'open_tie') return openResult(type === 'open_tie' ? 'tie' : 'win');
  if (type === 'cancel_result') { resultMode = null; drawResultEditor(); return; }
  if (type === 'submit_result') {
    if (resultSelection.some(group => !group.length)) return notify('เลือกผู้รับชิปของทุกกองก่อน', true);
    if (resultMode === 'tie' && !resultSelection.some(group => group.length > 1)) return notify('เลือกผู้เล่นที่เสมออย่างน้อย 2 คน', true);
    type = resultMode === 'tie' ? 'claim_tie' : 'claim';
    value = undefined;
  }
  if (!session || busy || session.pending) return;
  session.pending = { id: crypto.randomUUID(), type, value, ...(type === 'blinds' ? value : {}), ...(type === 'claim' || type === 'claim_tie' ? { winners: resultSelection.map(group => [...group]) } : {}) };
  resultMode = null;
  saveSession();
  transmitPending();
}
async function enter(path, body) {
  if (busy) return;
  busy = true;
  try {
    const data = await api(path, { method: 'POST', body: JSON.stringify(body) });
    session = { code: data.room.code, token: data.token };
    saveSession(); setRoom(data); $('connection').textContent = 'เชื่อมต่อแล้ว';
  } catch (error) { notify(error.message, true); }
  finally { busy = false; render(); }
}
$('createForm').addEventListener('submit', event => {
  event.preventDefault();
  const initial = Number($('initial').value);
  enter('/api/rooms', { name: $('createName').value.trim(), initial, sb: Number($('createSB').value), bb: Number($('createBB').value) });
});
$('joinForm').addEventListener('submit', event => {
  event.preventDefault();
  const code = $('joinCode').value.trim().toUpperCase();
  if (!/^[A-Z2-9]{8}$/.test(code)) return notify('รหัสห้องต้องมี 8 ตัว', true);
  enter(`/api/rooms/${code}/join`, { name: $('joinName').value.trim() });
});
$('blindForm').addEventListener('submit', event => {
  event.preventDefault();
  action('blinds', { sb: Number($('editSB').value), bb: Number($('editBB').value) });
});
$('dealHand').addEventListener('click', () => action('deal'));
$('startGame').addEventListener('click', () => action('start'));
$('copy').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(room.code); notify('คัดลอกรหัสห้องแล้ว'); }
  catch { notify(`รหัสห้อง: ${room.code}`); }
});
$('leave').addEventListener('click', () => { if (confirm('ลบสิทธิ์ผู้เล่นจากเครื่องนี้? คุณจะกลับเข้าที่นั่งเดิมไม่ได้ แต่ห้องและชิปยังอยู่บนเซิร์ฟเวอร์')) clearSession(); });
$('potDrop').addEventListener('dragover', event => { event.preventDefault(); $('potDrop').classList.add('over'); });
$('potDrop').addEventListener('dragleave', () => $('potDrop').classList.remove('over'));
$('potDrop').addEventListener('drop', event => {
  event.preventDefault(); $('potDrop').classList.remove('over');
  const value = Number(event.dataTransfer.getData('text/plain'));
  if (DENOMS.includes(value)) action('bet', value);
});
try { session = JSON.parse(localStorage.getItem('potmate-session') || 'null'); }
catch { session = null; }
if (session?.code && session?.token) refresh(); else clearSession();
setInterval(async () => { await refresh(); if (session?.pending && !busy) transmitPending(); }, 1500);
