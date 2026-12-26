// Efeitos de impacto: faíscas (riscos aditivos HDR que o bloom pega) e clarão de luz. O sangue fica em gore.ts.
// Só reage aos SimEvents; nunca escreve na sim. Partículas na CPU num único LineSegments por tipo (1 draw call cada).
import * as THREE from 'three/webgpu';
import type { SimEvent } from '../sim/events.ts';
import type { Sim } from '../sim/sim.ts';
import { SPELL } from '../sim/data.ts';
import { attribute, vec3, normalView, pow, float, smoothstep } from 'three/tsl';
import { effectOutputs, type Gfx } from './gfx.ts';

interface Pool {
  n: number;
  pos: Float32Array; vel: Float32Array; life: Float32Array; max: Float32Array; seed: Float32Array;
  geo: THREE.BufferGeometry; vp: Float32Array; vc: Float32Array; mesh: THREE.LineSegments; next: number;
}

function makePool(n: number, additive: boolean): Pool {
  const geo = new THREE.BufferGeometry();
  const vp = new Float32Array(n * 6), vc = new Float32Array(n * 6);
  geo.setAttribute('position', new THREE.BufferAttribute(vp, 3).setUsage(THREE.DynamicDrawUsage));
  geo.setAttribute('color', new THREE.BufferAttribute(vc, 3).setUsage(THREE.DynamicDrawUsage));
  const mat = new THREE.LineBasicNodeMaterial({ vertexColors: true, transparent: additive, depthWrite: !additive });
  if (additive) { mat.blending = THREE.AdditiveBlending; mat.mrtNode = effectOutputs(smoothstep(0.03, 0.3, attribute<'vec3'>('color', 'vec3').r)); }
  const mesh = new THREE.LineSegments(geo, mat);
  mesh.frustumCulled = false;
  return {
    n, pos: new Float32Array(n * 3), vel: new Float32Array(n * 3), life: new Float32Array(n), max: new Float32Array(n).fill(1),
    seed: new Float32Array(n), geo, vp, vc, mesh, next: 0,
  };
}

/** bolhas de rastro por brasa, sopros ao mesmo tempo e instâncias do rastro (brasas × bolhas + sopros) */
const TRAIL_N = 12, PUFF_MAX = 8, TRAIL_MAX = 24 * TRAIL_N + PUFF_MAX;

/** Gerador simples só para o visual (não é a sim: pode ser Math.random). */
const rnd = Math.random;

export class Fx {
  private sparks: Pool;
  private drops: Pool;
  /** altura do chão (terreno) */
  groundAt: (x: number, z: number) => number = () => 0;
  private flash: THREE.PointLight;
  private flashT = 0;
  private flashI = 0;
  /** brasas do cajado em voo: núcleo quente e halo carmesim (aditivos, o bloom faz o resto) */
  private emberCore: THREE.InstancedMesh;
  private emberHalo: THREE.InstancedMesh;
  /** rastro da brasa (bolhas que esfriam atrás dela) e o sopro em que ela se desfaz ou estoura: cor por instância */
  private emberTrail: THREE.InstancedMesh;
  private puffs: { x: number; y: number; z: number; t: number; dur: number; size: number }[] = [];
  private readonly col = new THREE.Color();
  /** repulsão: leque de brasa que se abre no chão */
  private waves: { mesh: THREE.Mesh; t: number }[] = [];
  private waveMat: THREE.MeshBasicNodeMaterial;
  private waveGeo: THREE.RingGeometry;
  private readonly mtx = new THREE.Matrix4();
  private readonly v = new THREE.Vector3();
  private readonly one = new THREE.Vector3(1, 1, 1);
  private readonly q0 = new THREE.Quaternion();
  private readonly scene: THREE.Scene;

