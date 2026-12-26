// Presets gráficos. O Baixo precisa dar 60 fps numa GPU integrada modesta; o Mínimo é para PC fraco (só visual: a sim é a mesma).
export type PresetName = 'minimo' | 'baixo' | 'medio' | 'alto' | 'ultra';
export const PRESET_ORDER: PresetName[] = ['minimo', 'baixo', 'medio', 'alto', 'ultra'];

export interface Preset {
  name: PresetName;
  label: string;
  /** Escala de render máxima (a resolução dinâmica pode descer abaixo). */
  renderScale: number;
  minRenderScale: number;
  /** mapa de sombra do sol: 1 = um quadrado perto da câmera, 2+ = em cascata */
  shadowCascades: number;
  /** o cenário parado entra no mapa de sombra; sem isso, só gente, cavalos e objetos soltos (a sombra do cenário vem
   *  assada: lightbake.ts) */
  staticShadows: boolean;
  shadowMapSize: number;
  shadowFar: number;
  aa: 'none' | 'fxaa' | 'traa';
  ao: 'none' | 'half' | 'full';
  bloom: boolean;
  ssr: boolean;
  godrays: boolean;
  motionBlur: boolean;
  dof: boolean;
  torchShadows: boolean;
  /** tochas que viram luz pontual com sombra (as mais próximas); as outras ficam no campo de tochas (light.ts), que custa
   *  o mesmo com qualquer quantidade */
  maxPointLights: number;
  /** Clarão pontual das faíscas (mais uma luz em todo pixel iluminado): só do Médio para cima. */
  flashLight: boolean;
  particleScale: number;
  vegetationDensity: number;
  /** Distância de desenho (m). */
  drawDistance: number;
  lodBias: number;
  /** Pós leve (post.ts): cena num alvo pequeno, brilho e raios em 1/4 da resolução, ampliação seguindo as bordas. */
  lite?: boolean;
  /** Com `lite`: amostras por pixel nas bordas das peças (0, 2 ou 4) */
  msaa?: number;
  /** Com `lite`: tamanho da imagem final em relação à tela (a cena é desenhada em `renderScale` e ampliada para isto). */
  outputScale?: number;
  /** WebGL2 por padrão nos presets baixos (Ubuntu sem WebGPU). */
  preferWebGPU: boolean;
}

export const PRESETS: Record<PresetName, Preset> = {
  minimo: {
    name: 'minimo', label: 'Mínimo', renderScale: 0.5, minRenderScale: 0.34, shadowCascades: 1, staticShadows: false, shadowMapSize: 512, shadowFar: 22,
    aa: 'none', ao: 'none', bloom: false, ssr: false, godrays: false, motionBlur: false, dof: false, torchShadows: false,
    maxPointLights: 0, flashLight: false, particleScale: 0.2, vegetationDensity: 0.25, drawDistance: 130, lodBias: 0.4, preferWebGPU: false, lite: true, msaa: 4, outputScale: 0.8,
  },
  baixo: {
    // sem FXAA: era um passo de tela cheia a mais só para ele (o tom ia para outro alvo antes) e um laço de leituras por
    // pixel; com a imagem a 0,7 esticada pelo navegador a borda já sai macia (e mais nítida que com o FXAA por cima)
    name: 'baixo', label: 'Baixo', renderScale: 0.7, minRenderScale: 0.5, shadowCascades: 1, staticShadows: false, shadowMapSize: 1024, shadowFar: 34,
    aa: 'none', ao: 'none', bloom: false, ssr: false, godrays: false, motionBlur: false, dof: false, torchShadows: false,
    maxPointLights: 0, flashLight: false, particleScale: 0.4, vegetationDensity: 0.45, drawDistance: 220, lodBias: 0.6, preferWebGPU: false, lite: true, msaa: 4, outputScale: 1,
  },
  medio: {
    name: 'medio', label: 'Médio', renderScale: 0.85, minRenderScale: 0.55, shadowCascades: 2, staticShadows: true, shadowMapSize: 1024, shadowFar: 70,
    aa: 'fxaa', ao: 'half', bloom: true, ssr: false, godrays: false, motionBlur: false, dof: false, torchShadows: false,
    maxPointLights: 0, flashLight: true, particleScale: 0.7, vegetationDensity: 0.6, drawDistance: 320, lodBias: 0.8, preferWebGPU: false,
  },
  alto: {
    name: 'alto', label: 'Alto', renderScale: 1, minRenderScale: 0.6, shadowCascades: 3, staticShadows: true, shadowMapSize: 2048, shadowFar: 110,
    aa: 'traa', ao: 'full', bloom: true, ssr: true, godrays: true, motionBlur: false, dof: false, torchShadows: false,
    maxPointLights: 0, flashLight: true, particleScale: 1, vegetationDensity: 0.85, drawDistance: 450, lodBias: 1, preferWebGPU: true,
  },
  ultra: {
    name: 'ultra', label: 'Ultra', renderScale: 1, minRenderScale: 0.7, shadowCascades: 3, staticShadows: true, shadowMapSize: 2048, shadowFar: 140,
    aa: 'traa', ao: 'full', bloom: true, ssr: true, godrays: true, motionBlur: true, dof: true, torchShadows: true,
    maxPointLights: 2, flashLight: true, particleScale: 1.5, vegetationDensity: 1.2, drawDistance: 600, lodBias: 1.25, preferWebGPU: true,
  },
};

