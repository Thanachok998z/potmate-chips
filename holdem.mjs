// No-limit betting for a table where players deal and read the cards themselves.
const streets = ['preflop', 'flop', 'turn', 'river'];

function clockwise(room, after) {
  return Array.from({ length: room.players.length }, (_, i) => (after + i + 1) % room.players.length);
}

function liveSeats(room) {
  return room.players.map((_, seat) => seat).filter(seat => !room.foldedSeats[seat]);
}

function fundedSeats(room) {
  return liveSeats(room).filter(seat => room.players[seat].balance > 0);
}

function commit(room, seat, amount) {
  room.players[seat].balance -= amount;
  room.contributions[seat] += amount;
  room.invested[seat] += amount;
  room.pot += amount;
  room.allIn[seat] = room.players[seat].balance === 0;
}

export function validateBlinds(sb, bb, stack) {
  if (!Number.isSafeInteger(sb) || !Number.isSafeInteger(bb) || sb < 1 || bb <= sb || bb > stack) {
    throw new Error('บลายด์ไม่ถูกต้อง: Small Blind ต้องมากกว่า 0 และต่ำกว่า Big Blind ซึ่งต้องไม่เกินชิปเริ่มต้น');
  }
}

export function bettingOptions(room, seat) {
  const { poker } = room;
  const contributed = room.contributions[seat];
  const funded = fundedSeats(room);
  const target = funded.length === 1 ? Math.max(...liveSeats(room).map(index => room.contributions[index])) : poker.currentBet;
  const due = Math.max(0, target - contributed);
  const previous = poker.actedAt[seat];
  return {
    due,
    minTotal: poker.currentBet < poker.bb ? poker.bb : poker.currentBet + poker.lastRaise,
    canRaise: funded.length > 1 && (previous == null || poker.currentBet - previous >= poker.lastRaise),
    currentBet: poker.currentBet
  };
}

function advance(room, after, log, refund, settle) {
  const poker = room.poker;
  const live = liveSeats(room);
  if (live.length === 1) {
    refund(room);
    const shares = room.players.map((_, seat) => seat === live[0] ? room.pot : 0);
    settle(shares, live[0]);
    return;
  }
  const funded = fundedSeats(room);
  const next = clockwise(room, after).find(seat => {
    if (!funded.includes(seat)) return false;
    const { due } = bettingOptions(room, seat);
    return due > 0 || (funded.length > 1 && poker.actedAt[seat] == null);
  });
  if (next !== undefined) {
    room.turn = next;
    return;
  }
  refund(room);
  room.turn = null;
  room.contributions.fill(0);
  if (poker.street === 'river' || fundedSeats(room).length < 2) {
    poker.street = 'showdown';
    log('showdown', null, 'Showdown · เปิดไพ่และระบุผลของแต่ละกอง');
    return;
  }
  room.bettingRound++;
  poker.street = streets[room.bettingRound - 1];
  poker.currentBet = 0;
  poker.lastRaise = poker.bb;
  poker.actedAt = room.players.map(() => null);
  room.turn = clockwise(room, poker.button).find(seat => fundedSeats(room).includes(seat));
  log('street', null, `ถึงรอบ ${poker.street[0].toUpperCase() + poker.street.slice(1)} · เปิดไพ่กองกลางบนโต๊ะ`);
}

