// Sangue: gotas (jato, respingo, gotejamento), névoa, decalques no chão e nas paredes, poças embaixo de quem sangra,
// jatos pulsantes nos cotos, respingo na tela e chuva lavando tudo devagar. Só lê a sim (eventos e poses).
import * as THREE from 'three/webgpu';
import { float, floor, instancedBufferAttribute, mix, mod, reflectVector, smoothstep, texture, uv, varying, vec2, vec3 } from 'three/tsl';
import type { SimEvent } from '../sim/events.ts';
import type { Sim } from '../sim/sim.ts';
import type { StaticBox } from '../sim/world/types.ts';
import { BONES, B } from '../sim/skeleton.ts';
import { effectOutputs, type Gfx } from './gfx.ts';
import { LiteMaterial, skyGradient } from './light.ts';

/** Visual não é a sim: pode usar Math.random. */
const rnd = Math.random;
type P3 = { x: number; y: number; z: number };

// ---------------- textura de respingos (atlas 2x2: 3 respingos + 1 poça) ----------------
function splatAtlas(): THREE.CanvasTexture {
  const S = 512, H = S / 2;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d')!;
  g.clearRect(0, 0, S, S);
  const blob = (cx: number, cy: number, r: number, a: number, wobble = 0.25, pts = 18) => {
    g.beginPath();
    for (let i = 0; i <= pts; i++) {
      const t = (i / pts) * Math.PI * 2;
      const rr = r * (1 + (rnd() - 0.5) * wobble * 2);
      const x = cx + Math.cos(t) * rr, y = cy + Math.sin(t) * rr;
      if (i === 0) g.moveTo(x, y); else g.quadraticCurveTo(cx + Math.cos(t - 0.17) * rr * 1.08, cy + Math.sin(t - 0.17) * rr * 1.08, x, y);
    }
    g.closePath();
    // R = espessura (centro mais escuro), A = cobertura
    const grd = g.createRadialGradient(cx, cy, 0, cx, cy, r * 1.2);
    grd.addColorStop(0, `rgba(255,0,0,${a})`);
    grd.addColorStop(0.7, `rgba(150,0,0,${a})`);
    grd.addColorStop(1, `rgba(60,0,0,${a * 0.9})`);
    g.fillStyle = grd;
    g.fill();
  };
  for (let cell = 0; cell < 4; cell++) {
    const ox = (cell % 2) * H, oy = Math.floor(cell / 2) * H, cx = ox + H / 2, cy = oy + H / 2;
    g.save();
    g.beginPath(); g.rect(ox + 2, oy + 2, H - 4, H - 4); g.clip();
    if (cell === 3) {
      // poça: bolha grande e lisa com lóbulos
      blob(cx, cy, H * 0.3, 1, 0.12, 26);
      for (let i = 0; i < 6; i++) { const t = rnd() * 6.28, d = H * (0.16 + rnd() * 0.12); blob(cx + Math.cos(t) * d, cy + Math.sin(t) * d, H * (0.1 + rnd() * 0.08), 1, 0.15, 14); }
    } else {
      blob(cx, cy, H * (0.13 + rnd() * 0.05), 1, 0.35);
      // gotas satélite e riscos para fora
      const n = 10 + Math.floor(rnd() * 12);
      for (let i = 0; i < n; i++) {
        const t = rnd() * 6.28, d = H * (0.15 + rnd() * 0.3), r = H * (0.008 + rnd() * rnd() * 0.05);
        blob(cx + Math.cos(t) * d, cy + Math.sin(t) * d, r, 0.85 + rnd() * 0.15, 0.3, 10);
        if (rnd() < 0.4) {
          g.strokeStyle = 'rgba(160,0,0,0.8)'; g.lineWidth = r * 0.9; g.lineCap = 'round';
          g.beginPath(); g.moveTo(cx + Math.cos(t) * H * 0.1, cy + Math.sin(t) * H * 0.1); g.lineTo(cx + Math.cos(t) * d, cy + Math.sin(t) * d); g.stroke();
        }
      }
    }
    g.restore();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.NoColorSpace;
  t.anisotropy = 4;
  return t;
}

/** Céu na superfície molhada do sangue: fraco, senão o sol baixo deixava a poça branca. */
const bloodSky = () => skyGradient(reflectVector).mul(0.3);

// ---------------- decalques (instanciados: um draw call) ----------------
class DecalSet {
  readonly mesh: THREE.InstancedMesh;
  /** x: célula do atlas, y: opacidade, z: lavado pela chuva, w: seco */
  readonly data: THREE.InstancedBufferAttribute;
  readonly n: number;
  next = 0;
  private readonly age: Float32Array;
  private readonly m = new THREE.Matrix4(); private readonly q = new THREE.Quaternion(); private readonly q2 = new THREE.Quaternion();
  private readonly p = new THREE.Vector3(); private readonly s = new THREE.Vector3(); private readonly up = new THREE.Vector3(0, 1, 0);
  private readonly nv = new THREE.Vector3();

  constructor(n: number, atlas: THREE.Texture, order: number) {
    this.n = n;
    const geo = new THREE.PlaneGeometry(1, 1);
    geo.rotateX(-Math.PI / 2);
    this.data = new THREE.InstancedBufferAttribute(new Float32Array(n * 4), 4);
    this.data.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aDecal', this.data);
    const d = instancedBufferAttribute(this.data) as any;
    // (no vértice e arredondada: o inteiro interpolado vira 1,9999 na borda e o pixel pega a mancha vizinha)
    const cell = floor(d.x.add(0.5));
    const tuv = varying(uv().mul(0.5).add(vec2(mod(cell, 2), floor(cell.div(2))).mul(0.5)));
    const t = texture(atlas, tuv);
    // sangue grosso é mais escuro (a luz não volta); na borda fina ele é mais vivo
    const wet = mix(vec3(0.17, 0.007, 0.005), vec3(0.075, 0.002, 0.002), smoothstep(0.25, 0.9, t.r));
    const dry = vec3(0.045, 0.007, 0.005), washed = vec3(0.10, 0.042, 0.036);
    const mat = new LiteMaterial({
      color: mix(mix(wet, dry, d.w), washed, d.z.mul(0.7)), rough: mix(float(0.34), float(0.75), d.w),
      spec: true, reflect: bloodSky(), f0: 0.012,
    });
    mat.opacityNode = t.a.mul(d.y).mul(float(1).sub(d.z.mul(0.85)));
    mat.transparent = true;
    mat.depthWrite = false;
    mat.polygonOffset = true;
    mat.polygonOffsetFactor = -2 - order;
    mat.polygonOffsetUnits = -2 - order;
    this.mesh = new THREE.InstancedMesh(geo, mat, n);
    this.mesh.frustumCulled = false;
    this.mesh.receiveShadow = true;
    this.mesh.castShadow = false;
    this.mesh.renderOrder = 1 + order;
    this.age = new Float32Array(n);
    this.m.makeScale(0, 0, 0);
    for (let i = 0; i < n; i++) this.mesh.setMatrixAt(i, this.m);
  }

  /** Coloca (ou recoloca) o decalque i. */
  set(i: number, pos: P3, normal: P3, size: number, cell: number, rot: number, opacity = 1) {
    this.nv.set(normal.x, normal.y, normal.z);
    this.q.setFromUnitVectors(this.up, this.nv);
    this.q2.setFromAxisAngle(this.up, rot);
    this.q.multiply(this.q2);
    this.p.set(pos.x + normal.x * 0.004, pos.y + normal.y * 0.004, pos.z + normal.z * 0.004);
    this.s.set(size, 1, size);
    this.m.compose(this.p, this.q, this.s);
    this.mesh.setMatrixAt(i, this.m);
    this.mesh.instanceMatrix.needsUpdate = true;
    const a = this.data.array as Float32Array;
    a[i * 4] = cell; a[i * 4 + 1] = opacity; a[i * 4 + 2] = 0; a[i * 4 + 3] = 0;
    this.data.needsUpdate = true;
    this.age[i] = 0;
  }

  add(pos: P3, normal: P3, size: number, cell = Math.floor(rnd() * 3)): number {
    const i = this.next; this.next = (this.next + 1) % this.n;
    this.set(i, pos, normal, size, cell, rnd() * Math.PI * 2);
    return i;
  }

  /** Seca com o tempo; a chuva lava (some devagar). */
  update(dt: number, rain: number) {
    const a = this.data.array as Float32Array;
    let any = false, live = false;
    for (let i = 0; i < this.n; i++) {
      if (a[i * 4 + 1] <= 0) continue;
      live = true;
      this.age[i] += dt;
      const dry = Math.min(1, this.age[i] / 90) * (1 - rain);
      if (Math.abs(dry - a[i * 4 + 3]) > 0.01) { a[i * 4 + 3] = dry; any = true; }
      if (rain > 0) {
        a[i * 4 + 2] = Math.min(1, a[i * 4 + 2] + rain * dt / 80);
        if (a[i * 4 + 2] >= 1) { a[i * 4 + 1] = 0; this.m.makeScale(0, 0, 0); this.mesh.setMatrixAt(i, this.m); this.mesh.instanceMatrix.needsUpdate = true; }
        any = true;
      }
    }
    if (any) this.data.needsUpdate = true;
    // nenhum decalque no mundo ainda (ou a chuva lavou todos): sem draw call
    this.mesh.visible = live;
  }
}

// ---------------- gotas ----------------
class Drops {
  readonly n: number;
  readonly mesh: THREE.InstancedMesh;
  readonly pos: Float32Array; readonly vel: Float32Array; readonly life: Float32Array; readonly size: Float32Array;
  /** decalque ao pousar (0 = não) */
  readonly mark: Float32Array;
  next = 0;
  private m = new THREE.Matrix4(); private q = new THREE.Quaternion(); private sc = new THREE.Vector3(); private p = new THREE.Vector3();
  private up = new THREE.Vector3(0, 1, 0); private v = new THREE.Vector3();
  constructor(n: number) {
    this.n = n;
    const mat = new LiteMaterial({ color: vec3(0.13, 0.003, 0.002), rough: float(0.3), wrap: 0.35, spec: true, reflect: bloodSky(), f0: 0.035 });
    this.mesh = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 0), mat, n);
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = false;
    this.pos = new Float32Array(n * 3); this.vel = new Float32Array(n * 3); this.life = new Float32Array(n); this.size = new Float32Array(n);
    this.mark = new Float32Array(n);
    this.m.makeScale(0, 0, 0);
    for (let i = 0; i < n; i++) this.mesh.setMatrixAt(i, this.m);
  }
  emit(x: number, y: number, z: number, vx: number, vy: number, vz: number, life: number, size: number, mark: number) {
    const i = this.next; this.next = (this.next + 1) % this.n;
    this.pos[i * 3] = x; this.pos[i * 3 + 1] = y; this.pos[i * 3 + 2] = z;
    this.vel[i * 3] = vx; this.vel[i * 3 + 1] = vy; this.vel[i * 3 + 2] = vz;
    this.life[i] = life; this.size[i] = size; this.mark[i] = mark;
  }
}

