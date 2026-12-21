// Ladeiras: cavaleiro e cavalo parados numa rampa não podem escorregar; subindo, a velocidade no chão (ao longo da
// rampa) deve ficar perto da de terreno plano. Uso: node scripts/medir-ladeira.ts [--graus=10,20,30]
import { Sim } from '../src/sim/sim.ts';
import { BTN, neutralInput } from '../src/sim/input.ts';
import { rampWorld } from '../tests/lib/rampa.ts';

const arg = (k: string, d: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d;
const graus = arg('graus', '0,10,20,30,38').split(',').map(Number);

async function knight(deg: number) {
  const sim = await Sim.create({ seed: 3, mode: 'sandbox', world: rampWorld(deg) });
  const k = sim.addKnight({ x: 0, y: 30, z: 0 }, 0, 'plate', 'A');
  const ik = neutralInput(0);
  for (let i = 0; i < 90; i++) sim.step([ik]);
  const p0 = { ...k.pos };
  for (let i = 0; i < 600; i++) sim.step([ik]);
  const drift = Math.hypot(k.pos.x - p0.x, k.pos.z - p0.z);
  // subindo (+z é morro acima) e descendo, andando e correndo
  const speed = (mz: number, sprint: boolean) => {
    ik.moveZ = mz; ik.yaw = 0; ik.buttons = sprint ? BTN.SPRINT : 0;
    for (let i = 0; i < 60; i++) sim.step([ik]);
    const a = { ...k.pos };
    for (let i = 0; i < 60; i++) sim.step([ik]);
    const d = Math.hypot(k.pos.x - a.x, k.pos.y - a.y, k.pos.z - a.z);
    ik.moveZ = 0; ik.buttons = 0;
    for (let i = 0; i < 60; i++) sim.step([ik]);
    return d;
  };
  const up = speed(1, false), down = speed(-1, false), upRun = speed(1, true), downRun = speed(-1, true);
  const st = k.state;
  sim.dispose();
  return { drift, up, down, upRun, downRun, st };
}

async function horse(deg: number) {
  const sim = await Sim.create({ seed: 3, mode: 'sandbox', world: rampWorld(deg) });
  const k = sim.addKnight({ x: -1.4, y: 30, z: 0 }, 0, 'plate', 'A');
  const h = sim.addHorse({ x: 0, y: 30, z: 0 }, 0);
  const ik = neutralInput(0);
  for (let i = 0; i < 90; i++) sim.step([ik]);
  const p0 = { ...h.pos };
  for (let i = 0; i < 600; i++) sim.step([ik]);
  const drift = Math.hypot(h.pos.x - p0.x, h.pos.z - p0.z);
  // monta
  for (let i = 0; i < 60; i++) { ik.buttons = i < 2 ? BTN.INTERACT : 0; sim.step([ik]); }
  const mounted = k.mount === h.id;
  const p1 = { ...h.pos };
  for (let i = 0; i < 300; i++) sim.step([ik]);
  const driftRid = Math.hypot(h.pos.x - p1.x, h.pos.z - p1.z);
  const speed = (mz: number, btn: number) => {
    ik.moveZ = mz; ik.buttons = btn;
    for (let i = 0; i < 120; i++) sim.step([ik]);
    const a = { ...h.pos };
    for (let i = 0; i < 60; i++) sim.step([ik]);
    const d = Math.hypot(h.pos.x - a.x, h.pos.y - a.y, h.pos.z - a.z);
    ik.moveZ = 0; ik.buttons = 0;
    for (let i = 0; i < 120; i++) sim.step([ik]);
    return d;
  };
  const trotUp = speed(1, BTN.JOG);
  // vira morro abaixo (câmera para trás) e trota
  for (let i = 0; i < 240; i++) { ik.yaw = Math.min(Math.PI, i * 0.02); ik.moveZ = 1; sim.step([ik]); } ik.moveZ = 0;
  const trotDown = speed(1, BTN.JOG);
  sim.dispose();
  return { drift, mounted, driftRid, trotUp, trotDown };
}

for (const g of graus) {
  const a = await knight(g);
  const b = await horse(g);
  const f = (n: number) => n.toFixed(2).padStart(5);
  console.log(`${String(g).padStart(2)}°  cavaleiro: parado 10 s ${f(a.drift)} m | andar sobe ${f(a.up)} desce ${f(a.down)} | correr sobe ${f(a.upRun)} desce ${f(a.downRun)} m/s ao longo do chão (${a.st})`);
  console.log(`     cavalo:    solto 10 s ${f(b.drift)} m | montado 5 s ${f(b.driftRid)} m (${b.mounted ? 'montou' : 'NÃO montou'}) | trote sobe ${f(b.trotUp)} desce ${f(b.trotDown)} m/s`);
}
