import { describe, it, expect } from 'vitest';
import { Room, STARVE_RELEASE, type Peer } from '../src/net/room.ts';
import { encodeInput, type ServerMsg } from '../src/net/proto.ts';
import { BTN, STANCE, neutralInput, stanceOf, withStance } from '../src/sim/input.ts';

/** Um jogador falso: guarda o que o servidor manda. */
const peer = (name: string) => {
  const got: ServerMsg[] = [];
  const p: Peer & { got: ServerMsg[] } = { name, got, send: (m) => { got.push(m); } };
  return p;
};

describe('online: sala do servidor', () => {
  it('jogador que some (Alt+Tab, aba escondida) solta as teclas: o cavaleiro para em vez de seguir andando e cortando', async () => {
    const room = new Room('ABCD', { mode: 'duel', difficulty: 'escudeiro', teamSize: 2, count: 2 }, 5);
    const a = peer('Ana'), b = peer('Bia');
    room.join(a, 'duelist'); room.join(b, 'mail');
    await room.start();
    room.onMessage(a, { t: 'ready' }); room.onMessage(b, { t: 'ready' });
    const m = room.match!, ka = m.seatKnights[0];
    const held = neutralInput(ka.yaw);
    held.moveZ = 1; held.buttons = BTN.ATTACK | BTN.SPRINT | withStance(0, STANCE.left); held.pitch = 0.2;
    // A manda um passo andando com o ataque segurado e some; B segue mandando entrada parada
    room.onMessage(a, { t: 'in', seq: 0, f: [encodeInput(held)] });
    for (let s = 0; s < STARVE_RELEASE + 10; s++) {
      room.onMessage(b, { t: 'in', seq: s, f: [encodeInput(neutralInput(m.seatKnights[1].yaw))] });
      room.tick();
      const f = m.inputs[ka.id];
      if (s < STARVE_RELEASE) {
        // um engasgo curto da rede repete a última entrada (segurar a guarda não pisca)
        expect(f.moveZ).toBe(1);
        expect(f.buttons & BTN.ATTACK).toBeTruthy();
      }
    }
    const f = m.inputs[ka.id];
    expect(f.moveZ).toBe(0);
    expect(f.moveX).toBe(0);
    expect(f.buttons & ~(3 << 12)).toBe(0);
    // a postura da guarda e a mira ficam onde estavam
    expect(stanceOf(f.buttons)).toBe(STANCE.left);
    expect(f.pitch).toBeCloseTo(0.2, 4);
    // a entrada que vai para os clientes é a mesma que o servidor usou
    const last = a.got.filter((x) => x.t === 'f').at(-1) as Extract<ServerMsg, { t: 'f' }>;
    expect(last.f.at(-1)![ka.id][1]).toBe(0);
    // quando volta a mandar, anda de novo
    room.onMessage(a, { t: 'in', seq: 1, f: [encodeInput(held)] });
    room.tick();
    expect(m.inputs[ka.id].moveZ).toBe(1);
    room.dispose();
  }, 30000);

  it('entrada absurda da rede é limitada (movimento no máximo 1, mira de verdade)', async () => {
    const room = new Room('ABCE', { mode: 'duel', difficulty: 'escudeiro', teamSize: 2, count: 2 }, 9);
    const a = peer('Ana');
    room.join(a, 'duelist');
    await room.start();
    room.onMessage(a, { t: 'ready' });
    const ka = room.match!.seatKnights[0];
    room.onMessage(a, { t: 'in', seq: 0, f: [[9999, -9999, 31416, 99999, BTN.GUARD, 3, 7]] });
    room.tick();
    const f = room.match!.inputs[ka.id];
    expect(f.moveX).toBe(1);
    expect(f.moveZ).toBe(-1);
    expect(f.pitch).toBeCloseTo(Math.PI / 2, 3);
    expect(f.slot).toBe(2);
    expect(f.buttons).toBe(BTN.GUARD);
    room.dispose();
  }, 30000);
});