// ---------------- névoa ----------------
class Mist {
  readonly n: number;
  readonly mesh: THREE.InstancedMesh;
  readonly data: THREE.InstancedBufferAttribute;
  private pos: Float32Array; private vel: Float32Array; private life: Float32Array; private max: Float32Array; private size: Float32Array;
  private next = 0;
  private m = new THREE.Matrix4(); private p = new THREE.Vector3(); private s = new THREE.Vector3();
  constructor(n: number) {
    this.n = n;
    const geo = new THREE.PlaneGeometry(1, 1);
    this.data = new THREE.InstancedBufferAttribute(new Float32Array(n), 1);
    this.data.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aAlpha', this.data);
    const a = instancedBufferAttribute(this.data, 'float') as any;
    const mat = new LiteMaterial({ color: vec3(0.15, 0.006, 0.005), wrap: 1 });
    const r = uv().sub(0.5).length().mul(2);
    mat.opacityNode = float(1).sub(smoothstep(0.1, 1, r)).mul(a);
    mat.transparent = true;
    mat.depthWrite = false;
    mat.side = THREE.DoubleSide;
    mat.mrtNode = effectOutputs();
    this.mesh = new THREE.InstancedMesh(geo, mat, n);
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = false;
    this.mesh.renderOrder = 3;
    this.pos = new Float32Array(n * 3); this.vel = new Float32Array(n * 3); this.life = new Float32Array(n); this.max = new Float32Array(n).fill(1);
    this.size = new Float32Array(n);
    this.m.makeScale(0, 0, 0);
    for (let i = 0; i < n; i++) this.mesh.setMatrixAt(i, this.m);
  }
  puff(at: P3, dir: P3, count: number, speed: number) {
    for (let k = 0; k < count; k++) {
      const i = this.next; this.next = (this.next + 1) % this.n;
      const s = speed * (0.3 + rnd() * 0.7);
      this.pos[i * 3] = at.x; this.pos[i * 3 + 1] = at.y; this.pos[i * 3 + 2] = at.z;
      this.vel[i * 3] = dir.x * s + (rnd() - 0.5) * 0.8; this.vel[i * 3 + 1] = dir.y * s + (rnd() - 0.3) * 0.6; this.vel[i * 3 + 2] = dir.z * s + (rnd() - 0.5) * 0.8;
      this.life[i] = this.max[i] = 0.5 + rnd() * 0.6;
      this.size[i] = 0.05 + rnd() * 0.08;
    }
  }
  update(dt: number, camQ: THREE.Quaternion) {
    const a = this.data.array as Float32Array;
    let any = false;
    for (let i = 0; i < this.n; i++) {
      if (this.life[i] <= 0) { if (this.size[i] > 0) { this.size[i] = 0; a[i] = 0; this.m.makeScale(0, 0, 0); this.mesh.setMatrixAt(i, this.m); any = true; } continue; }
      any = true;
      this.life[i] -= dt;
      const j = i * 3, d = Math.exp(-3.5 * dt);
      this.vel[j] *= d; this.vel[j + 1] = this.vel[j + 1] * d - 0.6 * dt; this.vel[j + 2] *= d;
      this.pos[j] += this.vel[j] * dt; this.pos[j + 1] += this.vel[j + 1] * dt; this.pos[j + 2] += this.vel[j + 2] * dt;
      const t = Math.max(0, this.life[i] / this.max[i]);
      a[i] = 0.55 * t * Math.min(1, (1 - t) * 8);
      const sz = this.size[i] * (1 + (1 - t) * 3.5);
      this.p.set(this.pos[j], this.pos[j + 1], this.pos[j + 2]);
      this.s.set(sz, sz, sz);
      this.m.compose(this.p, camQ, this.s);
      this.mesh.setMatrixAt(i, this.m);
    }
    if (any) { this.mesh.instanceMatrix.needsUpdate = true; this.data.needsUpdate = true; }
    this.mesh.visible = any;
  }
}

