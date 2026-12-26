// Vulto: o corpo inteiro (todas as peças e materiais) numa malha só, que a câmera do jogo não vê. Serve ao mapa de sombra
// (um cavaleiro eram ~5 draw calls ali; com o vulto é um, e é isso que deixa o Mínimo ter sombra de verdade em quem luta)
// e, com cor por vértice, ao espelho do chão molhado.
import * as THREE from 'three/webgpu';
import { attribute, float } from 'three/tsl';
import { LAYER } from './layers.ts';
import { LiteMaterial } from './light.ts';

const PLAIN = new THREE.MeshBasicNodeMaterial({ side: THREE.DoubleSide, fog: false });
let TINTED: LiteMaterial | null = null;

/** `tints`: cor média de cada geometria (multiplica a cor do vértice); com ela o vulto também aparece no espelho. */
export function shadowProxy(geos: THREE.BufferGeometry[], skeleton: THREE.Skeleton, sphere: THREE.Sphere, tints?: number[]): THREE.SkinnedMesh {
  let nv = 0, ni = 0;
  for (const g of geos) { const c = g.getAttribute('position').count; nv += c; ni += g.index ? g.index.count : c; }
  const pos = new Float32Array(nv * 3), si = new Uint16Array(nv * 4), sw = new Float32Array(nv * 4);
  const nor = tints && new Float32Array(nv * 3), col = tints && new Float32Array(nv * 3);
  const idx = nv > 65535 ? new Uint32Array(ni) : new Uint16Array(ni);
  let v = 0, i = 0;
  geos.forEach((g, gi) => {
    const p = g.getAttribute('position'), n = p.count;
    pos.set(p.array as Float32Array, v * 3);
    si.set(g.getAttribute('skinIndex').array as Uint16Array, v * 4);
    sw.set(g.getAttribute('skinWeight').array as Float32Array, v * 4);
    if (nor && col) {
      nor.set(g.getAttribute('normal').array as Float32Array, v * 3);
      const c = g.getAttribute('color'), k = tints![gi];
      for (let j = 0; j < n; j++) {
        col[(v + j) * 3] = (c ? c.getX(j) : 1) * k; col[(v + j) * 3 + 1] = (c ? c.getY(j) : 1) * k; col[(v + j) * 3 + 2] = (c ? c.getZ(j) : 1) * k;
      }
    }
    if (g.index) { const a = g.index.array; for (let k = 0; k < a.length; k++) idx[i++] = a[k] + v; } else for (let k = 0; k < n; k++) idx[i++] = v + k;
    v += n;
  });
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('skinIndex', new THREE.BufferAttribute(si, 4));
  out.setAttribute('skinWeight', new THREE.BufferAttribute(sw, 4));
  if (nor && col) { out.setAttribute('normal', new THREE.BufferAttribute(nor, 3)); out.setAttribute('color', new THREE.BufferAttribute(col, 3)); }
  out.setIndex(new THREE.BufferAttribute(idx, 1));
  const m = new THREE.SkinnedMesh(out, tints ? (TINTED ??= new LiteMaterial({ color: attribute('color', 'vec3'), rough: float(0.45), spec: true, reflect: true, f0: 0.25, wrap: 0.1, side: THREE.DoubleSide })) : PLAIN);
  m.bind(skeleton, new THREE.Matrix4());
  m.boundingSphere = sphere;
  m.castShadow = true;
  m.layers.set(LAYER.shadow);
  if (tints) m.layers.enable(LAYER.mirror);
  return m;
}
