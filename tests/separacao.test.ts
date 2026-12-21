// Corpos não se atravessam: dois cavaleiros em pé ficam a pelo menos BODY_SEP um do outro (as cápsulas paravam a
// ~0,66 m, com ombro e braço da arma um dentro do outro), e a câmera travada num alvo colado separa os dois na tela.
import { describe, expect, it } from 'vitest';
import * as THREE from 'three/webgpu';
import { Sim } from '../src/sim/sim.ts';
import { BTN, neutralInput } from '../src/sim/input.ts';
import { flatWorld } from '../src/sim/world/arenas.ts';
import { BODY_SEP } from '../src/sim/knight/knight.ts';
import { ThirdPersonCam } from '../src/render/tpcam.ts';

describe('separação mínima entre cavaleiros', () => {
  it('andar e correr para cima do outro para a BODY_SEP', async () => {
    const sim = await Sim.create({ seed: 5, mode: 'sandbox', world: flatWorld() });
    const a = sim.addKnight({ x: 0, y: 0, z: 0 }, 0, 'fullplate', 'A');
    const b = sim.addKnight({ x: 0, y: 0, z: 4 }, Math.PI, 'duelist', 'B');
    const ia = neutralInput(0), ib = neutralInput(Math.PI);
    let min = 99;
    for (let i = 0; i < 420; i++) {
      ia.moveZ = 1;
      ia.buttons = i > 200 ? BTN.SPRINT : 0;
      sim.step([ia, ib]);
      min = Math.min(min, Math.hypot(a.pos.x - b.pos.x, a.pos.z - b.pos.z));
    }
    expect(min).toBeGreaterThan(BODY_SEP - 0.03);
    sim.dispose();
  });

  it('os dois andando um para o outro também não se cruzam, e quem foi empurrado ao nascer sai', async () => {
    const sim = await Sim.create({ seed: 6, mode: 'sandbox', world: flatWorld() });
    const a = sim.addKnight({ x: 0, y: 0, z: 0 }, 0, 'mail', 'A');
    const b = sim.addKnight({ x: 0, y: 0, z: 0.3 }, Math.PI, 'mail', 'B'); // nasceu dentro
    const ia = neutralInput(0), ib = neutralInput(Math.PI);
    for (let i = 0; i < 240; i++) sim.step([ia, ib]);
    expect(Math.hypot(a.pos.x - b.pos.x, a.pos.z - b.pos.z)).toBeGreaterThan(BODY_SEP - 0.05);
    for (let i = 0; i < 240; i++) { ia.moveZ = 1; ib.moveZ = 1; sim.step([ia, ib]); }
    expect(Math.hypot(a.pos.x - b.pos.x, a.pos.z - b.pos.z)).toBeGreaterThan(BODY_SEP - 0.05);
    sim.dispose();
  });
});

describe('câmera travada com o alvo colado', () => {
  const settle = (d: number) => {
    const cam = new THREE.PerspectiveCamera(), tp = new ThirdPersonCam(cam);
    const focus = new THREE.Vector3(0, 1.3, 0), lock = new THREE.Vector3(0, 1.3, d);
    tp.combat = 1;
    for (let i = 0; i < 180; i++) tp.update(focus, lock, 1 / 60, false);
    cam.updateMatrixWorld(true);
    const f = new THREE.Vector3(); cam.getWorldDirection(f);
    return { me: focus.clone().project(cam), foe: lock.clone().project(cam), pitch: Math.asin(f.y) };
  };

  it('a 0,95 m o jogador sai do meio da tela e o alvo continua visível', () => {
    const r = settle(BODY_SEP);
    expect(Math.abs(r.foe.x - r.me.x)).toBeGreaterThan(0.4);
    expect(Math.abs(r.foe.x)).toBeLessThan(0.3);
    expect(Math.abs(r.foe.y)).toBeLessThan(0.6);
    expect(r.pitch).toBeGreaterThan(-0.42); // não olha para baixo para dentro do próprio corpo
  });

  it('de longe a câmera é a de sempre (o ombro não abre)', () => {
    const near = settle(1), far = settle(4);
    expect(Math.abs(near.me.x - near.foe.x)).toBeGreaterThan(Math.abs(far.me.x - far.foe.x) * 0.5);
    expect(far.pitch).toBeGreaterThan(-0.2);
  });
});