// ---------------- respingo na tela (DOM, custo zero quando parado) ----------------
class ScreenBlood {
  readonly canvas: HTMLCanvasElement;
  private g: CanvasRenderingContext2D;
  private sprites: HTMLCanvasElement[] = [];
  private splats: { img: HTMLCanvasElement; x: number; y: number; s: number; t: number; life: number; drip: number; rot: number }[] = [];
  private active = false;
  constructor() {
    this.canvas = document.createElement('canvas');
    this.canvas.id = 'blood-screen';
    Object.assign(this.canvas.style, { position: 'fixed', inset: '0', width: '100%', height: '100%', pointerEvents: 'none', zIndex: '4' });
    document.getElementById('app')?.appendChild(this.canvas);
    this.g = this.canvas.getContext('2d')!;
    for (let v = 0; v < 6; v++) this.sprites.push(this.makeSprite());
    this.resize();
    window.addEventListener('resize', () => this.resize());
  }
  private resize() {
    this.canvas.width = Math.round(window.innerWidth / 2);
    this.canvas.height = Math.round(window.innerHeight / 2);
  }
  private makeSprite(): HTMLCanvasElement {
    const S = 256, c = document.createElement('canvas');
    c.width = c.height = S;
    const g = c.getContext('2d')!;
    // gota na lente: escura, borda mais densa, brilho pequeno; desfocada (está fora de foco, colada na câmera)
    const drop = (x: number, y: number, r: number, a: number) => {
      const grd = g.createRadialGradient(x, y, r * 0.1, x, y, r);
      grd.addColorStop(0, `rgba(48,2,2,${a * 0.75})`);
      grd.addColorStop(0.8, `rgba(36,1,1,${a * 0.9})`);
      grd.addColorStop(1, 'rgba(20,0,0,0)');
      g.fillStyle = grd;
      g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
      if (r > 6) {
        g.fillStyle = `rgba(255,190,170,${0.12 * a})`;
        g.beginPath(); g.ellipse(x - r * 0.35, y - r * 0.4, r * 0.22, r * 0.12, -0.6, 0, Math.PI * 2); g.fill();
      }
    };
    g.filter = 'blur(1.5px)';
    drop(128, 128, 18 + rnd() * 16, 0.95);
    for (let i = 0; i < 14; i++) {
      const t = rnd() * 6.28, d = 24 + rnd() * 80;
      drop(128 + Math.cos(t) * d, 128 + Math.sin(t) * d, 2 + rnd() * rnd() * 11, 0.7 + rnd() * 0.3);
    }
    for (let i = 0; i < 2; i++) {
      const x = 118 + rnd() * 20, len = 30 + rnd() * 70;
      g.strokeStyle = 'rgba(40,1,1,0.7)'; g.lineWidth = 2 + rnd() * 4; g.lineCap = 'round';
      g.beginPath(); g.moveTo(x, 132); g.lineTo(x + (rnd() - 0.5) * 6, 132 + len); g.stroke();
    }
    return c;
  }
  /** Respingo: força 0..1. */
  hit(strength: number) {
    const W = this.canvas.width, H = this.canvas.height;
    const n = Math.round(1 + strength * 3.5);
    for (let i = 0; i < n; i++) {
      // nas bordas e cantos, raramente no centro
      const edge = rnd() < 0.8;
      const x = edge ? (rnd() < 0.5 ? rnd() * 0.3 : 0.7 + rnd() * 0.3) * W : (0.3 + rnd() * 0.4) * W;
      const y = (rnd() * 0.9) * H;
      this.splats.push({ img: this.sprites[Math.floor(rnd() * this.sprites.length)], x, y, s: (0.15 + rnd() * 0.35) * H * (0.6 + strength * 0.6), t: 0, life: 2.5 + rnd() * 2.5, drip: 6 + rnd() * 14, rot: rnd() * 6.28 });
    }
    if (this.splats.length > 40) this.splats.splice(0, this.splats.length - 40);
    this.active = true;
  }
  update(dt: number) {
    if (!this.active) return;
    const g = this.g;
    g.clearRect(0, 0, this.canvas.width, this.canvas.height);
    for (const s of this.splats) {
      s.t += dt;
      s.y += s.drip * dt * Math.max(0, 1 - s.t / s.life);
      const a = Math.max(0, 1 - s.t / s.life);
      g.globalAlpha = Math.min(1, a * 1.6) * 0.8;
      g.save(); g.translate(s.x, s.y); g.rotate(s.rot);
      g.drawImage(s.img, -s.s / 2, -s.s / 2, s.s, s.s);
      g.restore();
    }
    g.globalAlpha = 1;
    this.splats = this.splats.filter((s) => s.t < s.life);
    if (!this.splats.length) { this.active = false; g.clearRect(0, 0, this.canvas.width, this.canvas.height); }
  }
}

