import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import net from 'node:net';

async function openPort() {
  const server = net.createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}
async function start(port, dataDir) {
  const child = spawn(process.execPath, ['server.mjs'], {
    cwd: join(dirname(fileURLToPath(import.meta.url)), '..'),
    env: { ...process.env, PORT: String(port), DATA_DIR: dataDir },
    stdio: 'ignore'
  });
  const origin = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 50; i++) {
    if (child.exitCode !== null) throw new Error(`Server exited ${child.exitCode}`);
    try { const response = await fetch(origin); if (response.ok) return { child, origin }; } catch {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  child.kill();
  throw new Error('Server did not start');
}
async function request(origin, path, token, body) {
  const response = await fetch(origin + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await response.json();
  if (!response.ok) throw new Error(`${response.status}: ${data.error}`);
  return data;
}
test('Bet and Raise happen on chip placement; Call closes only betting round; win settles once', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'potmate-test-'));
  const port = await openPort();
  let service;
  try {
    service = await start(port, dataDir);
    const { origin } = service;
    const created = await request(origin, '/api/rooms', null, { name: 'A', initial: 100000 });
    const code = created.room.code;
    const joined = await request(origin, `/api/rooms/${code}/join`, null, { name: 'B' });
    await request(origin, `/api/rooms/${code}/actions`, created.token, { id: 'start-table', type: 'start' });
    const a = created.token, b = joined.token;
    let seq = 0;
    const act = (token, type, value) => request(origin, `/api/rooms/${code}/actions`, token, { id: `test-action-${++seq}`, type, value });
    await act(a, 'bet', 10000);
    let result = await act(b, 'call');
    assert.equal(result.room.pot, 20000);
    assert.equal(result.room.bettingRound, 2);
    assert.equal(result.room.fees, 0);
    await act(b, 'bet', 5000);
    result = await act(a, 'bet', 10000);
    assert.equal(result.room.responder, 1);
    result = await act(b, 'call');
    assert.equal(result.room.pot, 40000);
    assert.equal(result.room.bettingRound, 3);
    await act(a, 'claim');
    const confirmId = `test-action-${++seq}`;
    result = await request(origin, `/api/rooms/${code}/actions`, b, { id: confirmId, type: 'confirm' });
    assert.equal(result.room.pot, 0);
    assert.equal(result.room.fees, 200);
    assert.deepEqual(result.room.players.slice(0, 2).map(p => p.balance), [119800, 80000]);
    assert.equal(result.room.hand, 2);
    const again = await request(origin, `/api/rooms/${code}/actions`, b, { id: confirmId, type: 'confirm' });
    assert.equal(again.duplicate, true);
    assert.equal(again.room.players[0].balance, 119800);
    service.child.kill();
    await new Promise(resolve => service.child.once('exit', resolve));
    service = await start(await openPort(), dataDir);
    const restored = await request(service.origin, `/api/rooms/${code}`, a);
    assert.equal(restored.room.players[0].balance, 119800);
    assert.equal(restored.room.fees, 200);
    await request(service.origin, `/api/rooms/${code}/actions`, b, { id: `test-action-${++seq}`, type: 'bet', value: 1000 });
    await request(service.origin, `/api/rooms/${code}/actions`, a, { id: `test-action-${++seq}`, type: 'call' });
    await request(service.origin, `/api/rooms/${code}/actions`, a, { id: `test-action-${++seq}`, type: 'bet', value: 1000 });
    const folded = await request(service.origin, `/api/rooms/${code}/actions`, b, { id: `test-action-${++seq}`, type: 'fold' });
    assert.equal(folded.room.pot, 2000);
    assert.equal(folded.room.players[0].balance, 118800);
    await request(service.origin, `/api/rooms/${code}/actions`, a, { id: `test-action-${++seq}`, type: 'claim' });
    const foldedResult = await request(service.origin, `/api/rooms/${code}/actions`, b, { id: `test-action-${++seq}`, type: 'confirm' });
    assert.equal(foldedResult.room.pot, 0);
    assert.equal(foldedResult.room.fees, 210);
    assert.deepEqual(foldedResult.room.players.slice(0, 2).map(p => p.balance), [120790, 79000]);
  } finally {
    if (service && service.child.exitCode === null && service.child.signalCode === null) {
      service.child.kill();
      await new Promise(resolve => service.child.once('exit', resolve));
    }
    await rm(dataDir, { recursive: true, force: true });
  }
});
test('All-in and tie split the net pot; a short All-in returns the uncalled excess', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'potmate-allin-'));
  const service = await start(await openPort(), dataDir);
  try {
    const { origin } = service;
    const created = await request(origin, '/api/rooms', null, { name: 'A', initial: 100000 });
    const code = created.room.code;
    const joined = await request(origin, `/api/rooms/${code}/join`, null, { name: 'B' });
    await request(origin, `/api/rooms/${code}/actions`, created.token, { id: 'start-table', type: 'start' });
    const a = created.token, b = joined.token;
    let seq = 0;
    const act = (token, type, value) => request(origin, `/api/rooms/${code}/actions`, token, { id: `allin-action-${++seq}`, type, value });
    let result = await act(a, 'all_in');
    assert.equal(result.room.players[0].balance, 0);
    assert.equal(result.room.responder, 1);
    result = await act(b, 'call');
    assert.equal(result.room.pot, 200000);
    assert.deepEqual(result.room.allIn.slice(0, 2), [true, true]);
    await act(a, 'claim_tie');
    result = await act(b, 'confirm');
    assert.equal(result.room.fees, 1000);
    assert.deepEqual(result.room.players.slice(0, 2).map(p => p.balance), [99500, 99500]);
    await act(a, 'bet', 50000);
    await act(b, 'call');
    await act(a, 'claim');
    await act(b, 'confirm');
    await act(a, 'bet', 100000);
    result = await act(b, 'all_in');
    assert.equal(result.room.pot, 99000);
    assert.equal(result.room.players[0].balance, 99500);
    assert.equal(result.room.players[1].balance, 0);
    assert.equal(result.room.responder, null);
    await assert.rejects(act(a, 'bet', 1000));
    await act(a, 'claim');
    result = await act(b, 'confirm');
    assert.equal(result.room.fees, 1995);
    assert.deepEqual(result.room.players.slice(0, 2).map(p => p.balance), [198005, 0]);
  } finally {
    if (service.child.exitCode === null && service.child.signalCode === null) {
      service.child.kill();
      await new Promise(resolve => service.child.once('exit', resolve));
    }
    await rm(dataDir, { recursive: true, force: true });
  }
});
test('an odd chip after a tie goes to the alternating seat', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'potmate-tie-'));
  const service = await start(await openPort(), dataDir);
  try {
    const { origin } = service;
    const created = await request(origin, '/api/rooms', null, { name: 'A', initial: 2000 });
    const code = created.room.code;
    const joined = await request(origin, `/api/rooms/${code}/join`, null, { name: 'B' });
    await request(origin, `/api/rooms/${code}/actions`, created.token, { id: 'start-table', type: 'start' });
    const a = created.token, b = joined.token;
    let seq = 0;
    const act = (token, type, value) => request(origin, `/api/rooms/${code}/actions`, token, { id: `tie-action-${++seq}`, type, value });
    await act(a, 'bet', 1000);
    await act(b, 'call');
    await act(a, 'claim_tie');
    let result = await act(b, 'confirm');
    assert.deepEqual(result.room.players.slice(0, 2).map(p => p.balance), [1995, 1995]);
    await act(a, 'all_in');
    await act(b, 'call');
    result = await act(a, 'claim_tie');
    assert.deepEqual(result.room.pending.shares.slice(0, 2), [1985, 1986]);
    result = await act(b, 'confirm');
    assert.deepEqual(result.room.players.slice(0, 2).map(p => p.balance), [1985, 1986]);
    assert.equal(result.room.fees, 29);
  } finally {
    if (service.child.exitCode === null && service.child.signalCode === null) {
      service.child.kill();
      await new Promise(resolve => service.child.once('exit', resolve));
    }
    await rm(dataDir, { recursive: true, force: true });
  }
});
test('folding to an uncalled All-in returns it and can close a zero-pot hand', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'potmate-fold-'));
  const service = await start(await openPort(), dataDir);
  try {
    const { origin } = service;
    const created = await request(origin, '/api/rooms', null, { name: 'A', initial: 1000 });
    const code = created.room.code;
    const joined = await request(origin, `/api/rooms/${code}/join`, null, { name: 'B' });
    await request(origin, `/api/rooms/${code}/actions`, created.token, { id: 'start-table', type: 'start' });
    const a = created.token, b = joined.token;
    let seq = 0;
    const act = (token, type) => request(origin, `/api/rooms/${code}/actions`, token, { id: `fold-action-${++seq}`, type });
    await act(a, 'all_in');
    const folded = await act(b, 'fold');
    assert.equal(folded.room.pot, 0);
    assert.deepEqual(folded.room.players.slice(0, 2).map(p => p.balance), [1000, 1000]);
    await act(a, 'claim');
    const settled = await act(b, 'confirm');
    assert.equal(settled.room.hand, 2);
    assert.equal(settled.room.fees, 0);
    assert.deepEqual(settled.room.allIn.slice(0, 2), [false, false]);
  } finally {
    if (service.child.exitCode === null && service.child.signalCode === null) {
      service.child.kill();
      await new Promise(resolve => service.child.once('exit', resolve));
    }
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('four players answer each raise and all confirm a two-player tie', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'potmate-four-'));
  const service = await start(await openPort(), dataDir);
  try {
    const { origin } = service;
    const created = await request(origin, '/api/rooms', null, { name: 'A', initial: 100000 });
    const code = created.room.code;
    const tokens = [created.token];
    for (const name of ['B', 'C', 'D']) tokens.push((await request(origin, `/api/rooms/${code}/join`, null, { name })).token);
    await request(origin, `/api/rooms/${code}/actions`, created.token, { id: 'start-table', type: 'start' });
    let seq = 0;
    const act = (seat, type, value, winners) => request(origin, `/api/rooms/${code}/actions`, tokens[seat], { id: `four-action-${++seq}`, type, value, winners });
    let result = await act(0, 'bet', 10000);
    assert.equal(result.room.responder, 1);
    result = await act(1, 'call');
    assert.equal(result.room.responder, 2);
    await act(2, 'bet', 10000);
    result = await act(2, 'bet', 10000);
    assert.equal(result.room.responder, 3);
    for (const seat of [3, 0, 1]) result = await act(seat, 'call');
    assert.equal(result.room.responder, null);
    assert.equal(result.room.bettingRound, 2);
    assert.equal(result.room.pot, 80000);
    result = await act(0, 'claim_tie', undefined, [[0, 2]]);
    assert.deepEqual(result.room.pending.shares, [39800, 0, 39800, 0]);
    for (const seat of [1, 2]) {
      result = await act(seat, 'confirm');
      assert.equal(result.room.pot, 80000);
    }
    result = await act(3, 'confirm');
    assert.equal(result.room.pot, 0);
    assert.equal(result.room.fees, 400);
    assert.deepEqual(result.room.players.map(p => p.balance), [119800, 80000, 119800, 80000]);
  } finally {
    service.child.kill();
    await new Promise(resolve => service.child.once('exit', resolve));
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('short all-in creates a main pot and a side pot with separate winners', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'potmate-sidepot-'));
  const service = await start(await openPort(), dataDir);
  try {
    const { origin } = service;
    const created = await request(origin, '/api/rooms', null, { name: 'A', initial: 2000 });
    const code = created.room.code;
    const tokens = [created.token];
    for (const name of ['B', 'C', 'D']) tokens.push((await request(origin, `/api/rooms/${code}/join`, null, { name })).token);
    await request(origin, `/api/rooms/${code}/actions`, created.token, { id: 'start-table', type: 'start' });
    let seq = 0;
    const act = (seat, type, value, winners) => request(origin, `/api/rooms/${code}/actions`, tokens[seat], { id: `side-action-${++seq}`, type, value, winners });
    await act(0, 'bet', 1000);
    await act(1, 'call');
    await act(2, 'fold');
    await act(3, 'fold');
    await act(1, 'claim');
    for (const seat of [0, 2, 3]) await act(seat, 'confirm');
    await act(0, 'all_in');
    for (const seat of [1, 2, 3]) await act(seat, 'call');
    await act(1, 'bet', 1000);
    await act(2, 'call');
    const result = await act(3, 'call');
    assert.deepEqual(result.room.pots.map(p => p.amount), [4000, 3000]);
    await assert.rejects(act(0, 'claim'), /กองย่อย|ผู้ชนะ/);
    let proposed = await act(0, 'claim', undefined, [[0], [1]]);
    assert.deepEqual(proposed.room.pending.shares, [3980, 2985, 0, 0]);
    for (const seat of [1, 2, 3]) proposed = await act(seat, 'confirm');
    assert.equal(proposed.room.fees, 45);
    assert.equal(proposed.room.pot, 0);
  } finally {
    service.child.kill();
    await new Promise(resolve => service.child.once('exit', resolve));
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('a third player joins only between hands and receives the same starting stack', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'potmate-join-'));
  const service = await start(await openPort(), dataDir);
  try {
    const { origin } = service;
    const created = await request(origin, '/api/rooms', null, { name: 'A', initial: 10000 });
    const code = created.room.code;
    const joined = await request(origin, `/api/rooms/${code}/join`, null, { name: 'B' });
    await request(origin, `/api/rooms/${code}/actions`, created.token, { id: 'start-table', type: 'start' });
    let seq = 0;
    const act = (token, type, value) => request(origin, `/api/rooms/${code}/actions`, token, { id: `join-action-${++seq}`, type, value });
    await act(created.token, 'bet', 1000);
    await assert.rejects(request(origin, `/api/rooms/${code}/join`, null, { name: 'C' }), /รอจบตาเล่น/);
    await act(joined.token, 'call');
    await act(created.token, 'claim');
    await act(joined.token, 'confirm');
    const third = await request(origin, `/api/rooms/${code}/join`, null, { name: 'C' });
    assert.equal(third.room.seat, 2);
    assert.equal(third.room.players[2].balance, 10000);
    assert.equal(third.room.hand, 2);
    assert.equal(third.room.fees, 10);
  } finally {
    service.child.kill();
    await new Promise(resolve => service.child.once('exit', resolve));
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('Check waits for Next, passes the chance to Bet, and a full check cycle keeps the pot', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'potmate-check-'));
  const service = await start(await openPort(), dataDir);
  try {
    const { origin } = service;
    const created = await request(origin, '/api/rooms', null, { name: 'A', initial: 10000 });
    const code = created.room.code;
    const tokens = [created.token];
    for (const name of ['B', 'C']) tokens.push((await request(origin, `/api/rooms/${code}/join`, null, { name })).token);
    await request(origin, `/api/rooms/${code}/actions`, created.token, { id: 'start-table', type: 'start' });
    let seq = 0;
    const act = (seat, type, value) => request(origin, `/api/rooms/${code}/actions`, tokens[seat], { id: `check-action-${++seq}`, type, value });
    let result = await act(0, 'check');
    assert.equal(result.room.waitingNext, 0);
    await assert.rejects(act(1, 'bet', 1000), /Next|รอ/);
    result = await act(0, 'next');
    assert.equal(result.room.turn, 1);
    await assert.rejects(act(2, 'bet', 1000), /ตา|รอ/);
    await act(1, 'check');
    result = await act(1, 'next');
    assert.equal(result.room.turn, 2);
    result = await act(2, 'bet', 1000);
    assert.equal(result.room.responder, 0);
    await act(0, 'call');
    result = await act(1, 'call');
    assert.equal(result.room.pot, 3000);
    assert.equal(result.room.bettingRound, 2);
    for (const seat of [0, 1, 2]) {
      await act(seat, 'check');
      result = await act(seat, 'next');
    }
    assert.equal(result.room.pot, 3000);
    assert.equal(result.room.bettingRound, 3);
    assert.equal(result.room.turn, null);
  } finally {
    service.child.kill();
    await new Promise(resolve => service.child.once('exit', resolve));
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('lobby starts on host command and six seats can complete a hand', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'potmate-lobby-'));
  const service = await start(await openPort(), dataDir);
  try {
    const { origin } = service;
    const { room, token } = await request(origin, '/api/rooms', null, { name: 'Host', initial: 20000 });
    const path = '/api/rooms/' + room.code;
    const tokens = [token];
    let seq = 0;
    const act = (seat, type, value) => request(origin, path + '/actions', tokens[seat], { id: 'lobby-action-' + ++seq, type, value });
    await assert.rejects(act(0, 'start'), /400/);
    for (let seat = 1; seat < 6; seat++) {
      const joined = await request(origin, path + '/join', null, { name: 'Player ' + seat });
      assert.equal(joined.room.seat, seat);
      assert.equal(joined.room.started, false);
      tokens.push(joined.token);
    }
    await assert.rejects(act(1, 'start'), /400/);
    await assert.rejects(act(0, 'bet', 1000), /400/);
    assert.equal((await act(0, 'start')).room.started, true);
    await act(0, 'bet', 1000);
    for (let seat = 1; seat < 6; seat++) await act(seat, 'call');
    assert.equal((await act(0, 'claim')).room.pot, 6000);
    for (let seat = 1; seat < 5; seat++) assert.equal((await act(seat, 'confirm')).room.pot, 6000);
    const result = await act(5, 'confirm');
    assert.equal(result.room.pot, 0);
    assert.equal(result.room.fees, 30);
    assert.equal(result.room.players[0].balance, 24970);
  } finally {
    service.child.kill();
    await new Promise(resolve => service.child.once('exit', resolve));
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('Holdem posts blinds, enforces turn and raise size, and plays every street', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'potmate-holdem-'));
  const service = await start(await openPort(), dataDir);
  try {
    const { origin } = service;
    const created = await request(origin, '/api/rooms', null, { name: 'A', initial: 10000, sb: 100, bb: 200 });
    const path = '/api/rooms/' + created.room.code;
    const tokens = [created.token];
    for (const name of ['B', 'C']) tokens.push((await request(origin, path + '/join', null, { name })).token);
    let seq = 0;
    const act = (seat, type, extra = {}) => request(origin, path + '/actions', tokens[seat], { id: 'holdem-' + ++seq, type, ...extra });
    await assert.rejects(act(1, 'blinds', { sb: 200, bb: 400 }), /400/);
    let { room } = await act(0, 'start');
    assert.deepEqual([room.poker.button, room.poker.smallSeat, room.poker.bigSeat, room.turn, room.pot], [0, 1, 2, 0, 300]);
    await assert.rejects(act(1, 'call'), /400/);
    await assert.rejects(act(0, 'check'), /400/);
    await assert.rejects(act(0, 'bet', { value: 399 }), /400/);
    await assert.rejects(act(0, 'blinds', { sb: 200, bb: 400 }), /400/);
    await act(0, 'call');
    await act(1, 'call');
    ({ room } = await act(2, 'check'));
    assert.equal(room.poker.street, 'preflop');
    ({ room } = await act(2, 'next'));
    assert.deepEqual([room.poker.street, room.turn, room.pot], ['flop', 1, 600]);
    for (const expected of ['turn', 'river', 'showdown']) {
      for (const seat of [1, 2, 0]) {
        await act(seat, 'check');
        ({ room } = await act(seat, 'next'));
      }
      assert.equal(room.poker.street, expected);
    }
    await act(0, 'claim', { winners: [[0]] });
    await act(1, 'confirm');
    ({ room } = await act(2, 'confirm'));
    assert.deepEqual([room.poker.street, room.pot, room.players[0].balance], ['between', 0, 10397]);
    await act(0, 'blinds', { sb: 150, bb: 300 });
    ({ room } = await act(0, 'deal'));
    assert.deepEqual([room.poker.button, room.poker.smallSeat, room.poker.bigSeat, room.turn, room.pot], [1, 2, 0, 1, 450]);
    await act(1, 'fold');
    ({ room } = await act(2, 'fold'));
    assert.deepEqual([room.poker.street, room.pot, room.hand], ['between', 0, 3]);
  } finally {
    service.child.kill();
    await new Promise(resolve => service.child.once('exit', resolve));
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('Holdem heads-up gives the button the small blind and reverses action on the flop', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'potmate-headsup-'));
  const service = await start(await openPort(), dataDir);
  try {
    const created = await request(service.origin, '/api/rooms', null, { name: 'A', initial: 1000, sb: 50, bb: 100 });
    const path = '/api/rooms/' + created.room.code;
    const { token } = await request(service.origin, path + '/join', null, { name: 'B' });
    let seq = 0;
    const act = (seat, type) => request(service.origin, path + '/actions', seat ? token : created.token, { id: 'headsup-' + ++seq, type });
    let { room } = await act(0, 'start');
    assert.deepEqual([room.poker.button, room.poker.smallSeat, room.poker.bigSeat, room.turn], [0, 0, 1, 0]);
    await act(0, 'call');
    await act(1, 'check');
    ({ room } = await act(1, 'next'));
    assert.deepEqual([room.poker.street, room.turn], ['flop', 1]);
    await act(1, 'all_in');
    ({ room } = await act(0, 'call'));
    assert.deepEqual([room.poker.street, room.turn, room.pot], ['showdown', null, 2000]);
  } finally {
    service.child.kill();
    await new Promise(resolve => service.child.once('exit', resolve));
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('Holdem short all-ins keep side-pot eligibility and reject a raise with no opponent able to respond', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'potmate-short-holdem-'));
  const service = await start(await openPort(), dataDir);
  try {
    const { origin } = service;
    const created = await request(origin, '/api/rooms', null, { name: 'A', initial: 1000, sb: 50, bb: 100 });
    const path = '/api/rooms/' + created.room.code;
    const tokens = [created.token];
    for (const name of ['B', 'C']) tokens.push((await request(origin, path + '/join', null, { name })).token);
    let seq = 0;
    const act = (seat, type, extra = {}) => request(origin, path + '/actions', tokens[seat], { id: 'short-holdem-' + ++seq, type, ...extra });
    await act(0, 'start');
    await act(0, 'bet', { value: 300 });
    await act(1, 'call');
    await act(2, 'fold');
    for (let street = 0; street < 3; street++) {
      for (const seat of [1, 0]) {
        await act(seat, 'check');
        await act(seat, 'next');
      }
    }
    await act(0, 'claim', { winners: [[0]] });
    await act(1, 'confirm');
    await act(2, 'confirm');
    await act(0, 'deal');
    await act(1, 'all_in');
    await act(2, 'all_in');
    await assert.rejects(act(0, 'all_in'), /400/);
    const { room } = await act(0, 'call');
    assert.equal(room.poker.street, 'showdown');
    assert.deepEqual(room.pots, [
      { amount: 2100, eligible: [0, 1, 2] },
      { amount: 400, eligible: [0, 2] }
    ]);
    await assert.rejects(act(1, 'claim', { winners: [[1], [1]] }), /400/);
    await act(1, 'claim', { winners: [[1], [2]] });
    await act(0, 'confirm');
    const ended = await act(2, 'confirm');
    assert.equal(ended.room.poker.street, 'between');
    assert.deepEqual(ended.room.players.map(player => player.balance), [497, 2090, 398]);
  } finally {
    service.child.kill();
    await new Promise(resolve => service.child.once('exit', resolve));
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('Kaeng five-person win and directed flow transfer conserve total points', async () => {
  const { scoreChange } = await import('../public/kaeng-score.mjs');
  const win = scoreChange(5, { type: 'win', receiver: 2 });
  assert.deepEqual(win, [-1, -1, 4, -1, -1]);
  const flow = scoreChange(5, { type: 'flow', receiver: 0, payer: 2, amount: 2 });
  assert.deepEqual(flow, [2, 0, -2, 0, 0]);
  assert.deepEqual(win.map((points, index) => points + flow[index]), [1, -1, 2, -1, -1]);
  assert.throws(() => scoreChange(5, { type: 'flow', receiver: 2, payer: 2, amount: 1 }));
  assert.throws(() => scoreChange(5, { type: 'flow', receiver: 0, payer: 2, amount: 0 }));
});