// v2: o padrão passou a ser Baixo (o ajuste automático antigo subia e gravava Médio/Alto); quem quiser mais escolhe em Opções
const KEY = 'juizo.preset.v2';
/** 'jogador' = escolhido em Opções; 'auto' = gravado pelo ajuste automático (1ª vez ou o vigia, sem escolha do jogador) */
const ORIGIN_KEY = 'juizo.preset.origem';

/** O pedaço do localStorage que a escolha do preset usa (os testes passam um mapa). */
export interface PresetStore { getItem(k: string): string | null; setItem(k: string, v: string): void }
function browserStore(): PresetStore | null { try { return typeof localStorage === 'undefined' ? null : localStorage; } catch { return null; } }

export interface PresetPref { preset: PresetName | null; chosen: boolean }

/** Preset gravado e se foi o jogador que escolheu. */
export function loadPresetPref(store: PresetStore | null = browserStore()): PresetPref {
  try {
    const v = store?.getItem(KEY) ?? null;
    const preset = v && v in PRESETS ? (v as PresetName) : null;
    // sem a marca de origem (gravado antes dela existir): conta como escolha do jogador, para nunca sobrescrever
    return { preset, chosen: !!preset && store?.getItem(ORIGIN_KEY) !== 'auto' };
  } catch { return { preset: null, chosen: false }; }
}
export function savedPreset(store: PresetStore | null = browserStore()): PresetName | null { return loadPresetPref(store).preset; }

/** O jogador escolheu em Opções: grava e marca como escolha dele (o ajuste automático não mexe mais). */
export function choosePreset(p: PresetName, store: PresetStore | null = browserStore()) {
  try { store?.setItem(KEY, p); store?.setItem(ORIGIN_KEY, 'jogador'); } catch { /* sem storage */ }
}

/**
 * O ajuste automático mudou o preset (medição da 1ª vez ou o vigia que desce quando está lento). Só grava se o
 * jogador nunca escolheu: a escolha dele vale para a próxima vez, mesmo que nesta sessão o jogo tenha descido.
 * Devolve se gravou.
 */
export function autoSavePreset(p: PresetName, store: PresetStore | null = browserStore()): boolean {
  if (loadPresetPref(store).chosen) return false;
  try { store?.setItem(KEY, p); store?.setItem(ORIGIN_KEY, 'auto'); return !!store; } catch { return false; }
}

/** Padrão de quem nunca escolheu: Mínimo (o dono pediu; no PC dele e dos amigos é o que roda liso). */
export const DEFAULT_PRESET: PresetName = 'minimo';

/** Preset da partida: ?preset= na URL (não grava), senão o que o jogador escolheu em Opções, senão o Mínimo (o que o
 *  ajuste automático gravou sozinho não conta: quem nunca escolheu passa ao padrão novo). */
export function startPreset(param: string | null, store: PresetStore | null = browserStore()): PresetName {
  if (param && param in PRESETS) return param as PresetName;
  const pref = loadPresetPref(store);
  return pref.chosen && pref.preset ? pref.preset : DEFAULT_PRESET;
}