interface Jet { knight: number; bone: number; t: number; deathT: number }
interface Pool { idx: number; x: number; z: number; y: number; vol: number; nx: number; ny: number; nz: number }

// ---------------- orquestra ----------------
export class Gore {
  private drops: Drops;
  private decals: DecalSet;
  private pools: DecalSet;
  private mist: Mist;
  private screen: ScreenBlood;
  private jets: Jet[] = [];
  private poolOf = new Map<number, Pool>();
  private dripAcc = new Map<number, number>();
  /** 0..1: a chuva lava o sangue */
  rain = 0;
  /** escala do respingo na tela (menor na câmera cinematográfica) */
  screenScale = 1;
  /** altura do chão (heightfield) */
  groundAt: (x: number, z: number) => number = () => 0;
  private boxes: { c: THREE.Vector3; h: THREE.Vector3; qi: THREE.Quaternion; q: THREE.Quaternion; r: number }[] = [];
  private markBudget = 0;
  private readonly atlas: THREE.CanvasTexture;

  constructor(gfx: Gfx, statics: StaticBox[]) {
    const k = Math.max(0.3, gfx.preset.particleScale);
    const atlas = this.atlas = splatAtlas();
    this.drops = new Drops(Math.round(900 * k));
    this.decals = new DecalSet(Math.round(320 * k), atlas, 0);
    this.pools = new DecalSet(24, atlas, 1);
    this.mist = new Mist(Math.round(90 * k));
    this.screen = new ScreenBlood();
    gfx.scene.add(this.drops.mesh, this.decals.mesh, this.pools.mesh, this.mist.mesh);
    for (const s of statics) {
      if (s.noCollide || s.tag === 'portcullis') continue; // na grade passa entre as barras e pousa no portão
      const q = new THREE.Quaternion(s.rot.x, s.rot.y, s.rot.z, s.rot.w), round = s.tag === 'well' ? 0.75 : 1; // redondo: sem mancha no ar nos cantos
      this.boxes.push({ c: new THREE.Vector3(s.pos.x, s.pos.y, s.pos.z), h: new THREE.Vector3(s.half.x * round, s.half.y, s.half.z * round), q, qi: q.clone().invert(), r: Math.hypot(s.half.x, s.half.y, s.half.z) });
    }
  }

