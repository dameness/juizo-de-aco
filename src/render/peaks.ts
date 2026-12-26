// Serra em volta do vale, só para os olhos: na sim a borda é um paredão liso de altura quase igual (serve para fechar o
// mapa). Aqui ela vira picos, cristas e passos entre eles, com um vão do lado do sol por onde a luz do entardecer entra.
// Onde se joga (abaixo de ~16 m na encosta) a altura é a da sim, sem mudar um milímetro.
import type { Heightfield } from '../sim/world/types.ts';
import { fbm2, ridged2 } from '../sim/noise.ts';

/** Altura (m) em que a serra começa a sair da forma da sim, e onde ela já é toda daqui. */
export const PEAK_FROM = 16, PEAK_FULL = 46;
const ss = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/** Cópia do terreno com a serra refeita. `sx`,`sz`: direção do sol no chão. */
export function dressPeaks(t: Heightfield, sx: number, sz: number, seed = 0): Heightfield {
  const { res, size } = t, c = size / (res - 1), out = new Float32Array(t.heights);
  const sl = Math.hypot(sx, sz) || 1, ux = sx / sl, uz = sz / sl;
  // peso da serra em cada célula (0 = chão da sim, intocado) e a encosta mais íngreme que a pedra dali aguenta
  const W = new Float32Array(res * res), lim = new Float32Array(res * res);
  for (let j = 0; j < res; j++) for (let i = 0; i < res; i++) {
    const k = j * res + i, h = t.heights[k];
    if (h <= PEAK_FROM) continue;
    const x = t.originX + i * c, z = t.originZ + j * c, r = Math.hypot(x, z);
    // o morro do castelo também passa de 16 m em alguns sorteios: só a borda
    const rim = ss(302, 324, r);
    if (rim <= 0) continue;
    const w = ss(PEAK_FROM, PEAK_FULL, h) * rim;
    // maciços (picos de centenas de metros de base), cristas e um passo largo na direção do sol
    const massif = fbm2(x / 165, z / 165, 3, seed + 41), crest = ridged2(x / 118, z / 118, 3, seed + 42), spur = ridged2(x / 44, z / 44, 3, seed + 43);
    const toSun = (x * ux + z * uz) / (r || 1), gate = ss(0.74, 0.97, toSun);
    const peak = 26 + massif * 78 + Math.pow(Math.max(0, crest), 1.7) * 104 + (spur - 0.4) * 16 + ss(330, 470, r) * 30;
    out[k] = Math.max(PEAK_FULL * 0.55, peak * (1 - gate * 0.55));
    W[k] = w; lim[k] = c * (1.0 + 0.7 * ss(-0.3, 0.4, fbm2(x / 34, z / 34, 2, seed + 44)));
  }
  // desmorona o que passa da inclinação limite (duas varreduras: a maior superfície abaixo dos picos com encosta de 45° a
  // 60°, que muda a cada ~30 m): o ruído solto deixava agulhas e paredes de barro
  const D = Math.SQRT2, inside = (i: number, j: number) => i >= 0 && j >= 0 && i < res && j < res;
  const sweep = (dir: 1 | -1) => {
    const near: [number, number, number][] = [[-dir, 0, 1], [0, -dir, 1], [-dir, -dir, D], [dir, -dir, D]];
    for (let n = 0; n < res * res; n++) {
      const k = dir > 0 ? n : res * res - 1 - n;
      if (!W[k]) continue;
      const i = k % res, j = (k / res) | 0;
      for (const [di, dj, d] of near) if (inside(i + di, j + dj)) out[k] = Math.min(out[k], out[k + dj * res + di] + lim[k] * d);
    }
  };
  sweep(1); sweep(-1);
  // costelas de pedra por cima: a encosta limitada é lisa demais e o pico sozinho vira um cone
  for (let k = 0; k < out.length; k++) if (W[k]) {
    const x = t.originX + (k % res) * c, z = t.originZ + ((k / res) | 0) * c;
    out[k] += (ridged2(x / 27, z / 27, 3, seed + 45) - 0.45) * 13 * ss(24, 80, out[k]);
  }
  for (let k = 0; k < out.length; k++) if (W[k]) out[k] = t.heights[k] + (out[k] - t.heights[k]) * W[k];
  return { ...t, heights: out };
}
