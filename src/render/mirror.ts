// Espelho do chão molhado (reflexo planar): o pátio é desenhado de novo, pequeno, por uma câmera do outro lado do chão, só
// com o que vale refletir (muros, janelas, fogo, céu e um vulto de cada um: camada LAYER.mirror). O chão lê essa imagem
// onde a água empoça e a chuva a faz tremer.
import * as THREE from 'three/webgpu';
import { float, floor, fract, mix, positionWorld, reflectVector, sin, smoothstep, texture, time, vec2, vec4, max } from 'three/tsl';
import { shared, skyGradient } from './light.ts';
import { LAYER } from './layers.ts';
import { hdrTarget } from './post.ts';

/** O que o chão lê enquanto não há espelho. */
const NONE = new THREE.Texture();
const view = {
  tex: texture(NONE) as any,
  /** mundo → uv da imagem refletida */
  mat: shared(new THREE.Matrix4()) as any,
  on: shared(0) as any,
  plane: shared(0) as any,
};

/** O que o chão reflete neste ponto: `n` = normal do mundo (xz entorta o reflexo), `rough` borra. */
export function mirrorColor(n: any, rough: any): any {
  const q = view.mat.mul(vec4(positionWorld.x, view.plane, positionWorld.z, 1));
  const st = q.xy.div(max(q.w, 1e-3)).add(vec2(n.x, n.z).mul(0.09));
  return mix(skyGradient(reflectVector), view.tex.sample(st).level(rough.mul(5)).rgb, view.on);
}

/** Pingos de chuva na poça: anéis que abrem e somem, um por célula, em duas camadas desencontradas. Devolve a inclinação
 *  da água (xz). */
export function rainRings(pxz: any, amount: any): any {
  const layer = (scale: number, seed: number) => {
    const g = pxz.mul(scale).add(seed * 17.3), id: any = floor(g), h = fract(sin(id.dot(vec2(127.1, 311.7)).add(seed)).mul(43758.5453));
    const t = fract(time.mul(1.15).add(h)), c = vec2(fract(h.mul(7.13)), fract(h.mul(13.7))).mul(0.4).sub(0.2);
    const d = fract(g).sub(0.5).sub(c), r = d.length(), w = r.sub(t.mul(0.36));
    const ring = sin(w.mul(62)).mul(smoothstep(0.07, 0, w.abs())).mul(float(1).sub(t));
    return d.div(max(r, 1e-3)).mul(ring);
  };
  return layer(1.7, 1).add(layer(2.6, 2)).mul(amount);
}

const _d = new THREE.Vector3(), _u = new THREE.Vector3();
export class FloorMirror {
  readonly rt: THREE.RenderTarget;
  private readonly cam = new THREE.PerspectiveCamera();
  private readonly bias = new THREE.Matrix4().set(0.5, 0, 0, 0.5, 0, -0.5, 0, 0.5, 0, 0, 1, 0, 0, 0, 0, 1);
  constructor(compact: boolean) {
    this.rt = hdrTarget(compact, { depthBuffer: true, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter });
    // mesmo nome do alvo da cena: os efeitos (chamas) escrevem nele e os programas são os mesmos
    this.rt.texture.name = 'output';
    this.cam.layers.set(LAYER.mirror);
    this.cam.matrixAutoUpdate = true;
  }
  setSize(w: number, h: number) { this.rt.setSize(Math.max(1, w), Math.max(1, h)); }

  render(r: THREE.WebGPURenderer, scene: THREE.Scene, main: THREE.PerspectiveCamera, plane: number, sun: THREE.DirectionalLight) {
    const c = this.cam, e = main.matrixWorld.elements;
    main.updateMatrixWorld();
    // câmera refletida no plano do chão: posição, direção e "para cima" com o y invertido
    _d.set(-e[8], e[9], -e[10]); _u.set(e[4], -e[5], e[6]);
    c.position.set(e[12], 2 * plane - e[13], e[14]);
    c.up.copy(_u);
    c.lookAt(_d.add(c.position));
    c.near = main.near; c.far = main.far; c.fov = main.fov; c.aspect = main.aspect;
    c.projectionMatrix.copy(main.projectionMatrix); c.projectionMatrixInverse.copy(main.projectionMatrixInverse);
    c.coordinateSystem = main.coordinateSystem;
    c.updateMatrixWorld();
    // a sombra do sol é a que já está pronta (senão ela seria desenhada de novo para esta câmera)
    const auto = sun.shadow.autoUpdate;
    sun.shadow.autoUpdate = false;
    const before = r.getRenderTarget();
    r.setRenderTarget(this.rt);
    r.render(scene, c);
    r.setRenderTarget(before); // (senão a imagem final dos presets altos ia para o espelho e a tela ficava preta)
    sun.shadow.autoUpdate = auto;
    view.tex.value = this.rt.texture;
    view.mat.value.copy(this.bias).multiply(c.projectionMatrix).multiply(c.matrixWorldInverse);
    view.on.value = 1; view.plane.value = plane;
  }
  static off() { view.on.value = 0; }
  dispose() {
    this.rt.dispose();
    // (o material apontando para o alvo descartado fazia a placa recriá-lo a cada volta ao pátio)
    view.tex.value = NONE; view.on.value = 0;
  }
}
