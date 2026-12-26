// Escudos no braço esquerdo, no referencial da mão esquerda (como o arco: cabo/alça em Z, dedos em -Y, dorso da mão
// em +X). Broquel: disco de aço com umbo, a alça atravessa o punho e o disco fica diante dele. Escudo de escudeiro
// (heater grande): tábuas curvadas com couro, preso no antebraço pelas braçadeiras (enarmes); a mão fecha na alça e o
// escudo cobre o tronco. Duas aparências por escudo (data/shields.json, looks). Só lê o que a view passa.
import * as THREE from 'three/webgpu';
import { color, float, mix, texture, uv, vec3 } from 'three/tsl';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { knightMaterials } from './knight/view.ts';
import { matSet } from './materials.ts';
import { castsShadow, mirrored } from './layers.ts';
import { SHIELDS, type ShieldTypeId } from '../sim/data.ts';
import { HEATER_RC, HEATER_T, heaterHalfWidth, shieldMount } from '../sim/knight/shield.ts';

const GY = -0.075;

// ---------------- broquel ----------------
/** Perfil do broquel (raio, altura) girado em volta do eixo: borda enrolada, prato quase plano, anel, umbo. */
function bucklerProfile(R: number, look: number): THREE.Vector2[] {
  const p: [number, number][] = [];
  // umbo (domo) do centro até r = 0.06
  for (let i = 0; i <= 8; i++) { const a = (i / 8) * Math.PI / 2; p.push([0.062 * Math.sin(a) + 0.0005, 0.03 + 0.045 * Math.cos(a)]); }
  p.push([0.068, 0.024]);
  // prato: leve curva até a borda; o aço tem um anel em relevo no meio
  const ring = look === 0;
  for (let i = 1; i <= 14; i++) {
    const r = 0.068 + (R - 0.088) * (i / 14);
    let h = 0.024 * (1 - (i / 14) ** 1.5);
    if (ring) h += 0.009 * Math.exp(-(((r - 0.12) / 0.008) ** 2));
    p.push([r, h]);
  }
  // borda enrolada para trás
  for (let i = 0; i <= 6; i++) { const a = (i / 6) * Math.PI; p.push([R - 0.02 + 0.012 * Math.sin(a), -0.012 * (1 - Math.cos(a)) * 0.9 + 0.002]); }
  // volta por trás (avesso) até o centro
  p.push([R - 0.03, -0.012], [0.07, -0.004], [0.0005, -0.004]);
  return p.map(([r, h]) => new THREE.Vector2(r, h));
}

// ---------------- escudo de escudeiro ----------------
/**
 * Face do escudo (s na horizontal, d para baixo do topo) entre d0 e d1, curvada em volta do eixo vertical (raio RC,
 * centro mais à frente) e afastada `off` da face. Vai para o referencial do escudo: X = frente (fora), Y = largura,
 * Z = altura (topo em z = 0).
 */
