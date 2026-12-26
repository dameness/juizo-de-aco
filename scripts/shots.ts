// Prints das cenas fixas nos presets Baixo e Ultra -> shots/*.jpg. Na nuvem usa WebGL2 (SwiftShader).
import { mkdirSync } from 'node:fs';
import { startSession, openGame, waitReady } from './lib/browser.ts';

const args = process.argv.slice(2);
const only = args.find((a) => !a.startsWith('--'));
const headed = args.includes('--headed');
const backend = args.includes('--webgpu') ? 'webgpu' : 'webgl2';
const presets = (args.find((a) => a.startsWith('--presets='))?.split('=')[1] ?? 'baixo,ultra').split(',');

/** Cenas fixas: nome -> query. Cada fase acrescenta as suas. */
export const SCENES: Record<string, string> = {
  // escudos (branch claude/project-thread-dqu5fm, prévia): broquel e escudo de escudeiro, parados de 3/4, na guarda alta e a cavalo (ícones: npm run icones -- --preview)
  'escudo-broquel': 'scene=duel&shot=escudo&loadout=buckler&foe=mail&seed=3&oy=0.9&od=2.0',
  'escudo-broquel-guarda': 'scene=duel&shot=escudo&loadout=buckler&foe=mail&seed=3&guard&oy=0.5&od=2.0',
  'escudo-broquel-couro': 'scene=duel&shot=escudo&loadout=buckler&foe=mail&seed=3&slook=1&guard&oy=0.5&od=2.0',
  'escudo-grande': 'scene=duel&shot=escudo&loadout=shieldbearer&foe=mail&seed=3&oy=0.9&od=2.4',
  'escudo-grande-guarda': 'scene=duel&shot=escudo&loadout=shieldbearer&foe=mail&seed=3&guard&oy=0.5&od=2.3',
  'escudo-grande-tabuas': 'scene=duel&shot=escudo&loadout=shieldbearer&foe=mail&seed=3&slook=1&guard&oy=0.5&od=2.3',
  'escudo-costas': 'scene=duel&shot=escudo&loadout=brute&sh=heater&foe=mail&seed=3&oy=3.6&od=2.3',
  'escudo-montado': 'shot=cavalo&loadout=shieldbearer&look=5&gait=2&seed=2&dy=-0.45&od=3.2&oh=0.3&nohud',
  // tecla T: lança erguida para arremessar, a lança voando e o golpe de escudo
  'lanca-mira': 'scene=sandbox&shot=corre&loadout=spearman&gait=0&at=2&t=0.8&th=2&dir=0&oy=1.3&od=3.4',
  'lanca-voo': 'scene=sandbox&shot=corre&loadout=spearman&gait=0&at=2&t=0.95&th=0.6&dir=0&oy=1.5&od=7',
  'escudo-golpe': 'scene=sandbox&shot=corre&loadout=shieldbearer&gait=0&at=2&t=0.27&dir=0&oy=1.4&od=3.2',
  'broquel-golpe': 'scene=sandbox&shot=corre&loadout=buckler&gait=0&at=2&t=0.22&dir=0&oy=1.4&od=3.2',
  sandbox: 'scene=sandbox&shot=sandbox',
  // campo livre como o jogador entra (câmera do ombro): caixas já no chão, nada caindo na frente
  'campo-livre': 'scene=sandbox&shot=campo',
  lineup: 'scene=sandbox&shot=lineup',
  impact: 'scene=sandbox&shot=impact&foe=duelist',
  'impact-gambeson': 'scene=sandbox&shot=impact&foe=gambeson&ai=idle&hp=0&after=7&oy=-1.3&od=2.4',
  gore: 'scene=sandbox&shot=gore&foe=gambeson&foe2=mail',
  exec: 'scene=sandbox&shot=exec&foe=fullplate&loadout=duelist',
  'exec-decap': 'scene=sandbox&shot=exec&foe=duelist&loadout=brute&at=0.6',
  duelo: 'scene=duel&shot=duelo&loadout=duelist&foe=fullplate&diff=campeao&seed=10&min=4',
  castelo: 'shot=castelo&seed=2',
  'castelo-raio': 'shot=castelo&flash=0.9&oy=2.6&op=0.12&od=9&oh=1.8',
  menu: 'shot=menu',
  'menu-opcoes': 'shot=menu&panel=options',
  'menu-br': 'shot=menu&panel=br',
  pausa: 'scene=duel&shot=duelo&loadout=duelist&foe=mail&diff=campeao&seed=2&min=3&pause',
  // cavalo montado visto de lado: pelagem (look 0..15) e andadura (gait 0 parado, 1 passo, 2 trote, 3 galope)
  cavalo: 'shot=cavalo&look=1&gait=0&seed=2',
  'cavalo-galope': 'shot=cavalo&look=5&gait=3&seed=2',
  'cavalo-pampa': 'shot=cavalo&look=7&gait=1&seed=2&dy=0.6',
  // revisão visual: andaduras de lado e de 3/4, cavaleiro de perto, golpe montado
  'cav-parado-lado': 'shot=cavalo&look=1&gait=0&seed=2&od=3.6',
  'cav-parado-34': 'shot=cavalo&look=10&gait=0&seed=2&dy=-0.7&od=3.8',
  'cav-cabeca': 'shot=cavalo&look=10&gait=0&seed=2&dy=-0.4&od=1.5&oh=0.35&fw=1.0',
  'cav-cabeca-lado': 'shot=cavalo&look=5&gait=0&seed=2&dy=0&od=1.4&oh=0.4&fw=1.0',
  'cav-cabeca-branco': 'shot=cavalo&look=5&gait=0&seed=2&dy=-0.4&od=1.5&oh=0.35&fw=1.0',
  'cav-trote-lado': 'shot=cavalo&look=5&gait=2&seed=2&od=3.6',
  'cav-trote-34': 'shot=cavalo&look=7&gait=2&seed=2&dy=-0.7&od=3.8',
  'cav-galope-lado': 'shot=cavalo&look=5&gait=3&seed=2&od=3.8',
  'cav-galope-34': 'shot=cavalo&look=3&gait=3&seed=2&dy=-0.7&od=4.0&at=3.3',
  'cav-cavaleiro': 'shot=cavalo&look=8&gait=1&seed=2&dy=0.35&od=2.6&oh=0.25',
  // juntas de perto: gibão, malha e placa (oy de frente/3-4), golpe com braço e joelho dobrados
  'junta-gibao': 'scene=sandbox&shot=lineup&ox=-4.375&oh=1.0&od=1.8&oy=0.6&op=0.05',
  'junta-malha': 'scene=sandbox&shot=lineup&ox=-3.125&oh=1.0&od=1.8&oy=0.6&op=0.05',
  'junta-placa': 'scene=sandbox&shot=lineup&ox=-0.625&oh=1.0&od=1.8&oy=0.6&op=0.05',
  'junta-golpe': 'scene=sandbox&shot=impact&foe=duelist',
  // chapéu de ferro (Bruto e Arqueiro) de perto e de 3/4, e o Besteiro visto na luta
  'chapeu-ferro': 'scene=sandbox&shot=lineup&ox=-1.25&oh=1.5&od=1.5&oy=0.7&op=0.12',
  'chapeu-ferro-arqueiro': 'scene=sandbox&shot=lineup&ox=3.75&oh=1.5&od=1.6&oy=-0.5&op=0.05',
  'chapeu-duelo': 'scene=duel&shot=duelo&loadout=duelist&foe=brute&diff=campeao&seed=3&min=1&at=2&cam=orbit&oy=2.6&od=2.4',
  // liça a cavalo como o jogador entra (sem shot: o jogo roda): o boneco à frente com a marca, o painel do que fazer
  lica: 'scene=sandbox&mounted&seed=2',
  'cav-hud': 'shot=cavalo&look=0&gait=3&seed=2&play&at=5&atk=1.2',
  'cav-golpe': 'shot=cavalo&look=2&gait=2&seed=2&dy=-0.6&od=3.6&oh=0.2&atk=0.5',
  'duelo-lanca': 'scene=duel&shot=duelo&loadout=spearman&foe=fullplate&diff=campeao&seed=2&min=4',
  'duelo-machado': 'scene=duel&shot=duelo&loadout=axeman&foe=mail&diff=campeao&seed=8&min=4',
  'duelo-maca': 'scene=duel&shot=duelo&loadout=maceman&foe=fullplate&diff=campeao&seed=2&min=4',
  // arqueiro: tensionando o arco contra a malha, a flecha que entra, e o duelista caçando um arqueiro
  'arco-tenso': 'scene=duel&shot=duelo&loadout=archer&foe=mail&diff=campeao&seed=10&min=3&stop=draw',
  'arco-acerto': 'scene=duel&shot=duelo&loadout=archer&foe=gambeson&diff=campeao&seed=3&min=2',
  'arco-perto-lado': 'scene=duel&shot=duelo&loadout=archer&foe=mail&diff=campeao&seed=10&min=3&stop=draw&cam=orbit&oy=1.57&od=2.2',
  'arco-perto-frente': 'scene=duel&shot=duelo&loadout=archer&foe=mail&diff=campeao&seed=10&min=3&stop=draw&cam=orbit&oy=2.6&od=2.4',
  // besteiro: mirando no ombro (de lado e de frente) e girando a manivela
  'besta-mira': 'scene=duel&shot=duelo&loadout=crossbowman&foe=mail&diff=campeao&seed=3&min=0.2&stop=draw',
  'besta-mira-lado': 'scene=duel&shot=duelo&loadout=crossbowman&foe=mail&diff=campeao&seed=3&min=0.2&stop=draw&cam=orbit&oy=1.57&od=2.2',
  'besta-recarga': 'scene=duel&shot=duelo&loadout=crossbowman&foe=mail&diff=campeao&seed=3&min=2&stop=reload&cam=orbit&oy=2.2&od=2.4',
  'besta-br': 'shot=br&seed=7&at=150&zs=0.3',
  'mago-conjura': 'scene=duel&shot=duelo&loadout=sorcerer&foe=mail&diff=campeao&seed=3&min=2&stop=draw&cam=orbit&oy=2.4&od=2.6',
  'mago-menu': 'shot=menu&panel=duel&loadout=sorcerer',
  // a brasa do feiticeiro vindo na sua direção (do ombro de quem leva), a ~6 m
  'mago-brasa': 'scene=duel&shot=duelo&loadout=duelist&foe=sorcerer&diff=campeao&seed=3&min=1&stop=ember&ed=6',
  'mago-brasa-lado': 'scene=duel&shot=duelo&loadout=duelist&foe=sorcerer&diff=campeao&seed=3&min=1&stop=ember&ed=5&cam=orbit&oy=1.9&od=9&op=0.08',
  'adaga-perto': 'scene=duel&shot=duelo&loadout=gambeson&foe=mail&diff=campeao&seed=3&min=2&cam=orbit&oy=2.2&od=1.8',
  'besta-menu': 'shot=menu&panel=duel&loadout=crossbowman',
  'mago-frente': 'scene=duel&shot=duelo&loadout=sorcerer&foe=mail&diff=campeao&seed=3&min=2&cam=orbit&oy=3.0&od=2.2',
  // à distância, do ombro de quem atira (alvo parado no campo): régua de queda tensionando a 45 m, a flecha e o virote
  // a caminho a 30 m, a brasa a 40 m e o sopro em que ela se desfaz no fim do alcance (alvo a 62 m)
  'alcance-arco': 'scene=sandbox&shot=alcance&loadout=archer&foe=mail&ai=idle&dist=45',
  'alcance-arco-voo': 'scene=sandbox&shot=alcance&loadout=archer&foe=mail&ai=idle&dist=45&lift=0.7&fly=30',
  'alcance-arco-lado': 'scene=sandbox&shot=alcance&loadout=archer&foe=mail&ai=idle&dist=45&lift=0.7&fly=25&cam=orbit&od=5',
  'alcance-besta': 'scene=sandbox&shot=alcance&loadout=crossbowman&foe=mail&ai=idle&dist=45',
  // dica de antecipação: arco tensionado num alvo andando de lado a 25 m; besta num que corre; brasa
  'mira-anda': 'scene=sandbox&shot=alcance&loadout=archer&foe=mail&ai=idle&dist=25&walk=1&pitch=0.1',
  'mira-corre-besta': 'scene=sandbox&shot=alcance&loadout=crossbowman&foe=mail&ai=idle&dist=25&walk=2&pitch=0.1',
  'mira-corre-brasa': 'scene=sandbox&shot=alcance&loadout=sorcerer&foe=mail&ai=idle&dist=30&walk=2&pitch=0.1',
  'alcance-brasa': 'scene=sandbox&shot=alcance&loadout=sorcerer&foe=mail&ai=idle&dist=50&fly=40',
  'alcance-brasa-lado': 'scene=sandbox&shot=alcance&loadout=sorcerer&foe=mail&ai=idle&dist=50&fly=40&cam=orbit&od=7',
  'alcance-brasa-fim': 'scene=sandbox&shot=alcance&loadout=sorcerer&foe=mail&ai=idle&dist=62&puff',
  'alcance-brasa-fim-lado': 'scene=sandbox&shot=alcance&loadout=sorcerer&foe=mail&ai=idle&dist=62&puff&cam=orbit&od=8',
  'arco-contra': 'scene=duel&shot=duelo&loadout=duelist&foe=archer&diff=campeao&seed=3&min=9&at=9',
  'menu-duelo': 'shot=menu&panel=duel',
  // defesa: aviso do golpe (anel do tempo do parry) e o instante de um aparo perfeito
  aviso: 'scene=duel&shot=aviso&loadout=duelist&foe=mail&diff=campeao&seed=5',
  aparo: 'scene=duel&shot=aparo&loadout=duelist&foe=fullplate&diff=campeao&seed=3',
  // agarrão: segurando pelo colarinho (painel de técnicas) e um instante depois da derrubada
  agarrao: 'scene=duel&shot=agarrao&loadout=duelist&foe=fullplate&diff=campeao&seed=5',
  derrubada: 'scene=duel&shot=derrubada&loadout=duelist&foe=fullplate&diff=campeao&seed=2',
  // treino guiado: painel da lição de aparo com o golpe do boneco chegando
  treino: 'shot=treino&lesson=aparo',
  torneio: 'scene=duel&shot=torneio&champion=juiz&loadout=duelist&seed=3',
  // batalha em times 6×6 na esplanada, as linhas já se encontrando
  times: 'scene=team&shot=times&size=6&loadout=fullplate&seed=4',
  // cada classe correndo de lado (gait 3 = correndo, 2 = trote): armas na mão, saia/manto entre as pernas
  'corre-duelist': 'scene=sandbox&shot=corre&loadout=duelist&gait=3',
  'corre-fullplate': 'scene=sandbox&shot=corre&loadout=fullplate&gait=3',
  'corre-mail': 'scene=sandbox&shot=corre&loadout=mail&gait=3',
  'corre-brute': 'scene=sandbox&shot=corre&loadout=brute&gait=3',
  'corre-axeman': 'scene=sandbox&shot=corre&loadout=axeman&gait=3',
  'corre-maceman': 'scene=sandbox&shot=corre&loadout=maceman&gait=3',
  'corre-spearman': 'scene=sandbox&shot=corre&loadout=spearman&gait=3',
  'corre-archer': 'scene=sandbox&shot=corre&loadout=archer&gait=3',
  'corre-crossbowman': 'scene=sandbox&shot=corre&loadout=crossbowman&gait=3',
  'corre-sorcerer': 'scene=sandbox&shot=corre&loadout=sorcerer&gait=3',
  'corre-gambeson': 'scene=sandbox&shot=corre&loadout=gambeson&gait=3',
  'corre-sorcerer-frente': 'scene=sandbox&shot=corre&loadout=sorcerer&gait=3&oy=0.3&od=3',
  'corre-sorcerer-trote': 'scene=sandbox&shot=corre&loadout=sorcerer&gait=2&oy=1.2',
  // montado com cada arma: arco, besta, lança, cajado, montante (galope de lado)
  'montado-archer': 'shot=cavalo&loadout=archer&look=3&gait=3&seed=2&od=4.2',
  'montado-crossbowman': 'shot=cavalo&loadout=crossbowman&look=3&gait=3&seed=2&od=4.2',
  'montado-spearman': 'shot=cavalo&loadout=spearman&look=3&gait=3&seed=2&od=4.2',
  'montado-sorcerer': 'shot=cavalo&loadout=sorcerer&look=3&gait=3&seed=2&od=4.2',
  'montado-brute': 'shot=cavalo&loadout=brute&look=3&gait=3&seed=2&od=4.2',
  'montado-axeman': 'shot=cavalo&loadout=axeman&look=3&gait=3&seed=2&od=4.2',
  'montado-sorcerer-34': 'shot=cavalo&loadout=sorcerer&look=6&gait=2&seed=2&dy=-0.7&od=3.6',
  'montado-spearman-perna': 'shot=cavalo&loadout=spearman&look=3&gait=0&seed=2&od=2.8&oh=-0.3',
  // câmera de cinema (replay/execução) atrás do muro do pátio: com clear ela fica do lado de dentro
  'cine-muro': 'scene=duel&shot=duelo&loadout=duelist&foe=mail&diff=campeao&seed=2&min=4&cam=orbit&od=30&op=0.15&clear',
  // HUD do BR em 1280×720 com você vivo, no meio dos outros
  'hud-br': 'shot=br&seed=4&at=70',
  // armeiros do BR de perto: armas de ponta para baixo (lança, besta, montante)
  'armeiro-0': 'shot=br&seed=4&at=0.5&rack=0&view=wall',
  'armeiro-1': 'shot=br&seed=4&at=0.5&rack=1&view=wall',
  'armeiro-lanca': 'shot=br&seed=1&at=0.5&rack=0&view=wall',
  // escalar: a dica no painel e na mira (câmera do jogo), uma carroça do vale no meio da subida, na borda e em cima, a do pátio, a cerca do vale
  'escalar-dica': 'scene=sandbox&shot=escalar&cam=jogo&loadout=duelist',
  'escalar-sobe': 'scene=sandbox&shot=escalar&map=valley&loadout=fullplate&at=0.45&oy=1.57&od=3.2',
  'escalar-borda': 'scene=sandbox&shot=escalar&map=valley&loadout=fullplate&at=0.8&oy=1.57&od=3.2',
  'escalar-em-cima': 'scene=sandbox&shot=escalar&map=valley&loadout=fullplate&at=1.8&oh=0.4&oy=1.2&od=3.6',
  'escalar-patio': 'scene=sandbox&shot=escalar&loadout=fullplate&at=0.6&oy=-1.3',
  'escalar-cerca': 'scene=sandbox&shot=escalar&map=valley&alvo=fence&loadout=mail&at=0.45&od=3.6',
  // F5: o vale
  vale: 'scene=vale&shot=vale&ox=105&oz=-14&oh=0&oy=-0.6&op=0.16&od=165&wx=0.25&fixo',
  'vila-chamas': 'scene=vale&shot=vale&ox=145&oz=-22&oh=1&oy=2.2&op=0.16&od=30&wx=0.55',
  floresta: 'scene=vale&shot=vale&ox=-160&oz=20&oh=1.5&oy=1&op=0.08&od=10&wx=0.2&fixo',
  // árvores de perto (abeto, pinheiro, morta) e a floresta de longe (malha simples)
  'arvore-abeto': 'scene=vale&shot=vale&ox=-151.1&oz=18&oh=5.5&oy=0.4&op=0.05&od=15&wx=0.2&fixo',
  'arvore-pinheiro': 'scene=vale&shot=vale&ox=-204.3&oz=76.1&oh=6&oy=2.75&op=0.05&od=15&wx=0.2&fixo',
  'arvore-morta': 'scene=vale&shot=vale&ox=-167.7&oz=22.6&oh=4&oy=2.2&op=0.08&od=10&wx=0.2&fixo',
  'floresta-longe': 'scene=vale&shot=vale&ox=-160&oz=20&oh=8&oy=-0.9&op=0.1&od=140&wx=0.2&fixo',
  // de longe: a igreja inteira (ou nada) e as cercas dos campos sólidas, sem tracejado (corte por distância)
  'longe-igreja': 'scene=vale&shot=vale&ox=149&oz=-14&oh=8&oy=2.1&op=0.03&od=140&wx=0.2',
  'longe-cercas': 'scene=vale&shot=vale&ox=92&oz=-150&oh=1.5&oy=3.4&op=0.06&od=110&wx=0.2',
  'castelo-ruinas': 'scene=vale&shot=vale&ox=0&oz=140&oh=2&oy=3.3&op=0.2&od=34&wx=0.85',
  // o rio de perto (reflexo, leito com luz ondulante, espuma na margem), de dia e à noite, e a borda do vale na sombra da serra
  rio: 'scene=vale&shot=vale&ox=60&oz=-66&oh=0.9&oy=4&op=0.1&od=8&wx=0.25&fixo',
  'rio-noite': 'scene=vale&shot=vale&ox=60&oz=-66&oh=0.9&oy=4&op=0.1&od=8&wx=0.85&fixo',
  borda: 'scene=vale&shot=vale&ox=0&oz=-255&oh=1.7&oy=3.14&op=0.1&od=4&wx=0.2',
  // F6: battle royale
  br: 'shot=br&seed=4&at=150',
  'br-muralha': 'shot=br&seed=4&at=200&view=wall',
  // aviso da muralha: você dentro do fogo e, no avanço, perto da borda fora da próxima zona
  'br-fogo': 'shot=br&seed=4&at=38&zs=0.2&fogo=8',
  'br-fogo-perto': 'shot=br&seed=4&at=38&zs=0.2&fogo=-12',
  // painel de saque aberto num baú (bolsa, chão, comparação) em 1280×720 e na janela pequena; itens largados de perto
  'saque-painel': 'shot=br&seed=4&at=6&inv=0',
  // revisão visual do mapa (barril, carroça e caixa de perto; casa do BR com a porta marcada)
  'barril-br': 'shot=br&seed=4&at=0.5&rack=0&kind=barrel&oy=0.9&op=0.25&od=3.2',
  // casa do BR de fora (batente e tocha na porta) e as montanhas da borda vistas do vale
  'casa-br': 'shot=br&seed=4&at=0.5&rack=0&kind=house&oy=3.14&op=0.15&od=13',
  'casa-br-lado': 'shot=br&seed=4&at=0.5&rack=0&kind=house&oy=0.3&op=0.15&od=13',
  'barril-br-luz': 'shot=br&seed=4&at=0.5&rack=0&kind=barrel&oy=3.9&op=0.25&od=3.2',
  'carroca-br': 'shot=br&seed=4&at=0.5&rack=0&kind=cart&oy=0.9&op=0.25&od=4.5',
  'saque-painel-pequeno': 'shot=br&seed=4&at=6&inv=0&vw=1024&vh=576',
  // tudo vestido e a bolsa cheia (os ícones de cada vaga), na janela pequena
  'saque-cheio-pequeno': 'shot=br&seed=4&at=6&inv=0&cheio&vw=1024&vh=576',
  'saque-chao': 'shot=br&seed=4&at=6&chao=1&oy=1.6&op=0.45&od=2.0',
  // bebendo o elixir (H): o frasco na mão esquerda, na boca
  'elixir-beber': 'shot=br&seed=4&at=6&chao=1&beber=0.7',
  // tela de resultado do BR no fim (morto, outro venceu), na janela pequena: nada do HUD do vale por baixo
  'br-resultado-540': 'shot=br&seed=4&at=38&zs=0.2&result=dead&vp=960x540',
  'br-vitoria-540': 'shot=br&seed=4&at=900&zs=0.25&result&vp=960x540',
};