  /** Tira tudo da cena (nova partida). */
  dispose() {
    // materiais e o atlas são criados por partida: liberar também (antes ficavam na GPU a cada partida nova)
    for (const m of [this.drops.mesh, this.decals.mesh, this.pools.mesh, this.mist.mesh]) {
      m.removeFromParent(); m.geometry.dispose();
      for (const mat of ([] as THREE.Material[]).concat(m.material)) mat.dispose();
    }
    this.atlas.dispose();
    this.screen.canvas.remove();
  }

  /** Esguicho de gotas. mark = chance de a gota deixar decalque ao pousar. */
  spray(pos: P3, dir: P3, count: number, speed: number, spread = 0.8, sizeMul = 1, mark = 0.3) {
    for (let i = 0; i < count; i++) {
      const s = speed * (0.2 + rnd() * 0.8);
      const vx = dir.x * s + (rnd() - 0.5) * s * spread, vy = dir.y * s + rnd() * s * spread * 0.7, vz = dir.z * s + (rnd() - 0.5) * s * spread;
      this.drops.emit(pos.x, pos.y, pos.z, vx, vy, vz, 2.5 + rnd() * 3, (0.005 + rnd() * rnd() * 0.016) * sizeMul, rnd() < mark ? 1 : 0);
    }
  }