function heaterPatch(W: number, H: number, RC: number, d0: number, d1: number, off: number, rows: number, cols: number, flip = false, inset = 0): THREE.BufferGeometry {
  const pos: number[] = [], uvs: number[] = [], idx: number[] = [];
  for (let i = 0; i <= rows; i++) {
    const d = d0 + (d1 - d0) * (i / rows);
    const w = Math.max(0, heaterHalfWidth(W, H, d) - inset);
    for (let j = 0; j <= cols; j++) {
      const s = -w + 2 * w * (j / cols);
      const x = off - (s * s) / (2 * RC);
      pos.push(x, s, -d);
      uvs.push((s + W / 2) / W, 1 - d / H);
    }
  }
  const C = cols + 1;
  for (let i = 0; i < rows; i++) for (let j = 0; j < cols; j++) {
    const a = i * C + j, b = a + 1, c = a + C, e = c + 1;
    if (flip) idx.push(a, b, c, b, e, c); else idx.push(a, c, b, b, c, e);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** Contorno do escudo (na face, afastado `off`), de cima à esquerda, descendo, pela ponta, subindo e fechando no topo. */
function heaterOutline(W: number, H: number, RC: number, off: number, n = 40): THREE.Vector3[] {
  const pts: THREE.Vector3[] = [];
  const at = (s: number, d: number) => new THREE.Vector3(off - (s * s) / (2 * RC), s, -d);
  for (let i = 0; i <= n; i++) { const d = (i / n) * H; pts.push(at(-heaterHalfWidth(W, H, d), d)); }
  for (let i = n - 1; i >= 0; i--) { const d = (i / n) * H; pts.push(at(heaterHalfWidth(W, H, d), d)); }
  for (let i = 1; i < 12; i++) pts.push(at(W / 2 - W * (i / 12), 0));
  return pts;
}

// ---------------- texturas pintadas (canvas) ----------------
let PAINT: THREE.CanvasTexture | null = null, PLANKS: THREE.CanvasTexture | null = null;
function rnd(seed: number) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }
/** Brasão original: campo vermelho, asna (chevron) prateada e três besantes dourados; tinta gasta e lascada. */
function paintTexture(): THREE.CanvasTexture {
  if (PAINT) return PAINT;
  const S = 512, c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d')!;
  g.fillStyle = '#7a1612'; g.fillRect(0, 0, S, S);
  // asna: do canto de baixo de cada lado até o meio, a 40% do topo
  g.fillStyle = '#d8d2c2';
  g.beginPath();
  g.moveTo(0, S * 0.78); g.lineTo(S / 2, S * 0.36); g.lineTo(S, S * 0.78);
  g.lineTo(S, S * 0.98); g.lineTo(S / 2, S * 0.56); g.lineTo(0, S * 0.98); g.closePath(); g.fill();
  // três besantes: dois em cima, um embaixo
  g.fillStyle = '#c9a23c';
  for (const [x, y, r] of [[0.25, 0.2, 0.075], [0.75, 0.2, 0.075], [0.5, 0.74, 0.055]] as const) { g.beginPath(); g.arc(x * S, y * S, r * S, 0, Math.PI * 2); g.fill(); }
  // desgaste: lascas que mostram a madeira, sujeira e riscos
  const r = rnd(7);
  for (let i = 0; i < 260; i++) {
    const x = r() * S, y = r() * S, w = 2 + r() * r() * 22;
    g.fillStyle = r() < 0.5 ? `rgba(70,48,30,${0.35 + r() * 0.5})` : `rgba(20,14,10,${0.08 + r() * 0.15})`;
    g.beginPath(); g.ellipse(x, y, w, w * (0.3 + r() * 0.5), r() * 3, 0, Math.PI * 2); g.fill();
  }
  g.strokeStyle = 'rgba(40,28,20,0.35)';
  for (let i = 0; i < 40; i++) { g.lineWidth = 1 + r() * 2; const x = r() * S, y = r() * S, a = r() * 6.28, l = 20 + r() * 80; g.beginPath(); g.moveTo(x, y); g.lineTo(x + Math.cos(a) * l, y + Math.sin(a) * l); g.stroke(); }
  // a borda escurece (couro e mão)
  const grd = g.createRadialGradient(S / 2, S / 2, S * 0.3, S / 2, S / 2, S * 0.75);
  grd.addColorStop(0, 'rgba(0,0,0,0)'); grd.addColorStop(1, 'rgba(10,6,4,0.45)');
  g.fillStyle = grd; g.fillRect(0, 0, S, S);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  return (PAINT = t);
}
/** Tábuas verticais: tons alternados, juntas escuras, nós. */
function plankTexture(): THREE.CanvasTexture {
  if (PLANKS) return PLANKS;
  const S = 512, c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d')!;
  const r = rnd(3), n = 5, pw = S / n;
  for (let i = 0; i < n; i++) {
    const v = 0.78 + r() * 0.3;
    g.fillStyle = `rgb(${Math.round(150 * v)},${Math.round(112 * v)},${Math.round(76 * v)})`;
    g.fillRect(i * pw, 0, pw, S);
    // veios
    for (let k = 0; k < 18; k++) {
      g.strokeStyle = `rgba(60,38,22,${0.1 + r() * 0.2})`; g.lineWidth = 1 + r() * 2;
      const x0 = i * pw + r() * pw;
      g.beginPath(); g.moveTo(x0, 0);
      for (let y = 0; y <= S; y += 32) g.lineTo(x0 + Math.sin(y * 0.02 + k) * 4 * r(), y);
      g.stroke();
    }
    if (r() < 0.8) { g.fillStyle = 'rgba(55,32,18,0.7)'; g.beginPath(); g.ellipse(i * pw + pw * (0.3 + r() * 0.4), r() * S, 5 + r() * 5, 9 + r() * 8, 0, 0, Math.PI * 2); g.fill(); }
    g.fillStyle = 'rgba(25,15,8,0.9)'; g.fillRect(i * pw - 2, 0, 4, S);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  return (PLANKS = t);
}

let FACE: { paint: THREE.MeshStandardNodeMaterial; planks: THREE.MeshStandardNodeMaterial; back: THREE.MeshStandardNodeMaterial; iron: THREE.MeshStandardNodeMaterial; steel: THREE.MeshStandardNodeMaterial } | null = null;
function faceMaterials() {
  if (FACE) return FACE;
  const wood = matSet('wood');
  const grain = texture(wood.map, uv().mul(vec3(1.5, 2.5, 1).xy)).rgb;
  const paint = new THREE.MeshStandardNodeMaterial();
  // tinta sobre madeira: a textura da madeira dá o relevo de cor por baixo
  paint.colorNode = texture(paintTexture(), uv()).rgb.mul(mix(float(0.75), float(1.15), grain.r));
  paint.roughnessNode = float(0.72);
  paint.metalnessNode = float(0);
  const planks = new THREE.MeshStandardNodeMaterial();
  planks.colorNode = texture(plankTexture(), uv()).rgb.mul(mix(float(0.8), float(1.2), grain.r));
  planks.roughnessNode = float(0.8);
  planks.metalnessNode = float(0);
  const back = new THREE.MeshStandardNodeMaterial();
  back.colorNode = grain.mul(color(0x7a5a3c));
  back.roughnessNode = float(0.85); back.metalnessNode = float(0);
  const iron = new THREE.MeshStandardNodeMaterial({ color: 0x7a7d82, roughness: 0.5, metalness: 0.85 });
  // aço polido do broquel: claro e liso (o metal da armadura, com a textura, lia como couro no disco)
  const steel = new THREE.MeshStandardNodeMaterial();
  steel.colorNode = mix(vec3(1, 1, 1), texture(matSet('metal').map, uv().mul(0.6)).rgb, float(0.3)).mul(color(0xc8ccd2));
  steel.roughnessNode = float(0.26); steel.metalnessNode = float(0.92);
  return (FACE = { paint, planks, back, iron, steel });
}

export class ShieldObject {
  readonly group = new THREE.Group();
  private readonly geos: THREE.BufferGeometry[] = [];

  readonly type: ShieldTypeId;
  readonly look: number;
  constructor(type: ShieldTypeId, look: number) {
    this.type = type; this.look = look;
    if (type === 'buckler') this.buildBuckler(); else this.buildHeater();
    this.group.traverse((o) => { if ((o as THREE.Mesh).isMesh) { castsShadow(o); mirrored(o); o.receiveShadow = true; } });
  }

  private mountGroup(type: ShieldTypeId): THREE.Group {
    const m = shieldMount(type), g = new THREE.Group();
    g.position.set(m.origin.x, m.origin.y, m.origin.z);
    g.quaternion.set(m.rot.x, m.rot.y, m.rot.z, m.rot.w);
    this.group.add(g);
    return g;
  }

  private mesh(geo: THREE.BufferGeometry, mat: THREE.Material, parent: THREE.Object3D = this.group) {
    this.geos.push(geo);
    const m = new THREE.Mesh(geo, mat);
    parent.add(m);
    return m;
  }

  private buildBuckler() {
    const K = knightMaterials(), F = faceMaterials();
    const R = SHIELDS.buckler.radius ?? 0.18;
    // o disco olha para -Y (diante do punho); o eixo do torno (Y) vira -Y
    // montagem (referencial do escudo: X = frente) e o torno, cujo eixo (Y) vira a frente do escudo
    const mount = this.mountGroup('buckler');
    const disc = new THREE.Group();
    disc.rotation.z = -Math.PI / 2;
    mount.add(disc);
    const steel = this.look === 0;
    const lathe = new THREE.LatheGeometry(bucklerProfile(R, this.look), 40);
    planarUV(lathe, R);
    setColor(lathe, steel ? 0xe2e4e8 : 0x5a3a24);
    this.mesh(lathe, steel ? F.steel : K.leather, disc);
    if (!steel) {
      // couro sobre madeira: aro e umbo de ferro, cravos de latão em volta
      const rim = new THREE.TorusGeometry(R - 0.014, 0.008, 6, 40);
      rim.rotateX(Math.PI / 2); rim.translate(0, -0.002, 0);
      this.mesh(rim, F.iron, disc);
      const boss = new THREE.SphereGeometry(0.064, 18, 8, 0, Math.PI * 2, 0, Math.PI / 2);
      boss.scale(1, 0.72, 1); boss.translate(0, 0.026, 0);
      this.mesh(boss, F.iron, disc);
      const studs: THREE.BufferGeometry[] = [];
      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * Math.PI * 2, st = new THREE.SphereGeometry(0.007, 6, 4);
        st.translate(Math.cos(a) * 0.115, 0.017, Math.sin(a) * 0.115); studs.push(st);
      }
      const sg = mergeGeometries(studs)!; for (const s of studs) s.dispose();
      setColor(sg, 0xffffff);
      this.mesh(sg, K.brass, disc);
    }
    // alça de ferro por trás do umbo, atravessando o punho (Z)
    const grip = new THREE.CylinderGeometry(0.013, 0.013, 0.11, 8);
    grip.rotateX(Math.PI / 2); grip.translate(0, GY, 0);
    this.mesh(grip, F.iron);
  }

  private buildHeater() {
    const K = knightMaterials(), F = faceMaterials();
    const W = SHIELDS.heater.width ?? 0.62, H = SHIELDS.heater.height ?? 0.94, RC = HEATER_RC, T = HEATER_T;
    // referencial do escudo: X frente, Y largura, Z altura (topo em 0); a montagem (sim/knight/shield.ts) o põe no
    // antebraço: a largura segue o antebraço, o topo fica um palmo acima do braço, a ponta inclinada para a frente
    const sh = this.mountGroup('heater');
    const painted = this.look === 0;
    this.mesh(heaterPatch(W, H, RC, 0, H, 0, 26, 20), painted ? F.paint : F.planks, sh);
    this.mesh(heaterPatch(W, H, RC, 0, H, -T, 14, 12, true), F.back, sh);
    // borda: tira de couro (pintado) ou de ferro (tábuas) em volta do contorno
    const curve = new THREE.CatmullRomCurve3(heaterOutline(W, H, RC, -T / 2), true, 'catmullrom', 0.2);
    const rim = new THREE.TubeGeometry(curve, 160, painted ? 0.016 : 0.014, 6, true);
    if (painted) { setColor(rim, 0x3a2418); this.mesh(rim, K.leather, sh); } else this.mesh(rim, F.iron, sh);
    if (!painted) {
      // duas faixas de ferro rebitadas atravessando as tábuas
      for (const d of [0.16, 0.5]) {
        this.mesh(heaterPatch(W, H, RC, d, d + 0.045, 0.006, 1, 18, false, 0.01), F.iron, sh);
        const rv: THREE.BufferGeometry[] = [];
        const w = heaterHalfWidth(W, H, d + 0.022) - 0.04;
        for (let j = 0; j <= 5; j++) {
          const s = -w + (2 * w * j) / 5, st = new THREE.SphereGeometry(0.008, 6, 4);
          st.translate(0.011 - (s * s) / (2 * RC), s, -(d + 0.022)); rv.push(st);
        }
        const g = mergeGeometries(rv)!; for (const s of rv) s.dispose();
        this.mesh(g, F.iron, sh);
      }
    }
    // avesso: duas braçadeiras de couro (o antebraço passa por elas) e a alça da mão, mais a correia de pendurar
    const strap = (y: number, z: number, len: number) => {
      const g = new THREE.BoxGeometry(0.03, 0.035, len);
      g.translate(-T - 0.035, y, z); setColor(g, 0x2e1c12); this.mesh(g, K.leather, sh);
    };
    strap(0.02, -0.3, 0.16); strap(-0.24, -0.3, 0.12);
    const guige = new THREE.BoxGeometry(0.008, 0.45, 0.03);
    guige.translate(-T - 0.006, 0, -0.14); setColor(guige, 0x2e1c12); this.mesh(guige, K.leather, sh);
  }

  dispose() { for (const g of this.geos) g.dispose(); this.geos.length = 0; this.group.removeFromParent(); }
}

/** UV de cima (x, z do torno): a textura não estica em raios */
function planarUV(g: THREE.BufferGeometry, R: number) {
  const p = g.getAttribute('position'), a = new Float32Array(p.count * 2);
  for (let i = 0; i < p.count; i++) { a[i * 2] = p.getX(i) / (2 * R) + 0.5; a[i * 2 + 1] = p.getZ(i) / (2 * R) + 0.5; }
  g.setAttribute('uv', new THREE.BufferAttribute(a, 2));
}

/** O escudo num grupo de frente para +Z (topo em +Y), centrado: para fotos e para o escudo no chão. */
export function shieldFacing(o: ShieldObject): THREE.Group {
  const g = new THREE.Group();
  const m = shieldMount(o.type);
  // referencial da mão -> do escudo (desfaz a montagem) -> de frente: X do escudo para +Z, Y para +X, Z para +Y
  const face = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(new THREE.Vector3(0, 0, 1), new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0)));
  const inv = new THREE.Quaternion(m.rot.x, m.rot.y, m.rot.z, m.rot.w).invert();
  o.group.quaternion.copy(face).multiply(inv);
  o.group.position.set(-m.origin.x, -m.origin.y, -m.origin.z).applyQuaternion(o.group.quaternion);
  g.add(o.group);
  o.group.updateMatrixWorld(true);
  const c = new THREE.Box3().setFromObject(o.group).getCenter(new THREE.Vector3());
  o.group.position.sub(c);
  return g;
}

function setColor(g: THREE.BufferGeometry, hex: number) {
  const c = new THREE.Color(hex), n = g.getAttribute('position').count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}