mkdirSync('shots', { recursive: true });
const s = await startSession({ headed });
let failed = 0;
try {
  for (const [name, q] of Object.entries(SCENES)) {
    if (only && !only.split(',').some((o) => name.includes(o))) continue; // vários: a,b,c
    for (const preset of presets) {
      const t0 = Date.now();
      // tamanho da janela (padrão 1280×720): vw/vh na query, ou vp=LxA (ex.: 960x540, a tela pequena)
      const qs = new URLSearchParams(q), vp = /(?:^|&)vp=(\d+)x(\d+)/.exec(q);
      const size = qs.has('vw') ? { width: Number(qs.get('vw')), height: Number(qs.get('vh') ?? 720) } : vp ? { width: Number(vp[1]), height: Number(vp[2]) } : undefined;
      // ?fixo: o print mostra o preset como ele é (a nuvem é lenta e o ajuste automático derrubaria a imagem)
      const { page, errors } = await openGame(s, `${q}&fixo&preset=${preset}&backend=${backend}`, size);
      try {
        await waitReady(page, 240_000);
        const file = `shots/${name}-${preset}.jpg`;
        await page.screenshot({ path: file, type: 'jpeg', quality: 82, timeout: 120_000 }); // máquina carregada: o SwiftShader demora a entregar o quadro
        const bad = errors.filter((e) => !/popErrorScope/.test(e));
        console.log(`${file}  ${((Date.now() - t0) / 1000).toFixed(1)} s  ${bad.length ? 'ERROS: ' + bad.join(' | ') : 'sem erros'}`);
        if (bad.length) failed++;
      } catch (e) {
        failed++;
        console.error(`falhou ${name}/${preset}:`, String(e).slice(0, 400));
      }
      await page.context().close();
    }
  }
} finally { await s.close(); }
process.exit(failed ? 1 : 0);