  /** Reação aos eventos. cam = posição da câmera (respingo na tela quando perto). player = id do jogador. */
  onEvents(events: SimEvent[], cam: THREE.Vector3, player: number, time: number) {
    for (const e of events) {
      if (e.type === 'hit') {
        const flesh = !e.deflected && e.damage > 2 && (e.armorLayer === 'gambeson' || e.gap || e.bleed > 0);
        if (!flesh) continue;
        const n = { x: -e.dir.x, y: -e.dir.y + 0.3, z: -e.dir.z };
        const dmg = Math.min(e.damage, 90);
        this.spray(e.pos, { x: e.dir.x * 0.6 + n.x * 0.4, y: 0.3, z: e.dir.z * 0.6 + n.z * 0.4 }, Math.round(10 + dmg * 1.8), 1.5 + e.speed * 0.18, 0.8, 1, 0.35);
        if (e.damage > 18) this.mist.puff(e.pos, { x: e.dir.x, y: 0.2, z: e.dir.z }, Math.round(4 + dmg / 10), 1.2 + e.speed * 0.08);
        const d = cam.distanceTo(_v.set(e.pos.x, e.pos.y, e.pos.z));
        if (d < 1.6 || (e.victim === player && e.heavy && d < 3)) this.screen.hit(Math.min(1, dmg / 60) * (d < 1.1 ? 1 : 0.6) * this.screenScale);
      } else if (e.type === 'sever') {
        this.spray(e.pos, { x: e.dir.x * 0.4, y: 0.75, z: e.dir.z * 0.4 }, 140, 4.2, 0.9, 1.3, 0.4);
        this.mist.puff(e.pos, { x: e.dir.x, y: 0.4, z: e.dir.z }, 14, 2);
        this.jets.push({ knight: e.knight, bone: e.bone, t: 0, deathT: -1 });
        const d = cam.distanceTo(_v.set(e.pos.x, e.pos.y, e.pos.z));
        if (d < 2.2) this.screen.hit((d < 1.4 ? 1 : 0.5) * this.screenScale);
      } else if (e.type === 'horseHit') {
        // cavalo: sangue grosso, sem armadura para segurar
        const dmg = Math.min(e.damage, 90);
        this.spray(e.pos, { x: e.dir.x * 0.5, y: 0.35, z: e.dir.z * 0.5 }, Math.round(14 + dmg * 2), 1.6 + dmg * 0.05, 0.9, 1.2, 0.4);
        if (e.damage > 15) this.mist.puff(e.pos, { x: e.dir.x, y: 0.2, z: e.dir.z }, Math.round(4 + dmg / 8), 1.4);
      } else if (e.type === 'death') {
        for (const j of this.jets) if (j.knight === e.knight && j.deathT < 0) j.deathT = j.t;
      }
    }
    void time;
  }

  update(dt: number, sim: Sim, camQ: THREE.Quaternion) {
    if (dt > 0) {
      this.updateJets(dt, sim);
      this.updateDrips(dt, sim);
      this.updatePools(dt, sim);
    }
    this.stepDrops(dt);
    this.mist.update(dt, camQ);
    this.decals.update(dt, this.rain);
    this.pools.update(dt, this.rain);
    this.screen.update(dt);
  }

  /** Jato pulsante no coto (coração): forte no começo, enfraquece; para logo depois da morte. */
  private updateJets(dt: number, sim: Sim) {
    for (const j of this.jets) {
      j.t += dt;
      const k = sim.knights[j.knight];
      if (!k) continue;
      if (k.dead && j.deathT < 0) j.deathT = j.t;
      const decay = Math.exp(-j.t / (j.bone === B.Neck ? 5 : 7)) * (j.deathT >= 0 ? Math.exp(-(j.t - j.deathT) / 1.6) : 1);
      if (decay < 0.03) continue;
      const pulse = Math.pow(Math.max(0, Math.sin(j.t * Math.PI * 2 * 1.25)), 3);
      const par = BONES[j.bone].parent;
      if (par < 0 || k.severed[par]) continue;
      // ponta do coto no pai e direção para fora
      const pr = k.body.rot[par], pp = k.body.pos[par];
      const off = BONES[j.bone].offset;
      _q.set(pr.x, pr.y, pr.z, pr.w);
      _v.set(off.x, off.y, off.z).applyQuaternion(_q);
      _p.set(pp.x + _v.x, pp.y + _v.y, pp.z + _v.z);
      _d.copy(_v).normalize();
      const rate = (j.bone === B.Neck ? 140 : 70) * decay * (0.25 + pulse);
      let n = rate * dt;
      const sp = (1.6 + pulse * 2.4) * (j.bone === B.Neck ? 1.3 : 1) * Math.sqrt(decay);
      while (n > 0) {
        if (n < 1 && rnd() > n) break;
        n -= 1;
        const s = sp * (0.7 + rnd() * 0.5);
        this.drops.emit(_p.x, _p.y, _p.z, _d.x * s + (rnd() - 0.5) * 0.5, _d.y * s + rnd() * 0.4, _d.z * s + (rnd() - 0.5) * 0.5, 2 + rnd() * 2, 0.005 + rnd() * 0.008, rnd() < 0.15 ? 1 : 0);
      }
      // pedaço solto pinga pela ponta cortada
      const piece = k.body.pos[j.bone];
      if (rnd() < 6 * decay * dt) this.drops.emit(piece.x, piece.y, piece.z, (rnd() - 0.5) * 0.3, -0.2, (rnd() - 0.5) * 0.3, 2, 0.006, 1);
    }
    this.jets = this.jets.filter((j) => j.t < 30);
  }

