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
    const massif = fbm2(x / 150, z / 150, 3, seed + 41), crest = ridged2(x / 92, z / 92, 5, seed + 42), spur = ridged2(x / 37, z / 37, 3, seed + 43);
    const toSun = (x * ux + z * uz) / (r || 1), gate = ss(0.74, 0.97, toSun);
    const peak = 20 + massif * 85 + crest * crest * 108 + spur * 10 + ss(330, 470, r) * 34;
    out[k] = Math.max(PEAK_FULL * 0.55, peak * (1 - gate * 0.55));
    W[k] = w; lim[k] = c * (1.35 + 0.75 * ss(-0.35, 0.45, fbm2(x / 58, z / 58, 2, seed + 44)));
  }
  // desmorona o que passa da inclinação limite (duas varreduras: a maior superfície abaixo dos picos com encosta de
  // 53° a 65°): o ruído solto deixava agulhas e paredes de barro, assim ficam cumes com quina e encostas de pedra
  const D = Math.SQRT2;
  for (let j = 1; j < res; j++) for (let i = 1; i < res - 1; i++) {
    const k = j * res + i; if (!W[k]) continue;
    const l = lim[k];
    out[k] = Math.min(out[k], out[k - 1] + l, out[k - res] + l, out[k - res - 1] + l * D, out[k - res + 1] + l * D);
  }
  for (let j = res - 2; j >= 0; j--) for (let i = res - 2; i > 0; i--) {
    const k = j * res + i; if (!W[k]) continue;
    const l = lim[k];
    out[k] = Math.min(out[k], out[k + 1] + l, out[k + res] + l, out[k + res + 1] + l * D, out[k + res - 1] + l * D);
  }
  for (let k = 0; k < out.length; k++) if (W[k]) out[k] = t.heights[k] + (out[k] - t.heights[k]) * W[k];
  return { ...t, heights: out };
}
