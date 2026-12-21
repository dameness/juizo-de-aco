// Fotos dos itens para o inventário: cada arma (por qualidade), peça de armadura, aljava, feixe de virotes, bandagem e elixir é
// desenhada com a malha e os materiais do próprio jogo, em 3/4, com luz de estúdio (chave quente, contraluz fria) e
// fundo transparente, e todas vão para um atlas WebP em public/icons. Só roda pela ferramenta `npm run icones`
// (scripts/icones.ts abre scripts/icones.html); o jogo só carrega o atlas pronto.
import * as THREE from 'three/webgpu';
import { WEAPONS, PIECES, QUALITIES } from '../sim/data.ts';
import { makeWeapon, type WeaponItem } from '../sim/knight/equipment.ts';
import type { QualityId, WeaponTypeId } from '../sim/data.ts';
import { buildSwordObject, knightMaterials } from './knight/view.ts';
import { bundleGeometries, wornPieceGeometries } from './grounditems.ts';
import { StaffObject } from './staff.ts';
import { ShieldObject, shieldFacing } from './shield.ts';
import { SHIELD_LOOKS, type ShieldTypeId } from '../sim/data.ts';

/** Lado da foto final (px) e quanto maior ela é desenhada antes de reduzir (antisserrilhado). */
export const CELL = 96;
const SS = 4;

export interface IconEntry { key: string; build: () => THREE.Object3D; pose: Pose }
/** Pose: 'diag' deita o eixo comprido na diagonal (cabo embaixo à esquerda); 'worn' é a peça de pé, de frente em 3/4. */
type Pose = { kind: 'diag'; roll?: number; flip?: boolean; pad?: number; tilt?: number; crop?: number } | { kind: 'worn'; yaw?: number; pitch?: number; pad?: number; side?: number; roll?: number };

/** Todas as fotos, na ordem do atlas. A chave é a que `itemicons.ts` procura. */
export function iconList(): IconEntry[] {
  const out: IconEntry[] = [];
  const mats = knightMaterials();
  for (const type of Object.keys(WEAPONS) as WeaponTypeId[]) {
    const head = WEAPONS[type].head;
    for (const q of Object.keys(QUALITIES) as QualityId[]) {
      // arco, besta e cajado não enferrujam (o modelo só muda no fino): a enferrujada usa a foto da comum
      if (q === 'rusty' && (head === 'bow' || head === 'crossbow' || head === 'staff')) continue;
      const w: WeaponItem = makeWeapon(type, q);
      // armas de haste comprida: a foto mostra a cabeça grande e o cabo sai pelo canto (o fim do cabo fica fora)
      const crop = CROP[type] ?? 1;
      const pose: Pose = head === 'bow' ? { kind: 'diag', roll: 0.5, pad: 0.03 } : head === 'crossbow' ? { kind: 'diag', roll: 0.9, tilt: 0.25, pad: 0.04 }
        : { kind: 'diag', roll: 0.42, pad: crop < 1 ? 0.02 : 0.04, crop };
      // cajado: o cristal aceso (cheio de essência), como na mão de quem conjura
      const build = head === 'staff' ? () => { const x = new StaffObject(q === 'fine'); x.update(0, 0, 0);
        // o cristal sem a saída extra do bloom (aqui não há pós) e numa brasa saturada (o AgX empalidece o emissivo forte)
        x.group.traverse((o) => { const m = (o as THREE.Mesh).material as THREE.NodeMaterial | undefined; if (m && m.mrtNode) (o as THREE.Mesh).material = new THREE.MeshBasicNodeMaterial({ color: 0xff5512 }); });
        return x.group; } : () => buildSwordObject(w);
      out.push({ key: `w:${type}:${q}`, build, pose });
    }
  }
  for (const piece of Object.keys(PIECES)) {
    const slot = PIECES[piece].slot;
    const side = slot === 'arms' || slot === 'gauntlets' ? 1 : 0;
    out.push({
      key: `a:${piece}`,
      build: () => {
        const g = new THREE.Group();
        for (const [m, geo] of wornPieceGeometries(piece)) {
          // sobreveste na cor do brasão de quem veste: fora da foto da couraça e da loriga (aparece o metal)
          if (m === 'cloth' && NO_SURCOAT.has(piece)) { geo.dispose(); continue; }
          const one = side ? keepSide(geo, side) : geo;
          if (one.getAttribute('position').count) g.add(new THREE.Mesh(one, mats[m]));
        }
        return g;
      },
      // braço e mão sozinhos são compridos: inclinados na diagonal enchem a foto
      pose: { kind: 'worn', yaw: side ? 0.9 : 0.5, pitch: slot === 'helmet' ? 0.12 : 0.2, side, roll: slot === 'arms' ? 0.6 : slot === 'gauntlets' ? 0.35 : 0 },
    });
  }
  for (const kind of ['arrows', 'bolts', 'bandage', 'elixir'] as const) {
    out.push({
      key: `o:${kind}`,
      build: () => {
        const g = new THREE.Group();
        for (const [m, geo] of bundleGeometries(kind)) g.add(new THREE.Mesh(geo.clone(), mats[m]));
        return g;
      },
      pose: kind === 'bandage' ? { kind: 'worn', yaw: 0.6, pitch: 0.55, pad: 0.16 } : kind === 'elixir' ? { kind: 'worn', yaw: 0.5, pitch: 0.22, pad: 0.1, roll: -0.18 } : { kind: 'diag', roll: kind === 'arrows' ? 0.3 : 0.6, flip: kind === 'arrows' },
    });
  }
  // escudos: de frente em 3/4, cada aparência
  for (const type of Object.keys(SHIELD_LOOKS) as ShieldTypeId[]) for (let look = 0; look < SHIELD_LOOKS[type].length; look++) {
    out.push({ key: `s:${type}:${look}`, build: () => shieldFacing(new ShieldObject(type, look)), pose: { kind: 'worn', yaw: 0.45, pitch: 0.15, pad: 0.06 } });
  }
  return out;
}