export function playHoldem(room, seat, action, log, refund, settle) {
  const poker = room.poker;
  const player = room.players[seat];
  if (action.type === 'blinds') {
    if (seat !== 0 || room.handStarted) throw new Error('เปลี่ยนบลายด์ได้เฉพาะเจ้าของห้องและต้องรอจบมือ');
    validateBlinds(action.sb, action.bb, room.initial);
    poker.sb = action.sb;
    poker.bb = action.bb;
    log('blinds', seat, `ปรับบลายด์เป็น ${poker.sb.toLocaleString()} / ${poker.bb.toLocaleString()}`);
    return;
  }
  if (action.type === 'start' || action.type === 'deal') {
    if (seat !== 0 || room.handStarted || (action.type === 'start') === room.started) throw new Error('เริ่มมือไม่ได้');
    const funded = room.players.map((_, index) => index).filter(index => room.players[index].balance > 0);
    if (funded.length < 2) throw new Error('ต้องมีผู้เล่นที่มีชิปอย่างน้อย 2 คน');
    const previousBB = poker.bigSeat;
    poker.button = funded.length === 2 && funded.includes(previousBB)
      ? previousBB : clockwise(room, poker.button ?? -1).find(index => funded.includes(index));
    const nextFunded = after => clockwise(room, after).find(index => funded.includes(index));
    poker.smallSeat = funded.length === 2 ? poker.button : nextFunded(poker.button);
    poker.bigSeat = nextFunded(poker.smallSeat);
    poker.street = 'preflop';
    poker.currentBet = poker.bb;
    poker.lastRaise = poker.bb;
    poker.actedAt = room.players.map(() => null);
    room.started = true;
    room.handStarted = true;
    room.bettingRound = 1;
    room.players.forEach((_, index) => { room.foldedSeats[index] = !funded.includes(index); });
    for (const [blindSeat, amount, label] of [[poker.smallSeat, poker.sb, 'Small Blind'], [poker.bigSeat, poker.bb, 'Big Blind']]) {
      const paid = Math.min(amount, room.players[blindSeat].balance);
      commit(room, blindSeat, paid);
      log('blind', blindSeat, `${room.players[blindSeat].name} ลง ${label} ${paid.toLocaleString()} ชิป`, { amount: paid });
    }
    advance(room, poker.bigSeat, log, refund, settle);
    return;
  }
  if (!room.handStarted || poker.street === 'showdown' || room.turn !== seat) throw new Error('ยังไม่ถึงตาของคุณ');
  if (room.waitingNext !== null && action.type !== 'next') throw new Error('รอกดถัดไปเพื่อส่งตา');
  const { due, minTotal, canRaise } = bettingOptions(room, seat);
  const name = player.name;
  if (action.type === 'check') {
    if (due) throw new Error('ยังเช็กไม่ได้ เพราะมียอดที่ต้องตาม');
    room.waitingNext = seat;
    log('check', seat, `${name} เช็ก`);
    return;
  }
  if (action.type === 'next') {
    if (room.waitingNext !== seat) throw new Error('ต้องเช็กก่อนส่งตา');
    room.waitingNext = null;
  } else if (action.type === 'fold') {
    room.foldedSeats[seat] = true;
    log('fold', seat, `${name} หมอบ`);
  } else if (action.type === 'call') {
    if (!due) throw new Error('ไม่มียอดที่ต้องตาม');
    const amount = Math.min(due, player.balance);
    commit(room, seat, amount);
    log('call', seat, `${name} ตาม ${amount.toLocaleString()} ชิป${room.allIn[seat] ? ' · All-in' : ''}`, { amount });
  } else if (action.type === 'bet' || action.type === 'all_in') {
    const amount = action.type === 'all_in' ? player.balance : action.value;
    if (!Number.isSafeInteger(amount) || amount < 1 || amount > player.balance) throw new Error('ยอดเดิมพันไม่ถูกต้องหรือชิปคงเหลือไม่พอ');
    const total = room.contributions[seat] + amount;
    const wasBetOpen = poker.currentBet > 0;
    if (amount <= due) {
      if (amount !== player.balance && amount !== due) throw new Error('ต้องตามให้ครบหรือกด All-in');
    } else {
      if (!canRaise) throw new Error('เพิ่มเดิมพันไม่ได้ในจังหวะนี้');
      if (total < minTotal && amount !== player.balance) throw new Error(`ต้องลงรวมอย่างน้อย ${minTotal.toLocaleString()} ชิป หรือ All-in`);
      const previousBet = poker.currentBet;
      if (total >= minTotal) poker.lastRaise = previousBet < poker.bb ? total : total - previousBet;
      poker.currentBet = total;
    }
    commit(room, seat, amount);
    const kind = amount <= due ? 'call' : 'bet';
    const verb = kind === 'call' ? 'ตาม' : wasBetOpen ? 'เพิ่มเดิมพัน' : 'ลงเดิมพัน';
    log(kind, seat, `${name} ${verb} ${amount.toLocaleString()} ชิป${room.allIn[seat] ? ' · All-in' : ''}`, { amount });
  } else throw new Error('คำสั่งไม่ถูกต้อง');
  poker.actedAt[seat] = poker.currentBet;
  advance(room, seat, log, refund, settle);
}
