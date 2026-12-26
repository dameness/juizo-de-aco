// Cajado do feiticeiro na mão: haste de madeira negra e nodosa ao longo de Z (as mãos no meio, em (0, GY, 0)), ponteira
// de ferro no pé e, no alto, garras de ferro retorcidas prendendo um cristal de brasa. O cristal brilha conforme a
// essência e acende forte enquanto conjura. Só lê o que a view passa (brilho, conjurando).
import * as THREE from 'three/webgpu';
import { uniform, vec3 } from 'three/tsl';
import { effectOutputs } from './gfx.ts';
import { castsShadow, mirrored } from './layers.ts';

const GY = -0.075;
/** pé e topo da haste (z, referencial da mão): os mesmos do cabo e da "lâmina" do cajado em weapons.json */
const BOT = 0.045 - 0.82, TOP = 0.07 + 0.78;
/** centro do cristal */
const GEM = TOP + 0.075;

let MATS: { wood: THREE.MeshStandardNodeMaterial; iron: THREE.MeshStandardNodeMaterial; wrap: THREE.MeshStandardNodeMaterial; rag: THREE.MeshStandardNodeMaterial } | null = null;
function mats() {
  return (MATS ??= {
    wood: new THREE.MeshStandardNodeMaterial({ color: 0x2a1d16, roughness: 0.78, metalness: 0 }),
    iron: new THREE.MeshStandardNodeMaterial({ color: 0x3a3a3e, roughness: 0.55, metalness: 0.85 }),
    wrap: new THREE.MeshStandardNodeMaterial({ color: 0x3b2418, roughness: 0.9, metalness: 0 }),
    rag: new THREE.MeshStandardNodeMaterial({ color: 0x1c1512, roughness: 0.95, metalness: 0, side: THREE.DoubleSide }),
  });
}

/** Haste nodosa: cilindro em Z com nós e torções (determinístico, a mesma para todos). */
function shaftGeometry(): THREE.BufferGeometry {
  const len = TOP - BOT;
  const g = new THREE.CylinderGeometry(0.017, 0.021, len, 9, 28, false);
  const p = g.getAttribute('position') as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const t = y / len + 0.5, a = Math.atan2(z, x);
    // nós: calombos ao longo da haste; torção leve; engrossa perto do topo (onde nasce a cabeça)
    const knot = Math.max(0, Math.sin(t * 37 + a * 2) * Math.sin(t * 11.3 + 1.7)) * 0.006 + Math.max(0, Math.sin(t * 5.1 + a)) * 0.003;
    const top = Math.max(0, (t - 0.9) / 0.1) * 0.008;
    const r = Math.hypot(x, z) + knot + top;
    const tw = a + t * 1.3;
    p.setXYZ(i, Math.cos(tw) * r + Math.sin(t * 9) * 0.004, y, Math.sin(tw) * r + Math.cos(t * 7) * 0.004);
  }
  g.computeVertexNormals();
  g.rotateX(Math.PI / 2); // Y -> Z
  g.translate(0, GY, (TOP + BOT) / 2);
  return g;
}

/** Garra: arco de ferro que sai do topo da haste, abre em volta do cristal e fecha a ponta por cima. */
function clawGeometry(angle: number): THREE.BufferGeometry {
  const c = Math.cos(angle), s = Math.sin(angle);
  const pts = [
    [0.012, TOP - 0.03], [0.03, TOP + 0.0], [0.05, TOP + 0.045], [0.052, TOP + 0.09], [0.034, TOP + 0.13], [0.012, TOP + 0.15],
  ].map(([r, z]) => new THREE.Vector3(c * r, GY + s * r, z));
  const g = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 10, 0.0055, 5, false);
  return g;
}

export class StaffObject {
  readonly group = new THREE.Group();
  private readonly geos: THREE.BufferGeometry[] = [];
  private readonly gemMat: THREE.MeshBasicNodeMaterial;
  private readonly uGlow = uniform(0.5);
  private readonly gem: THREE.Mesh;

  constructor(fine: boolean) {
    const M = mats();
    const add = (g: THREE.BufferGeometry, m: THREE.Material) => { this.geos.push(g); const o = new THREE.Mesh(g, m); castsShadow(o); mirrored(o); this.group.add(o); return o; };
    add(shaftGeometry(), M.wood);
    // ponteira de ferro e anéis
    const cyl = (r0: number, r1: number, h: number, z: number, m: THREE.Material) => {
      const g = new THREE.CylinderGeometry(r1, r0, h, 9); g.rotateX(Math.PI / 2); g.translate(0, GY, z); add(g, m);
    };
    cyl(0.023, 0.02, 0.07, BOT + 0.03, M.iron);
    cyl(0.026, 0.026, 0.022, TOP - 0.045, M.iron);
    if (fine) cyl(0.025, 0.025, 0.016, TOP - 0.1, M.iron);
    // couro enrolado onde ficam as mãos
    cyl(0.024, 0.024, 0.16, 0.0, M.wrap);
    cyl(0.024, 0.024, 0.14, -0.42, M.wrap);
    // garras
    for (let i = 0; i < 4; i++) add(clawGeometry((i / 4) * Math.PI * 2 + 0.4), M.iron);
    // trapos pendurados sob a cabeça
    for (let i = 0; i < 2; i++) {
      const g = new THREE.PlaneGeometry(0.035, 0.16, 1, 3);
      const p = g.getAttribute('position') as THREE.BufferAttribute;
      for (let j = 0; j < p.count; j++) p.setX(j, p.getX(j) + Math.sin(p.getY(j) * 18 + i) * 0.006);
      g.rotateX(Math.PI / 2); g.rotateZ(i ? 2.2 : -0.6);
      g.translate(i ? -0.022 : 0.024, GY + (i ? 0.012 : -0.01), TOP - 0.12);
      add(g, M.rag);
    }
    // cristal de brasa: emissivo (o bloom faz o halo); a cor vai do carvão vermelho ao laranja branco
    const gg = new THREE.OctahedronGeometry(0.034, 1);
    gg.scale(0.85, 0.85, 1.45);
    gg.translate(0, GY, GEM);
    this.geos.push(gg);
    this.gemMat = new THREE.MeshBasicNodeMaterial({ fog: false });
    const g = this.uGlow;
    this.gemMat.colorNode = vec3(0.35, 0.03, 0.02).add(vec3(1.6, 0.42, 0.08).mul(g)).add(vec3(2.2, 1.3, 0.5).mul(g.mul(g).mul(g)));
    this.gemMat.mrtNode = effectOutputs();
    this.gem = new THREE.Mesh(gg, this.gemMat);
    this.group.add(this.gem);
  }

  /** glow: 0 = apagado (sem essência) … 1 = cheio; cast: 0..1 enquanto conjura (acende e pulsa). */
  update(glow: number, cast: number, t: number) {
    const pulse = cast > 0 ? 0.12 * Math.sin(t * 28) * cast : 0.04 * Math.sin(t * 2.3);
    this.uGlow.value = Math.max(0, Math.min(2.2, 0.2 + glow * 0.55 + cast * 1.3 + pulse));
    const s = 1 + cast * 0.18;
    this.gem.scale.set(s, s, s);
    this.gem.position.set(0, GY * (1 - s), GEM * (1 - s));
  }

  dispose() {
    for (const g of this.geos) g.dispose();
    this.gemMat.dispose();
    this.group.removeFromParent();
  }
}