/** Quanto do comprimento da arma (a partir da ponta) entra na foto. */
const CROP: Partial<Record<WeaponTypeId, number>> = { axe: 0.58, spear: 0.5, staff: 0.42, mace: 0.8 };

/** Peças cuja foto sai sem a sobreveste heráldica. */
const NO_SURCOAT = new Set(['cuirass', 'gothic', 'hauberk']);

/** Só os triângulos de um lado do corpo (um braço, uma mão), numa geometria nova sem os vértices do outro. */
function keepSide(g: THREE.BufferGeometry, side: number): THREE.BufferGeometry {
  const pos = g.getAttribute('position');
  const idx = g.getIndex();
  const keep: number[] = [];
  const n = idx ? idx.count : pos.count;
  for (let t = 0; t < n; t += 3) {
    let x = 0;
    for (let j = 0; j < 3; j++) x += pos.getX(idx ? idx.getX(t + j) : t + j);
    if (x * side > 0) for (let j = 0; j < 3; j++) keep.push(idx ? idx.getX(t + j) : t + j);
  }
  g.setIndex(keep);
  const out = g.toNonIndexed();
  g.dispose();
  return out;
}

const _b = new THREE.Box3(), _v = new THREE.Vector3(), _m = new THREE.Matrix4();

/** Gira o objeto para a pose da foto (a câmera olha para -Z, de +Z). */
function orient(o: THREE.Object3D, pose: Pose) {
  o.updateMatrixWorld(true);
  _b.setFromObject(o, true);
  if (pose.kind === 'worn') {
    // o cavaleiro olha para +Z: gira em 3/4 e inclina um pouco para mostrar o alto
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(pose.pitch ?? 0.2, -(pose.yaw ?? 0.5) * (pose.side ? -pose.side : 1), 0, 'XYZ'));
    o.quaternion.premultiply(q);
    if (pose.roll) o.quaternion.premultiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), pose.roll));
    return;
  }
  // eixo comprido (L), médio (M) e curto (S) da caixa no referencial do objeto
  const size = _b.getSize(new THREE.Vector3());
  const ax = [0, 1, 2].sort((a, b) => size.getComponent(b) - size.getComponent(a));
  const unit = (i: number) => new THREE.Vector3().setComponent(i, 1);
  const L = unit(ax[0]), M = unit(ax[1]);
  // a ponta é o lado mais longe da origem (o cabo fica na mão, em 0)
  const lo = _b.min.getComponent(ax[0]), hi = _b.max.getComponent(ax[0]);
  if (Math.abs(lo) > Math.abs(hi)) L.negate();
  if (pose.flip) L.negate();
  const S = new THREE.Vector3().crossVectors(L, M);
  // destino: L na diagonal da tela, M na outra diagonal, S para a câmera
  const D = new THREE.Vector3(1, 1, 0).normalize(), P = new THREE.Vector3(-1, 1, 0).normalize(), Z = new THREE.Vector3(0, 0, 1);
  const from = new THREE.Matrix4().makeBasis(L, M, S), to = new THREE.Matrix4().makeBasis(D, P, Z);
  _m.copy(to).multiply(from.transpose());
  o.quaternion.setFromRotationMatrix(_m);
  // gira em volta do eixo comprido (3/4) e inclina para a câmera
  o.quaternion.premultiply(new THREE.Quaternion().setFromAxisAngle(D, pose.roll ?? 0.4));
  if (pose.tilt) o.quaternion.premultiply(new THREE.Quaternion().setFromAxisAngle(P, pose.tilt));
}