  /** Ferida aberta pinga enquanto o cavaleiro sangra. */
  private updateDrips(dt: number, sim: Sim) {
    for (const k of sim.knights) {
      if (k.bleed < 0.15 || (k.dead && k.bleed < 3)) continue;
      let acc = (this.dripAcc.get(k.id) ?? 0) + Math.min(24, k.bleed * 2.6) * dt;
      const wounds = k.marks.filter((m) => m.blood > 0.4 && !k.severed[m.bone]);
      while (acc >= 1 && wounds.length) {
        acc -= 1;
        const m = wounds[Math.floor(rnd() * wounds.length)];
        const r = k.body.rot[m.bone], p = k.body.pos[m.bone];
        _q.set(r.x, r.y, r.z, r.w);
        _v.set(m.p.x, m.p.y, m.p.z).applyQuaternion(_q);
        this.drops.emit(p.x + _v.x, p.y + _v.y, p.z + _v.z, (rnd() - 0.5) * 0.2, -0.1 - rnd() * 0.3, (rnd() - 0.5) * 0.2, 2.5, 0.004 + rnd() * 0.005, rnd() < 0.35 ? 1 : 0);
      }
      this.dripAcc.set(k.id, Math.min(acc, 3));
    }
  }

  /** Poça embaixo de quem sangra no chão (ou morto). Cresce com o sangue perdido. */
  private updatePools(dt: number, sim: Sim) {
    for (const k of sim.knights) {
      const lying = k.state === 'down' || k.state === 'crawl' || k.state === 'dead';
      if (!lying || k.bleed < 0.2) continue;
      const c = k.body.pos[B.Chest], pel = k.body.pos[B.Pelvis];
      const x = (c.x + pel.x) / 2, z = (c.z + pel.z) / 2;
      let pool = this.poolOf.get(k.id);
      if (pool && Math.hypot(pool.x - x, pool.z - z) > 0.45) { this.poolOf.delete(k.id); pool = undefined; }
      if (!pool) {
        // piso, ponte ou mesa embaixo do corpo (caixa do cenário) vale mais que o terreno escondido sob ela
        const top = this.topUnder(x, z, Math.min(c.y, pel.y) + 0.1);
        const n = top === null ? this.groundN(x, z, 0.7) : _up;
        pool = { idx: this.pools.next, x, z, y: top ?? this.groundAt(x, z), vol: 0, nx: n.x, ny: n.y, nz: n.z };
        this.pools.next = (this.pools.next + 1) % this.pools.n;
        this.poolOf.set(k.id, pool);
      }
      const flow = Math.min(k.bleed, 12) * (k.dead ? 0.6 : 1);
      pool.vol = Math.min(1, pool.vol + flow * dt / 140);
      const size = 0.25 + Math.sqrt(pool.vol) * 1.5;
      _poolN.x = pool.nx; _poolN.y = pool.ny; _poolN.z = pool.nz;
      this.pools.set(pool.idx, { x: pool.x, y: pool.y, z: pool.z }, _poolN, size, 3, (k.id * 1.7) % 6.28, Math.min(1, 0.4 + pool.vol * 2));
    }
  }

  private stepDrops(dt: number) {
    const D = this.drops;
    let any = false;
    const m = _m;
    for (let i = 0; i < D.n; i++) {
      if (D.life[i] <= 0) {
        if (D.size[i] > 0) { D.size[i] = 0; m.makeScale(0, 0, 0); D.mesh.setMatrixAt(i, m); any = true; }
        continue;
      }
      any = true;
      D.life[i] -= dt;
      const j = i * 3;
      const gy = this.groundAt(D.pos[j], D.pos[j + 2]);
      const resting = D.vel[j] === 0 && D.vel[j + 1] === 0 && D.vel[j + 2] === 0;
      if (!resting && dt > 0) {
        D.vel[j + 1] -= 9.8 * dt;
        const d = Math.exp(-0.4 * dt);
        D.vel[j] *= d; D.vel[j + 1] *= d; D.vel[j + 2] *= d;
        D.pos[j] += D.vel[j] * dt; D.pos[j + 1] += D.vel[j + 1] * dt; D.pos[j + 2] += D.vel[j + 2] * dt;
        let hitN: P3 | null = null;
        if (D.pos[j + 1] <= gy + 0.01) { D.pos[j + 1] = gy + 0.005; hitN = D.mark[i] > 0 ? this.groundN(D.pos[j], D.pos[j + 2], 0.25) : _up; }
        else hitN = this.boxHit(D.pos, j);
        if (hitN) {
          D.vel[j] = D.vel[j + 1] = D.vel[j + 2] = 0;
          if (D.mark[i] > 0) this.landMark(D.pos[j], D.pos[j + 1], D.pos[j + 2], hitN, D.size[i]);
          D.life[i] = Math.min(D.life[i], 0.6 + rnd() * 0.8);
        }
      }
      const r = D.size[i] * Math.min(1, D.life[i] * 2 + 0.3);
      _v.set(D.vel[j], D.vel[j + 1], D.vel[j + 2]);
      const sp = _v.length();
      if (sp < 0.05) { _q.identity(); _s.set(r * 2.2, r * 0.25, r * 2.2); }
      else { _q.setFromUnitVectors(_upV, _v.multiplyScalar(1 / sp)); _s.set(r, r * (1 + Math.min(4, sp * 0.5)), r); }
      _p.set(D.pos[j], D.pos[j + 1], D.pos[j + 2]);
      m.compose(_p, _q, _s);
      D.mesh.setMatrixAt(i, m);
    }
    if (any) D.mesh.instanceMatrix.needsUpdate = true;
    // sem gota viva: fora do desenho (antes eram ~360 instâncias de escala zero e um draw call a cada quadro, sempre)
    D.mesh.visible = any;
    this.markBudget = Math.min(30, this.markBudget + dt * 60);
  }