  constructor(gfx: Gfx) {
    const k = Math.max(0.25, gfx.preset.particleScale);
    this.sparks = makePool(Math.round(420 * k), true);
    gfx.scene.add(this.sparks.mesh);
    this.drops = makePool(Math.round(160 * k), false);
    gfx.scene.add(this.drops.mesh);
    this.flash = new THREE.PointLight(0xffc070, 0, 6, 2);
    this.flash.castShadow = false;
    // no Mínimo e no Baixo sem o clarão pontual: cada luz pesa em todo pixel iluminado (fora da cena, sem custo);
    // as faíscas e brasas continuam
    if (gfx.preset.flashLight) gfx.scene.add(this.flash);
    this.scene = gfx.scene;
    // bolas aditivas com a borda apagada (pela normal virada para a câmera): sem bloom (Mínimo e Baixo) a esfera de cor
    // chapada aparecia como um disco cor de pêssego, sobretudo o sopro grande quando a brasa estoura perto da câmera
    const soft = (k: number) => pow(normalView.z.abs(), float(k));
    const add = (r: number, col: [number, number, number], edge: number) => {
      const m = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false });
      m.colorNode = vec3(...col);
      m.opacityNode = soft(edge);
      m.mrtNode = effectOutputs(soft(edge));
      const im = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(r, 1), m, 24);
      im.count = 0; im.visible = false; im.frustumCulled = false;
      gfx.scene.add(im);
      return im;
    };
    // maiores e mais quentes que antes (núcleo 5,5 cm, halo 15 cm escuro): a 20 m a brasa era um pontinho
    this.emberCore = add(0.075, [3.4, 1.5, 0.45], 0.6);
    this.emberHalo = add(0.2, [1.0, 0.2, 0.04], 2.0);
    {
      const m = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false });
      m.colorNode = vec3(1.4, 0.42, 0.08);
      m.opacityNode = soft(2.2);
      m.mrtNode = effectOutputs(soft(2.2));
      const im = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(0.1, 1), m, TRAIL_MAX);
      // cor por instância desde o começo (o shader já nasce com ela; criar depois recompilaria no meio da luta)
      im.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(TRAIL_MAX * 3), 3);
      im.count = 0; im.visible = false; im.frustumCulled = false;
      gfx.scene.add(im);
      this.emberTrail = im;
    }
    this.waveGeo = new THREE.RingGeometry(0.2, 1, 24, 1, Math.PI / 2 - 0.96, 1.92);
    this.waveMat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false, side: THREE.DoubleSide });
    this.waveMat.color.setRGB(1.1, 0.12, 0.04);
    this.waveMat.forceSinglePass = true; // aditivo: as duas faces num draw call só
    this.waveMat.mrtNode = effectOutputs(float(1));
  }

  /** Brasas em voo (lidas da sim): uma esfera quente com halo, um rastro de bolhas que esfriam e fagulhas pelo caminho.
   *  `cam`: de longe o halo e o rastro crescem com a distância (até ~3×), para a brasa continuar legível até o fim do
   *  alcance sem ficar enorme de perto. No último quinto da vida ela encolhe e escurece (vai se apagar), e no fim se
   *  desfaz num sopro visível (`onEvents`). */
  syncEmbers(sim: Sim, alpha: number, dt: number, cam?: THREE.Vector3) {
    let n = 0, nt = 0;
    const life = SPELL.ember.life, sp = SPELL.ember.speed;
    for (const a of sim.arrows.list) {
      if (!a.ember || a.state !== 'fly' || n >= 24) continue;
      this.v.set(a.prev.x + (a.pos.x - a.prev.x) * alpha, a.prev.y + (a.pos.y - a.prev.y) * alpha, a.prev.z + (a.pos.z - a.prev.z) * alpha);
      const far = cam ? Math.min(3, Math.max(1, this.v.distanceTo(cam) / 12)) : 1;
      // perto do fim do alcance: encolhe e esfria
      const fade = 1 - Math.max(0, Math.min(1, (a.t - life * 0.8) / (life * 0.2))) * 0.55;
      const s = (0.85 + Math.sin(a.t * 47 + a.id) * 0.15) * fade;
      const sc = s * Math.sqrt(far);
      this.mtx.compose(this.v, this.q0, this.one.set(sc, sc, sc));
      this.emberCore.setMatrixAt(n, this.mtx);
      this.one.set(s * 1.1 * far, s * 1.1 * far, s * 1.1 * far);
      this.mtx.compose(this.v, this.q0, this.one);
      this.emberHalo.setMatrixAt(n, this.mtx);
      n++;
      // rastro: bolhas atrás dela (a brasa voa reta), menores e mais frias quanto mais longe; só no caminho já feito
      const flown = Math.max(0, a.t * sp - 0.6);
      for (let i = 1; i <= TRAIL_N && nt < TRAIL_MAX - PUFF_MAX; i++) {
        const back = i * 0.15 * Math.sqrt(far);
        if (back > flown) break;
        const u = i / (TRAIL_N + 1);
        const ts = (1 - u * 0.8) * far * 0.95 * fade;
        this.one.set(ts, ts, ts);
        this.mtx.compose(this.tv.copy(this.v).addScaledVector(this.dirOf(a), -back), this.q0, this.one);
        this.emberTrail.setMatrixAt(nt, this.mtx);
        this.emberTrail.setColorAt(nt, this.col.setRGB(1 - u * 0.85, (1 - u) * 0.7, (1 - u) * 0.5));
        nt++;
      }
      // fagulhas que ficam para trás
      if (dt > 0) for (let i = 0; i < 2; i++) {
        this.emit(this.sparks, this.v.x - a.dir.x * 0.08, this.v.y - a.dir.y * 0.08, this.v.z - a.dir.z * 0.08,
          (rnd() - 0.5) * 1.2 - a.vel.x * 0.04, rnd() * 1.4 - a.vel.y * 0.04, (rnd() - 0.5) * 1.2 - a.vel.z * 0.04, 0.12 + rnd() * 0.25);
      }
    }
    // sopros: onde a brasa estourou ou se desfez (cresce e esfria em meio segundo)
    for (let i = this.puffs.length - 1; i >= 0; i--) {
      const p = this.puffs[i];
      p.t += dt;
      if (p.t >= p.dur) { this.puffs.splice(i, 1); continue; }
      if (nt >= TRAIL_MAX) continue;
      const u = p.t / p.dur;
      const cd = cam ? cam.distanceTo(this.v.set(p.x, p.y, p.z)) : 12;
      const far = Math.min(3, Math.max(1, cd / 12));
      const ps = p.size * (0.5 + u * 1.6) * Math.sqrt(far);
      // perto da câmera o sopro (até ~1 m de raio) virava uma bola laranja chapada: mais fraco quanto mais perto
      const near = Math.min(1, 0.3 + cd / 14);
      this.mtx.compose(this.v.set(p.x, p.y + u * 0.4, p.z), this.q0, this.one.set(ps, ps, ps));
      this.emberTrail.setMatrixAt(nt, this.mtx);
      const k = (1 - u) * (1 - u) * near;
      this.emberTrail.setColorAt(nt, this.col.setRGB(k * 1.1, k * 0.55, k * 0.3));
      nt++;
    }
    this.one.set(1, 1, 1);
    for (const m of [this.emberCore, this.emberHalo]) { m.count = n; m.visible = n > 0; if (n) m.instanceMatrix.needsUpdate = true; }
    const tr = this.emberTrail;
    tr.count = nt; tr.visible = nt > 0;
    if (nt) { tr.instanceMatrix.needsUpdate = true; tr.instanceColor!.needsUpdate = true; }
  }

  private readonly dv = new THREE.Vector3();
  private readonly tv = new THREE.Vector3();
  private dirOf(a: { dir: { x: number; y: number; z: number } }) { return this.dv.set(a.dir.x, a.dir.y, a.dir.z); }

  private waveAt(pos: { x: number; y: number; z: number }, yaw: number) {
    let w = this.waves.find((x) => x.t >= 1);
    if (!w) {
      if (this.waves.length >= 4) return;
      const mesh = new THREE.Mesh(this.waveGeo, this.waveMat);
      mesh.rotation.order = 'YXZ';
      mesh.frustumCulled = false;
      this.scene.add(mesh);
      w = { mesh, t: 1 };
      this.waves.push(w);
    }
    w.t = 0;
    w.mesh.position.set(pos.x, pos.y + 0.12, pos.z);
    w.mesh.rotation.set(Math.PI / 2, yaw, 0);
    w.mesh.visible = true;
  }

  private emit(p: Pool, x: number, y: number, z: number, vx: number, vy: number, vz: number, life: number) {
    const i = p.next; p.next = (p.next + 1) % p.n;
    p.pos[i * 3] = x; p.pos[i * 3 + 1] = y; p.pos[i * 3 + 2] = z;
    p.vel[i * 3] = vx; p.vel[i * 3 + 1] = vy; p.vel[i * 3 + 2] = vz;
    p.life[i] = life; p.max[i] = life; p.seed[i] = rnd();
  }

  /** Clarão com luz de verdade só quando o preset tem luzes pontuais (mesmo se o preset mudar no meio da partida). */
  setLight(scene: THREE.Scene, on: boolean) { if (on) scene.add(this.flash); else this.flash.removeFromParent(); }

  dispose() {
    for (const m of [this.sparks.mesh, this.drops.mesh]) { m.removeFromParent(); m.geometry.dispose(); (m.material as THREE.Material).dispose(); }
    this.flash.removeFromParent();
    for (const m of [this.emberCore, this.emberHalo, this.emberTrail]) { m.removeFromParent(); m.geometry.dispose(); (m.material as THREE.Material).dispose(); }
    for (const w of this.waves) w.mesh.removeFromParent();
    this.waveGeo.dispose(); this.waveMat.dispose();
  }

  /** Faíscas saindo do ponto, espalhadas em volta da normal/reflexão. */
  sparksAt(pos: { x: number; y: number; z: number }, dir: { x: number; y: number; z: number }, count: number, speed: number) {
    for (let i = 0; i < count; i++) {
      const s = speed * (0.35 + rnd() * 0.9);
      const vx = dir.x * s * 0.6 + (rnd() - 0.5) * s, vy = dir.y * s * 0.6 + (rnd() - 0.2) * s * 0.9, vz = dir.z * s * 0.6 + (rnd() - 0.5) * s;
      this.emit(this.sparks, pos.x, pos.y, pos.z, vx, vy, vz, 0.18 + rnd() * 0.45);
    }
    this.flashAt(pos, Math.min(9, 2 + count * 0.25));
  }

  flashAt(pos: { x: number; y: number; z: number }, intensity: number) {
    if (intensity < this.flashI * (1 - this.flashT / 0.09)) return;
    this.flash.position.set(pos.x, pos.y, pos.z);
    this.flashI = intensity; this.flashT = 0;
  }

  onEvents(events: SimEvent[]) {
    for (const e of events) {
      if (e.type === 'hit') {
        if (e.spark) this.sparksAt(e.pos, reflect(e.dir), Math.round(10 + Math.min(40, e.speed * 2)), 2.5 + e.speed * 0.35);
      } else if (e.type === 'footstep' && e.surface === 'water') {
        // respingo do pé na água rasa
        for (let i = 0; i < 9; i++) {
          const a = rnd() * 6.28, sp = 0.6 + rnd() * 1.2;
          this.emit(this.drops, e.pos.x, e.pos.y + 0.05, e.pos.z, Math.cos(a) * sp, 1.4 + rnd() * 1.6, Math.sin(a) * sp, 0.35 + rnd() * 0.3);
        }
      } else if (e.type === 'emberBurst') {
        // a brasa estoura: chuveiro de fagulhas e clarão laranja (no ar, só se desfaz)
        // no fim do alcance ela se desfaz num sopro de fumaça quente (vê-se de longe que apagou, não que sumiu)
        const air = e.what === 'air';
        this.sparksAt(e.pos, { x: 0, y: 0.8, z: 0 }, air ? 22 : 34, air ? 2.6 : 5.5);
        if (this.puffs.length < PUFF_MAX) this.puffs.push({ x: e.pos.x, y: e.pos.y, z: e.pos.z, t: 0, dur: air ? 0.7 : 0.45, size: air ? 2.6 : 3.4 });
      } else if (e.type === 'arrowShot' && e.ember) {
        this.sparksAt(e.pos, { x: 0, y: 0.6, z: 0 }, 8, 2.2);
      } else if (e.type === 'wave') {
        this.waveAt(e.pos, e.yaw);
        // fagulhas varridas para a frente em leque
        for (let i = 0; i < 40; i++) {
          const a = e.yaw + (rnd() - 0.5) * 1.9, sp = 4 + rnd() * 6;
          this.emit(this.sparks, e.pos.x, e.pos.y + 0.3 + rnd() * 0.9, e.pos.z, Math.sin(a) * sp, 0.6 + rnd() * 1.5, Math.cos(a) * sp, 0.2 + rnd() * 0.35);
        }
        this.flashAt({ x: e.pos.x, y: e.pos.y + 1, z: e.pos.z }, 8);
      } else if (e.type === 'clash') {
        // escudo de madeira ou couro não solta faísca (só o aço, e menos)
        if (!e.shield || e.shield === 1) this.sparksAt(e.pos, { x: 0, y: 0.5, z: 0 }, Math.round((e.shield ? 6 : 14) + Math.min(40, e.speed * (e.shield ? 1.2 : 2.2))), 3 + e.speed * 0.3);
      } else if (e.type === 'parry') {
        // aparo: chuveiro de faíscas maior e clarão mais forte (perfeito: anel de faíscas em volta do ponto)
        this.sparksAt(e.pos, { x: 0, y: 0.7, z: 0 }, e.perfect ? 70 : 34, e.perfect ? 9 : 6);
        if (e.perfect) {
          for (let i = 0; i < 26; i++) {
            const a = (i / 26) * Math.PI * 2, sp = 5 + rnd() * 2;
            this.emit(this.sparks, e.pos.x, e.pos.y, e.pos.z, Math.cos(a) * sp, Math.sin(a) * sp * 0.8 + 1, (rnd() - 0.5) * 2, 0.12 + rnd() * 0.12);
          }
        }
        this.flashAt(e.pos, e.perfect ? 16 : 11);
      }
    }
  }

  update(dt: number) {
    // clarão
    if (this.flashI > 0) {
      this.flashT += dt;
      const f = Math.max(0, 1 - this.flashT / 0.09);
      this.flash.intensity = this.flashI * f * f;
      if (f <= 0) this.flashI = 0;
    } else this.flash.intensity = 0;
    for (const w of this.waves) {
      if (w.t >= 1) continue;
      w.t = Math.min(1, w.t + dt / 0.4);
      const r = 0.6 + 3.8 * (1 - (1 - w.t) * (1 - w.t));
      w.mesh.scale.set(r, r, 1);
      w.mesh.visible = w.t < 1;
    }
    // o leque some aos poucos (todas as ondas dividem o material: vale a mais nova)
    const live = this.waves.reduce((m, w) => Math.min(m, w.t), 1);
    this.waveMat.opacity = Math.max(0, 1 - live) * 0.9;
    this.stepPool(this.sparks, dt, true);
    this.stepPool(this.drops, dt, false, true);
  }

  private stepPool(p: Pool, dt: number, spark: boolean, water = false) {
    const drag = spark ? 2.2 : 0.6;
    let any = false;
    for (let i = 0; i < p.n; i++) {
      const o = i * 6;
      if (p.life[i] <= 0) {
        if (p.vp[o] !== 0 || p.vp[o + 3] !== 0) { p.vp.fill(0, o, o + 6); p.vc.fill(0, o, o + 6); any = true; }
        continue;
      }
      any = true;
      p.life[i] -= dt;
      const j = i * 3;
      const vx = p.vel[j], vy = p.vel[j + 1], vz = p.vel[j + 2];
      const d = Math.exp(-drag * dt);
      p.vel[j] = vx * d; p.vel[j + 1] = (vy - 9.8 * dt) * d; p.vel[j + 2] = vz * d;
      p.pos[j] += p.vel[j] * dt; p.pos[j + 1] += p.vel[j + 1] * dt; p.pos[j + 2] += p.vel[j + 2] * dt;
      const gy = this.groundAt(p.pos[j], p.pos[j + 2]) + 0.01;
      if (p.pos[j + 1] < gy) {
        // chão: faísca quica e morre; gota para
        p.pos[j + 1] = gy;
        if (spark) { p.vel[j + 1] *= -0.3; p.vel[j] *= 0.5; p.vel[j + 2] *= 0.5; } else { p.vel[j] = p.vel[j + 1] = p.vel[j + 2] = 0; if (water) p.life[i] = 0; }
      }
      const t = Math.max(0, p.life[i] / p.max[i]);
      const len = spark ? 0.022 : 0.012;
      p.vp[o] = p.pos[j]; p.vp[o + 1] = p.pos[j + 1]; p.vp[o + 2] = p.pos[j + 2];
      p.vp[o + 3] = p.pos[j] - p.vel[j] * len; p.vp[o + 4] = p.pos[j + 1] - p.vel[j + 1] * len - (spark ? 0 : 0.006); p.vp[o + 5] = p.pos[j + 2] - p.vel[j + 2] * len;
      if (spark) {
        // branco-amarelo quente esfriando para laranja; HDR para o bloom
        const h = t * t;
        const r = 1.2 + 5 * h, g = 0.35 + 3.6 * h * h, b = 0.06 + 1.6 * h * h * h;
        const a = Math.min(1, t * 3);
        p.vc[o] = r * a; p.vc[o + 1] = g * a; p.vc[o + 2] = b * a;
        p.vc[o + 3] = r * a * 0.35; p.vc[o + 4] = g * a * 0.25; p.vc[o + 5] = b * a * 0.2;
      } else if (water) {
        const s = (0.5 + p.seed[i] * 0.4) * Math.min(1, t * 2);
        p.vc[o] = 0.42 * s; p.vc[o + 1] = 0.46 * s; p.vc[o + 2] = 0.5 * s;
        p.vc[o + 3] = 0.3 * s; p.vc[o + 4] = 0.33 * s; p.vc[o + 5] = 0.36 * s;
      } else {
        const s = 0.75 + p.seed[i] * 0.5;
        p.vc[o] = 0.3 * s; p.vc[o + 1] = 0.015 * s; p.vc[o + 2] = 0.012 * s;
        p.vc[o + 3] = 0.22 * s; p.vc[o + 4] = 0.01 * s; p.vc[o + 5] = 0.01 * s;
      }
    }
    if (any) {
      (p.geo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
      (p.geo.getAttribute('color') as THREE.BufferAttribute).needsUpdate = true;
    }
  }
}

function reflect(d: { x: number; y: number; z: number }) {
  return { x: -d.x * 0.5, y: Math.abs(d.y) * 0.5 + 0.4, z: -d.z * 0.5 };
}
