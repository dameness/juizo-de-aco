// Chuva: riscos de água numa caixa que acompanha a câmera (posição calculada na GPU) e respingos no chão.
// As gotas ficam paradas no mundo e "dão a volta" na caixa: andar não arrasta a chuva junto.
import * as THREE from 'three/webgpu';
import { effectOutputs } from './gfx.ts';
import { attribute, uniform, vec3, float, fract, time, mix, positionWorld, length, smoothstep, sin, abs } from 'three/tsl';

const BOX = { x: 26, y: 16, z: 26 };

export class Rain {
  readonly group = new THREE.Group();
  private uCam = uniform(new THREE.Vector3());
  private uWind = uniform(new THREE.Vector3(0.18, 0, 0.08));
  private uAmount = uniform(0);
  private uLight = uniform(0.3);
  private uGround = uniform(0);
  private streaks: THREE.LineSegments;
  private splashes: THREE.LineSegments;

  constructor(scene: THREE.Scene, density: number) {
    const n = Math.round(2600 + density * 4200);
    this.streaks = this.makeStreaks(n);
    this.splashes = this.makeSplashes(Math.round(n * 0.35));
    this.group.add(this.streaks, this.splashes);
    scene.add(this.group);
  }

  private makeStreaks(n: number) {
    const base = new Float32Array(n * 2 * 3);
    const end = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) {
      const x = Math.random(), y = Math.random(), z = Math.random();
      for (let v = 0; v < 2; v++) { base.set([x, y, z], (i * 2 + v) * 3); end[i * 2 + v] = v; }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(base, 3));
    g.setAttribute('end', new THREE.BufferAttribute(end, 1));
    const m = new THREE.LineBasicNodeMaterial({ transparent: true, depthWrite: false, fog: true });
    const b = attribute<'vec3'>('position', 'vec3');
    const e = attribute<'float'>('end', 'float');
    const speed = float(9.5);
    // queda e vento em unidades da caixa; a câmera desloca a fase para a caixa acompanhar
    const fall = vec3(this.uWind.x.mul(speed).mul(time), speed.mul(time).negate(), this.uWind.z.mul(speed).mul(time));
    const box = vec3(BOX.x, BOX.y, BOX.z);
    const camXZ = vec3(this.uCam.x, 0, this.uCam.z);
    const f = fract(b.add(fall.sub(camXZ).div(box)));
    // x/z centrados na câmera; y do chão até BOX.y acima dele
    const rel = vec3(f.x.sub(0.5).mul(box.x), f.y.mul(box.y).add(this.uGround).sub(0.3), f.z.sub(0.5).mul(box.z));
    const vel = vec3(this.uWind.x.mul(speed), speed.negate(), this.uWind.z.mul(speed));
    m.positionNode = camXZ.add(rel).add(vel.mul(e.mul(0.028)));
    const d = length(positionWorld.sub(this.uCam));
    const fade = smoothstep(0.6, 2.2, d).mul(smoothstep(BOX.x * 0.5, BOX.x * 0.15, d));
    m.colorNode = mix(vec3(0.55, 0.6, 0.7), vec3(0.9, 0.93, 1.0), this.uLight);
    const seen = fade.mul(this.uAmount).mul(mix(float(0.1), float(0.5), this.uLight)).mul(mix(float(0.55), float(1), e));
    m.opacityNode = seen;
    m.mrtNode = effectOutputs(smoothstep(0.01, 0.1, seen));
    const ls = new THREE.LineSegments(g, m);
    ls.frustumCulled = false;
    ls.renderOrder = 5;
    return ls;
  }

  /** Respingos: duas linhas curtas em V que piscam no chão, cada uma no seu ritmo. */
  private makeSplashes(n: number) {
    const base = new Float32Array(n * 4 * 3);
    const corner = new Float32Array(n * 4 * 2);
    for (let i = 0; i < n; i++) {
      const x = Math.random(), ph = Math.random(), z = Math.random();
      const a = Math.random() * Math.PI;
      const c = [[0, 0], [Math.cos(a), Math.sin(a)], [0, 0], [-Math.cos(a), -Math.sin(a) * 0.6]];
      for (let v = 0; v < 4; v++) { base.set([x, ph, z], (i * 4 + v) * 3); corner.set(c[v], (i * 4 + v) * 2); }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(base, 3));
    g.setAttribute('corner', new THREE.BufferAttribute(corner, 2));
    const m = new THREE.LineBasicNodeMaterial({ transparent: true, depthWrite: false, fog: true });
    const b = attribute<'vec3'>('position', 'vec3');
    const c = attribute<'vec2'>('corner', 'vec2');
    const life = fract(time.mul(2.3).add(b.y.mul(7)));
    const box = vec3(BOX.x * 0.6, 1, BOX.z * 0.6);
    // cada ciclo nasce num lugar novo (a fase entra na posição)
    const cyc = time.mul(2.3).add(b.y.mul(7)).floor();
    const jx = fract(sin(cyc.mul(12.9898).add(b.x.mul(78.233))).mul(43758.5453));
    const jz = fract(sin(cyc.mul(39.3468).add(b.z.mul(11.135))).mul(24634.6345));
    const rx = fract(b.x.add(jx).sub(this.uCam.x.div(box.x))).sub(0.5).mul(box.x);
    const rz = fract(b.z.add(jz).sub(this.uCam.z.div(box.z))).sub(0.5).mul(box.z);
    const r = life.mul(0.07).add(0.012);
    const up = abs(c.y).mul(life.mul(0.09));
    m.positionNode = vec3(this.uCam.x.add(rx).add(c.x.mul(r)), this.uGround.add(0.012).add(up), this.uCam.z.add(rz).add(c.y.mul(r).mul(0.4)));
    const d = length(positionWorld.sub(this.uCam));
    m.colorNode = mix(vec3(0.6, 0.64, 0.72), vec3(0.95, 0.97, 1), this.uLight);
    const seen = float(1).sub(life).mul(this.uAmount).mul(mix(float(0.18), float(0.55), this.uLight)).mul(smoothstep(BOX.x * 0.3, BOX.x * 0.12, d));
    m.opacityNode = seen;
    m.mrtNode = effectOutputs(smoothstep(0.01, 0.1, seen));
    const ls = new THREE.LineSegments(g, m);
    ls.frustumCulled = false;
    ls.renderOrder = 4;
    return ls;
  }

  /** @param amount 0..1 · @param light brilho (noite escura → relâmpago) · @param wind vento 0..1 */
  update(cam: THREE.Vector3, amount: number, light: number, wind: number, groundY = 0) {
    this.uCam.value.copy(cam);
    this.uAmount.value = amount;
    this.uLight.value = light;
    this.uGround.value = groundY;
    this.uWind.value.set(0.1 + wind * 0.25, 0, 0.04 + wind * 0.1);
    this.group.visible = amount > 0.01;
  }

  dispose() {
    for (const o of [this.streaks, this.splashes]) { o.geometry.dispose(); (o.material as THREE.Material).dispose(); }
    this.group.removeFromParent();
  }
}