/** Ambiente de estúdio: cúpula em degradê (alto claro e quente, chão escuro), um painel quente grande em cima à
 *  esquerda e uma faixa fria atrás à direita. O aço reflete isso: lê como aço, com brilho na quina. */
function studioEnv(renderer: THREE.WebGPURenderer): THREE.Texture {
  const s = new THREE.Scene();
  const dome = new THREE.SphereGeometry(20, 32, 16);
  const pos = dome.getAttribute('position'), col: number[] = [];
  const top = new THREE.Color(0xc8bca8), mid = new THREE.Color(0x7a7064), low = new THREE.Color(0x1c1714), c = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i) / 20;
    if (y > 0) c.copy(mid).lerp(top, Math.min(1, y * 1.4)); else c.copy(mid).lerp(low, Math.min(1, -y * 2.5));
    col.push(c.r, c.g, c.b);
  }
  dome.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  s.add(new THREE.Mesh(dome, new THREE.MeshBasicNodeMaterial({ vertexColors: true, side: THREE.BackSide })));
  const panel = (w: number, h: number, c: number, i: number, p: [number, number, number]) => {
    const m = new THREE.MeshBasicNodeMaterial({ color: new THREE.Color(c).multiplyScalar(i), side: THREE.DoubleSide });
    const q = new THREE.Mesh(new THREE.PlaneGeometry(w, h), m);
    q.position.set(...p);
    q.lookAt(0, 0, 0);
    s.add(q);
  };
  panel(7, 5, 0xffd8a8, 2.4, [-5, 7, 6]);
  panel(10, 1.5, 0xa8c0e0, 2.0, [7, 3, -6]);
  // rebatedor largo do lado da câmera: a face da frente do aço não fica preta
  panel(9, 6, 0xf0e4d0, 0.9, [1, 2, 9]);
  const pm = new THREE.PMREMGenerator(renderer);
  return pm.fromScene(s, 0.04).texture;
}