  /** Normal do terreno em (x, z) por diferenças finitas (raio e): o decalque deita na encosta em vez de flutuar/afundar. */
  private groundN(x: number, z: number, e: number): P3 {
    const gx = (this.groundAt(x + e, z) - this.groundAt(x - e, z)) / (2 * e), gz = (this.groundAt(x, z + e) - this.groundAt(x, z - e)) / (2 * e);
    const l = Math.hypot(gx, 1, gz);
    _gN.x = -gx / l; _gN.y = 1 / l; _gN.z = -gz / l;
    return _gN;
  }

  /** Topo da caixa do cenário (de pé) mais alta embaixo de (x, z) que não passa de maxY; null se só há terreno. */
  private topUnder(x: number, z: number, maxY: number): number | null {
    let best: number | null = null;
    const g = this.groundAt(x, z);
    for (const b of this.boxes) {
      const dx = x - b.c.x, dz = z - b.c.z;
      if (dx * dx + dz * dz > b.r * b.r) continue;
      _l.set(0, 1, 0).applyQuaternion(b.q);
      if (_l.y < 0.95) continue; // caixa inclinada: o topo não é plano
      const top = b.c.y + b.h.y;
      if (top > maxY || top <= g + 0.02 || (best !== null && top <= best)) continue;
      _l.set(dx, 0, dz).applyQuaternion(b.qi);
      if (Math.abs(_l.x) > b.h.x || Math.abs(_l.z) > b.h.z) continue;
      best = top;
    }
    return best;
  }

  /** Gota dentro de uma caixa do cenário: devolve a normal da face mais próxima e põe a gota na superfície. */
  private boxHit(pos: Float32Array, j: number): P3 | null {
    for (const b of this.boxes) {
      const dx = pos[j] - b.c.x, dy = pos[j + 1] - b.c.y, dz = pos[j + 2] - b.c.z;
      if (dx * dx + dy * dy + dz * dz > b.r * b.r) continue;
      _l.set(dx, dy, dz).applyQuaternion(b.qi);
      const px = b.h.x - Math.abs(_l.x), py = b.h.y - Math.abs(_l.y), pz = b.h.z - Math.abs(_l.z);
      if (px < 0 || py < 0 || pz < 0) continue;
      // face de menor penetração
      if (px <= py && px <= pz) { _n.set(Math.sign(_l.x), 0, 0); _l.x = Math.sign(_l.x) * b.h.x; }
      else if (py <= pz) { _n.set(0, Math.sign(_l.y), 0); _l.y = Math.sign(_l.y) * b.h.y; }
      else { _n.set(0, 0, Math.sign(_l.z)); _l.z = Math.sign(_l.z) * b.h.z; }
      _l.applyQuaternion(b.q);
      pos[j] = b.c.x + _l.x; pos[j + 1] = b.c.y + _l.y; pos[j + 2] = b.c.z + _l.z;
      _n.applyQuaternion(b.q);
      return _nOut.set(_n.x, _n.y, _n.z);
    }
    return null;
  }

  private landMark(x: number, y: number, z: number, n: P3, size: number) {
    if (this.markBudget < 1) return;
    this.markBudget -= 1;
    const s = (0.08 + size * 13) * (0.7 + rnd() * 0.8) * (n.y > 0.5 ? 1 : 0.75);
    this.decals.add({ x, y, z }, n, s);
  }
}

const _v = new THREE.Vector3(), _p = new THREE.Vector3(), _d = new THREE.Vector3(), _l = new THREE.Vector3(), _n = new THREE.Vector3();
const _nOut = new THREE.Vector3(), _s = new THREE.Vector3(), _upV = new THREE.Vector3(0, 1, 0);
const _q = new THREE.Quaternion();
const _m = new THREE.Matrix4();
const _up: P3 = { x: 0, y: 1, z: 0 };
const _gN: P3 = { x: 0, y: 1, z: 0 }, _poolN: P3 = { x: 0, y: 1, z: 0 };