/** Desenha todas as fotos e devolve o atlas (WebP com alfa) e a prévia sobre fundo escuro (PNG). */
export async function bakeIcons(): Promise<{ cols: number; rows: number; cell: number; keys: string[]; webp: string; preview: string }> {
  const big = CELL * SS;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = big;
  const renderer = new THREE.WebGPURenderer({ canvas, antialias: true, alpha: true, forceWebGL: true });
  await renderer.init();
  renderer.setPixelRatio(1);
  renderer.setSize(big, big, false);
  renderer.setClearColor(0x000000, 0);
  renderer.toneMapping = THREE.AgXToneMapping;
  renderer.toneMappingExposure = 1.3;

  const scene = new THREE.Scene();
  scene.environment = studioEnv(renderer);
  scene.environmentIntensity = 0.9;
  const key = new THREE.DirectionalLight(0xffe2bc, 2.6); key.position.set(-3, 4, 4);
  const rim = new THREE.DirectionalLight(0xa9c2e8, 4.2); rim.position.set(4, 2, -3);
  const fill = new THREE.HemisphereLight(0x8a7a68, 0x140e0a, 0.5);
  scene.add(key, rim, fill);
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.01, 100);
  cam.position.set(0, 0, 10);

  const list = iconList();
  const cols = 8, rows = Math.ceil(list.length / cols);
  const atlas = document.createElement('canvas');
  atlas.width = cols * CELL; atlas.height = rows * CELL;
  const actx = atlas.getContext('2d')!;
  const prev = document.createElement('canvas');
  prev.width = atlas.width; prev.height = atlas.height;
  const pctx = prev.getContext('2d')!;
  // redução em etapas (4x -> 2x -> 1x): filtro suave sem serrilhado
  const half = document.createElement('canvas'); half.width = half.height = big / 2;
  const hctx = half.getContext('2d')!;
  hctx.imageSmoothingQuality = 'high'; actx.imageSmoothingQuality = 'high';

  // texturas: espera carregarem (o carregador do three avisa quando não sobra nada pendente)
  const objs = list.map((e) => { const o = e.build(); orient(o, e.pose); return o; });
  for (const o of objs) { scene.add(o); renderer.render(scene, cam); scene.remove(o); }
  await new Promise<void>((res) => {
    const m = THREE.DefaultLoadingManager;
    let done = false;
    const end = () => { if (!done) { done = true; res(); } };
    m.onLoad = end;
    setTimeout(end, 15000);
    // nada pendente: o onLoad já passou
    setTimeout(() => { if (!(m as any).isLoading) end(); }, 500);
  });
  await new Promise((r) => setTimeout(r, 500));

  for (let i = 0; i < list.length; i++) {
    const o = objs[i], pose = list[i].pose;
    scene.add(o);
    o.updateMatrixWorld(true);
    _b.setFromObject(o, true);
    // corte: só a parte de cima à direita (a ponta, na diagonal) define o enquadramento
    if (pose.kind === 'diag' && pose.crop && pose.crop < 1) {
      _b.min.x = _b.max.x - (_b.max.x - _b.min.x) * pose.crop;
      _b.min.y = _b.max.y - (_b.max.y - _b.min.y) * pose.crop;
    }
    const c = _b.getCenter(_v);
    const sz = _b.getSize(new THREE.Vector3());
    const pad = pose.pad ?? 0.07;
    const h = Math.max(sz.x, sz.y) * (0.5 + pad);
    cam.left = -h; cam.right = h; cam.top = h; cam.bottom = -h;
    cam.position.set(c.x, c.y, _b.max.z + 5); cam.near = 0.01; cam.far = sz.z + 10;
    cam.updateProjectionMatrix();
    renderer.render(scene, cam);
    // mesmo laço de tarefa: o canvas WebGL ainda tem o quadro
    hctx.clearRect(0, 0, half.width, half.height);
    hctx.drawImage(canvas, 0, 0, half.width, half.height);
    const x = (i % cols) * CELL, y = Math.floor(i / cols) * CELL;
    actx.drawImage(half, x, y, CELL, CELL);
    scene.remove(o);
  }
  // prévia: fundo do cartão do inventário
  pctx.fillStyle = '#17120f'; pctx.fillRect(0, 0, prev.width, prev.height);
  pctx.strokeStyle = 'rgba(184,149,90,0.25)';
  for (let i = 0; i < list.length; i++) pctx.strokeRect((i % cols) * CELL + 0.5, Math.floor(i / cols) * CELL + 0.5, CELL - 1, CELL - 1);
  pctx.drawImage(atlas, 0, 0);
  return { cols, rows, cell: CELL, keys: list.map((e) => e.key), webp: atlas.toDataURL('image/webp', 0.9), preview: prev.toDataURL('image/png') };
}
