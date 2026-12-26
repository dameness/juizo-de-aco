# Diário

## F0 Fundação
- Projeto Vite + TypeScript strict (TS 7), three r187 (`three/webgpu`, TSL), Jolt 1.1.2 (WASM), vitest.
- `src/sim/`: passo fixo de 60 Hz, `Sim` com seed, `PhysicsWorld` (camadas, filtro de grupo por cavaleiro, raycast),
  `InputFrame` com bitmask de botões, matemática própria (V3/Q4), PRNG sfc32, ruído (gradiente, fbm, Worley).
- Render: `WebGPURenderer` (WebGPU ou WebGL2), pipeline TSL por preset (GTAO, SSR, TRAA, bloom, motion blur, DOF, LUT,
  vinheta, grão, FXAA), CSM nas cascatas, céu com nuvens, névoa, tochas com luz real só nas N mais próximas.
- Presets Baixo→Ultra, autoajuste na 1ª execução (mede 10 s, sobe se sobrar), resolução dinâmica, F3.
- Scripts: `shots`, `bench`, `video`, `assets`, `assets:fetch`, gerador de texturas.
- Testes: sim sem three.js; Jolt carrega no Node; mesmo seed → mesmo estado.
- Bench nuvem (SwiftShader, 1280×720): Baixo ~85 ms/quadro — só referência de regressão.

## F1 Cavaleiro
- `Knight` (`src/sim/knight/knight.ts`): cápsula CharacterVirtual (pés na origem, sobe degrau de 38 cm, gruda no chão),
  ragdoll ativo de 17 corpos, pose fantasma do `animator` (passada com fases de apoio/balanço, IK de pernas e braços a
  partir da pose da espada no referencial do peito, cambalhota, levantar de costas/de bruços, rastejar).
  Estados: em pé, cambalhota, caído, levantando, rastejando, morto. Vigor, equilíbrio, sangramento, peso da armadura.
- Equipamento por peça (`data/armor.json`, `data/weapons.json`, `data/loadouts.json`): 5 cargas de teste
  (gibão, malha, duelista, placa completa, bruto com montante). Massa da armadura entra por osso no ragdoll.
- Visual procedural: elmos (capelo, chapéu de ferro, bacinete de focinho, armete), loriga com tabardo, brigantina
  rebitada, couraça/gótica com fraldão e escarcelas, espaldares, cotoveleiras, joelheiras, grevas, manoplas; espadas
  por tipo (lâmina losangular, guarda, cabo de couro, pomo). Skinning rígido, 1 draw por material.
- Jogador: WASD + mouse (pointer lock), Shift corre, Espaço rola, Tab/botão do meio trava alvo. Câmera no ombro.
- Testes (`tests/cavaleiro.test.ts`): parado 10 s (5 cargas, erro máx < 12 cm, cabeça 1,40–1,65 m); cambalhota termina
  em pé (5 cargas × 4 direções); cai de frente e de costas e levanta; anda e corre sem tropeçar.
- Custo da sim: ~0,27 ms por cavaleiro por passo (Node, 1 núcleo). 16 cavaleiros ≈ 4,5 ms/passo → LOD de física na F6.
- Prints: `shots/lineup-*.jpg` (as 5 cargas), `shots/sandbox-*.jpg`. Vídeo de conferência: `videos/f1demo` (local).
- Bench nuvem: a cena `bench` agora tem 16 cavaleiros com ragdoll (antes só caixas) → nova linha de base, não regressão.
  Baixo 167 ms p50 em SwiftShader (CPU); 277 mil triângulos, 316 draw calls com sombra. A medir no PC do dono.

## F2 Combate
- `src/sim/combat/`: `damage.ts` (função pura de dano), `moves.ts` (7 cortes por chaves armado→impacto→fim, estocada,
  guardas, mordschlag), `combat.ts` (máquina de estados por cavaleiro: armado/golpe/recuo, carga segurando o botão,
  combo no recuo, finta, empunhaduras, chute, guarda pela ameaça, parry, hitstop), `hits.ts` (lâmina × corpo,
  lâmina × lâmina, chute; aplica dano, sangramento, peças, amassados, atordoamento, cambaleio, desarme, decepar, morte).
- Controles: botão esquerdo corta (altura pela inclinação da câmera, lado pelo A/D ou alternando; segurar carrega até
  ×1,45), R estoca, botão direito guarda (no tempo = parry), Q chuta, F troca a empunhadura.
- Arma solta no chão (desarme) é um corpo físico com a malha da espada. Mão decepada leva a espada junto.
- Boneco de treino (`src/sim/ai/dummy.ts`): `ai=idle|guard|attack|duel` na URL. O bot de verdade vem na F4.
- Testes: `tests/dano.test.ts` (12, tabela), `tests/combate.test.ts` (7: corte fere sem armadura e resvala na placa com
  faísca; estocada a 1,6 m; chute empurra; guarda segurada bloqueia ≥ 6 de 8 cortes; parry ≥ 3 de 4; montante fere
  perna sem armadura; determinismo com golpes).
- Prints: `shots/impact-*.jpg` (choque de lâminas com faíscas), `shots/impact-gambeson-*.jpg` (corte no gibão, sangue).
  Vídeo de conferência: `videos/f2side` (cortes, estocada, chute, mordschlag contra o boneco).
- Corrigido: quadro preto a cada ~2 s com resolução dinâmica (aparecia também no vídeo da F1).
- Para a F3/F4: gore de verdade (cotos, poças, decalques), execuções; IA de duelo; afinar distâncias de guarda
  (a 1,6 m as lâminas de repouso se tocam).

## F3 Brutalidade
- `src/sim/combat/execution.ts`: execuções (E perto de inimigo caído, rastejando ou atordoado): adaga no visor/axila ou
  decapitação com o montante; coreografia no referencial de yaw (`anim.swordInYaw`), agachamento e inclinação.
- `Knight`: `execBy` (vítima presa), gemidos e respiração ofegante, `die(..., voz)`. Boneco executa quem está no chão.
- `src/render/gore.ts`: gotas instanciadas que viram decalques no chão e nas paredes, névoa, jato pulsante nos cotos
  (1,25 Hz, enfraquece; para ~1,6 s depois da morte), pescoço jorrando, gotejamento das feridas, poças, chuva lavando,
  respingo na tela. `fx.ts` ficou só com faíscas e clarão.
- `src/render/knight/view.ts`: cotos (carne + osso) nos dois lados de cada corte. `src/render/cinecam.ts`: câmera da execução.
- `src/audio/`: `dsp.ts` (biquad, modos amortecidos, WAV), `voice.ts` (9 categorias × 4 atores), `sfx.ts` (25 sons:
  aço/aço, parry, resvalo, amassado, carne, estocada, osso, malha, decapitação, zunido, passos em lama/pedra/madeira,
  queda, chute, cambalhota, arma caindo, fogo, chuva, vento, trovão, corvo, sino), `engine.ts` (HRTF, reverb por área,
  abafamento do elmo, prioridade de vozes, zumbido, ambiente, samples do manifest).
- Testes: `tests/brutalidade.test.ts` (adaga no visor < 2 s e volta à espada; montante decapita; atordoado em pé pela axila
  e alerta não; sem perna rasteja, geme e sangra até morrer) e `tests/audio.test.ts` (todos os sons finitos, audíveis,
  sem clipar; tomadas diferem). 32 testes verdes.
- Prints: `shots/gore-*`, `shots/exec-*` (adaga no visor), `shots/exec-decap-*` (montante). Vídeo: `videos/f3` (local).
- Bench nuvem sem regressão: Baixo p50 166,7 ms (antes 166,6), Médio 233 ms.
- Para depois: ligar `gore.rain`/`audio.rain` ao clima (F4); animação de rastejar ainda simples; DOF só no Ultra;
  vozes sintetizadas são placeholder — com os gritos do freesound fica muito melhor.

## F4 Duelo 1x1 (v0.1-duelo)
- `src/sim/ai/duelist.ts`: bot de duelo (`DuelBot`) dirigido por `InputFrame` como o jogador. Percebe o adversário com
  atraso (anel de fotos), estima o valor de cada técnica pela armadura da região e pelas frestas, alterna observar e
  pressionar, apara no tempo, bloqueia, recua, rola, finta, chuta, pune o golpe que errou, enfaixa longe do inimigo e
  executa quem cai. Quatro dificuldades (Escudeiro, Cavaleiro, Campeão, Carrasco) mudam reação e erro.
- `src/sim/world/arenas.ts`: `courtyardWorld()` (pátio do castelo). `src/sim/world/weather.ts`: noite, chuva, vento e
  raios na sim (seed). Combate: enfaixar (B), fenda do visor só para ponta, crítico da garganta 58, acertos do passo
  aplicados juntos, mordschlag refeito, estocada centrada, guarda de estocada na linha central, feridas por região
  (`knight.wounds`) para o HUD.
- `src/game/match.ts`: partida (sim + quem dirige cada cavaleiro + estatísticas + resultado). `src/main.ts` reescrito:
  menu (padrão sem parâmetros), duelo, campo de treino, bench, prints e demos; cada partida cria e descarta as vistas.
- `src/ui/menu.ts` (Duelo: armadura, adversário, dificuldade; Campo de treino; Opções: gráficos, volume, sensibilidade,
  inverter Y; Controles), `src/ui/hud.ts` (silhueta por região, vida, vigor, sangramento, bandagens, arma, adversário,
  marcador da trava, indicador de altura do golpe, avisos, fim com revanche, pausa), `src/ui/style.css`, fontes OFL.
- Render: `rain.ts` (chuva e respingos na GPU), `fire.ts` (fogo na GPU), luz falsa das tochas sem luz real, braseiros,
  tochas com suporte, ameias, janelas acesas, estandartes, porta da menagem; câmera travada que enquadra os dois;
  raios (clarão duplo) e trovão atrasado; molhado ligado à chuva; efeitos transparentes sem escrever nos alvos extras.
- `scripts/duelos.ts` (`npm run duelos -- --n=100`): duelos bot×bot em paralelo (worker threads), resumo e JSON.
- Testes: `tests/duelos.test.ts` (100 duelos: sem NaN, média 20–90 s, vitórias dos dois lados, frestas e aparos),
  `tests/ia.test.ts` (dificuldade ordena, estoca contra placa e corta contra gibão, Carrasco apara mais).
- Prints novos: `duelo-*` (HUD, golpe no visor), `castelo-*`, `castelo-raio-*`, `menu-*`, `menu-duelo-*`.
- 100 duelos (`npm run duelos -- --n=100`): média 34,1 s, A 55 × B 44 (1 sem vencedor), 0 NaN; causas: sangramento 48,
  estocada no tronco 13, execução 9, estocada na cabeça 9, garganta 6, virilha 5, corte na cabeça 4, decapitação 2.
- Bench nuvem (SwiftShader, só regressão): sandbox Baixo p50 166,7 ms (igual), Médio 250 (+7%, p95 +6%), Alto 400,
  Ultra 933. Pátio (`--map=courtyard`, nova linha de base): Baixo 200 ms, Ultra 1050 ms. No PC: `npm run bench --
  --headed --map=courtyard`.
- 36 testes verdes. Console sem erros em todos os prints.
- Para depois: luz falsa das tochas no Baixo ainda parece mancha; vozes e passos do bot no menu poderiam ser mais
  baixos; animação de enfaixar é só pose.

## F5 Mundo
- `src/render/terrain.ts`: terreno do vale em chunks de 32 células com 4 LODs, saias, streaming (3 chunks/quadro) e
  descarte do LOD fino distante; material TSL com splat por altura (lama, grama morta, pedra, cinza), variação macro,
  molhado e poças; `heightTexture` para a grama.
- `src/render/vegetation.ts`: pinheiro, abeto e árvore morta procedurais (perto/longe), instanciados com corte por
  frustum/distância e balanço do vento; grama morta posicionada na GPU perto da câmera (densidade pelo splat).
- `src/render/water.ts`: rio (fita escura, normal animada, chuva). `fx.ts`: respingo ao pisar na água.
- `src/render/worldview.ts` reescrito: estáticos fundidos por material/tom/sombra/célula de 128 m e cortados pela
  distância; formas por tag (cerca, barril, carroça, casa de enxaimel, telhado, caibros carbonizados, forca,
  campanário); ameias, tochas e janelas orientadas pela parede (`facing`).
- `src/render/fire.ts`: fogo das casas pelo tamanho da luz, `Smoke` (fumaça na GPU). Ambiente `dusk-night` no
  `SimWeather` (progresso 0..1: entardecer → noite com chuva/raios; a zona da F6 dirige pelo `setProgress`).
- `src/sim/world/surface.ts`: superfície sob o pé (estático, água, splat) → passos e som por superfície (`stepWater`).
  `src/audio/engine.ts`: reverb pela menor área que contém o ouvinte.
- Jolt: heightfield com blocos de 2 células (erro < 5 cm). `src/game/match.ts`: `map=valley`, modo `explore`,
  bench no vale (16 cavaleiros na praça da vila). `src/main.ts`: `scene=vale` (câmera livre WASD), caminho de câmera
  do bench (vila → campos → floresta → castelo), névoa e mapa de ambiente seguindo o clima, `wx=0..1` na URL fixa o
  progresso do clima.
- Testes: `tests/mundo.test.ts` (vale determinístico pela seed; chão do Jolt = `heightAt` < 5 cm; cavaleiro de placa
  anda e rola no declive sem afundar; 16 spawns em chão válido; superfície água/pedra/madeira). 41 testes verdes.
- Prints novos: `vale-*` (visão geral), `vila-chamas-*`, `floresta-*`, `castelo-ruinas-*`.
- Bench nuvem do vale (`--map=valley`, nova linha de base, 16 cavaleiros na vila): Baixo p50 283 ms / p95 383 ms,
  Ultra p50 1383 / p95 1583 (SwiftShader: só regressão). O timeout do bench headless subiu para 25 min.

## F6 Battle royale
- `src/sim/br/zone.ts`: muralha em 6 etapas (espera/avanço), centros sorteados que andam para o fim perto do castelo,
  dano por etapa, avisos. `src/sim/br/loot.ts`: recipientes, sorteio pela tabela `data/loot.json` (bandagens, peças,
  espadas, qualidade), o que pegar (`planTake`), valor do saque, tempo de revistar, itens de cadáver.
- `src/sim/br/br.ts` (`BattleRoyale`): começo (gibão, adaga, 1 bandagem), fogo (dano, grito, abate para quem feriu
  por último), colocação e abates pelos eventos de morte, cadáveres viram recipientes, fim com um de pé; E revista o
  mais perto (recipiente, cadáver, arma no chão), o saque leva tempo e o golpe interrompe; troca de armadura e armas.
- Vale: baús nas casas e na igreja, armeiros, baús e o tesouro da torre no castelo, carroças e barris da vila,
  10 acampamentos com fogueira e baú, cercados com portão (pátio, igreja) para a IA, centro final da zona.
- `src/sim/knight/lod.ts` (`PhysLod`): ragdolls completos só para quem precisa (caído, mutilado, morrendo) + os ~4 mais
  importantes perto do foco; os outros andam de cápsula com a pose animada como colisor dos golpes; criação e
  remoção sem pulo; cadáveres congelam. `hits.ts` não exige mais ragdoll. `Knight.teleport`, `freeze`,
  `onArmorChanged` (peso, ragdoll), `selectWeapon` (1/2/3), `dropActive` (G).
- `src/sim/world/obstacles.ts` (grade de estáticos e troncos) e `src/sim/ai/brbot.ts` (`BrBot`): IA por utilidade
  (saquear, zona, caçar, fugir, lutar, enfaixar, vagar) usando o `DuelBot` para lutar; desvia de obstáculos, entra por
  portões, se desempaca.
- `src/game/match.ts`: modo `br` (16 na borda, nomes e dificuldades sorteados, espectar quem te matou ou o líder,
  piloto automático de BR). Menu: Battle royale (dificuldade dos outros, Entrar no vale). `scene=br` na URL.
- Render: `zonefx.ts` (muralha: chamas em shader numa cortina que segue o chão, fumaça, brasas, luz; chamas nos
  corpos que queimam), chão de fora vira cinza com brasas na borda, árvores carbonizam, grama some; `lootview.ts`
  (baús com tampa que abre, armeiros com as espadas que restam); toras nos acampamentos.
- `src/ui/brhud.ts`: de pé/abates, muralha (tempo, seta e metros até a zona), mapa com anéis e mortes, o que E faz,
  barra do saque, cinto 1/2/3, coletas, abates no canto, anúncios, espectador, resultado (colocação, abates, tempo
  vivo, quem te matou e como, onde você acertou). Áudio: rugido da muralha, sino nos avisos, tampa rangendo (`creak`).
- Teste `tests/br.test.ts`: BR headless de 16 bots (seed 3) termina com 1 vencedor antes de 15 min de jogo, sem NaN,
  colocações 1..16, > 5 abates, > 10 saques, ≤ 12 ragdolls ativos, cadáveres congelados; saque (couraça troca a loriga,
  a loriga fica no baú, peso sobe); fogo mata com causa `fire`. 44 testes verdes.
- BR headless seed 1: vencedor aos 401 s de jogo, 29 s reais (~1,0–1,5 ms por passo com 16 cavaleiros), 23 saques
  e 57 itens, no máximo 4 ragdolls ativos fora os obrigatórios.
- Prints novos: `br-*` (do ombro, com HUD, espectando), `br-muralha-*` (a muralha de perto). `scripts/smoke-br.ts`:
  menu → BR → andar, E, 3 → morrer no fogo (zona rápida) → resultado, sem erros no console.
- Para depois: a base da muralha ainda clareia demais de perto; mapa do canto sem estradas; o bot às vezes empaca
  em cerca baixa; não há animação de abrir o baú (só agachar).

## Defesa: parry que se sente
- `src/sim/combat/combat.ts`: leitura do golpe vindo (`trackThreat`, `threatId/threatT`) sempre ativa; `covers(att)`;
  `impactEta()` (tempo até a lâmina chegar); `attackLine()` (altura/lado/estocada); `parried(perfect)`; contra-golpe
  (`riposte`, `ripPower`, `rip`: armado curto, sem carga, força maior; evento `riposte`).
- `src/sim/combat/hits.ts`: `defend()` (parry/perfeito/bloqueio, usado pelo choque físico e pela interceptação) e
  `intercept()` (a guarda que leu o golpe apanha a lâmina antes do corpo). `hit.riposte`, `parry.perfect`.
- `data/damage.json` `parry`: janela 0,3 s, perfeito 0,12 s, leitura 0,1 s, frente ±70°, tempos e forças da resposta.
- HUD: aviso de golpe (seta + anel do tempo) e clarão do aparo; "Aparo perfeito!", "Resposta!"; fim do duelo mostra
  aparos (perfeitos) e respostas. Opções: aviso completo / só direção / desligado. Controles explicam a resposta.
- Render/áudio: faíscas e luz maiores no aparo, anel de faíscas no perfeito, zoom curto e câmera lenta; som novo
  `parryPerfect` (pastas de samples `aparo` e `aparo-perfeito`).
- IA: aperta a guarda perto do contato estimado; os melhores buscam o perfeito.
- Testes novos em `tests/combate.test.ts`: estocada bloqueada em todas as alturas; parry normal e perfeito (corte e
  estocada); resposta sai 10 passos depois do aparo e entra com o atacante ainda aberto. 47 testes verdes.
- Prints novos: `aviso-*` (anel na janela do parry contra uma estocada alta), `aparo-*` (o instante de um perfeito).

## Agarrão
- `src/sim/combat/grapple.ts` (novo): `grabTarget` (mão esquerda: 1,3 m, cone de ~56°, em pé, livre), `grappleChance`
  (base da técnica + vigor, peso, equilíbrio, aberto ao ser pego, − luta), `breakAt` (apertos que soltam),
  `resolveHoldMove` (derrubar = `Knight.thrown`, desarmar = `dropWeapon`, pomo = golpe contundente na cabeça via
  `computeStrike`/`applyStrike` + atordoamento, empurrar = empurrão + cambaleio). Evento `grapple` com `ok`.
- `combat.ts`: atos `grab` (armado 0,28 s; erro = 0,45 s aberto), `hold` (espera a escolha até 1,5 s; técnica em
  `strike`, desfecho em `GRAP.at` do movimento), `held` (preso: só luta). `holdId`, `grapMove`, `struggle`,
  `grabOpened`, `grabL/grabAmt` (mão esquerda). `seize`, `freeFromHold`, `lostHold`, `releaseHold`, `holdPartner`.
  Finta, chute e combo não roubam os botões do agarrão; E executa logo depois da técnica.
- `knight.ts`: agarrados se encaram a 0,72 m (quem segura arrasta devagar), `canAct` falso agarrado, `thrown()` com
  impulso no ragdoll (ou guardado até o LOD criar o ragdoll), campo `team` (-1; para a batalha em times).
- `animator.ts`: `grabL/grabAmt` (IK da mão esquerda da empunhadura até o colarinho do outro).
- `hits.ts`: golpe que encosta no armado do agarrão o corta; dano > 2 solta quem segura/está preso; a lâmina de um
  agarrado encostada no outro não conta.
- IA (`duelist.ts`): técnica `agarrar` (contra guarda fechada ou inimigo aberto, peso ajuda), escolhe a técnica pela
  chance × valor, luta para se soltar (ritmo pela dificuldade), recua ao ver o agarrão vindo, executa depois do pomo.
- HUD: painel com as técnicas e a chance (segurando) ou barra de luta (preso), anel tracejado do agarrão vindo,
  avisos ("Derrubou!", "Pomo no rosto!", "Se soltou!"…), contagem no fim do duelo. Som, tremor e câmera lenta.
- `npm run duelos` mostra agarrões por duelo e o resultado de cada técnica.
- Duelos (100, Cavaleiro): 30,5 s em média (31,9 sem agarrão), 50 × 49, NaN 0, 0,84 agarrões por duelo (60%
  pegam), execuções 26% das mortes (13% sem agarrão). Escudeiro 28,9 s; Carrasco 35,2 s (recua mais: 63% pegam).
- Testes: `tests/agarrar.test.ts` (5). O teste da IA "o carrasco faz parry de cortes repetidos" ficou vermelho: com 3
  seeds a contagem era sorte (a técnica nova consome um número a mais do `Rng` do bot e muda as lutas). Em 24 seeds o
  aparo do Carrasco é o mesmo de antes do agarrão (24/152 = 16% contra 31/184 = 17%; Escudeiro ~2%). O teste agora mede
  a taxa de aparo sobre os cortes soltos em 8 seeds (> 4 aparos, > 8% e mais que o dobro do Escudeiro). 52 testes verdes.
- Duelos depois do fechamento (100, Cavaleiro): 30,1 s em média, 50 × 49, NaN 0, 0,65 agarrões por duelo (54% pegam),
  execuções 24% das mortes.
- Prints `agarrao` (segurando pelo colarinho, painel de técnicas) e `derrubada` (0,3 s depois de derrubar): o jogador
  vai no `src/game/grabpilot.ts` (anda até o outro, C, espera, esquerdo). Conferido em Node que as seeds 5 e 2 chegam lá
  (3,3 s segurando; derrubada aos 5,3 s). Esta sessão na nuvem não tinha Chromium (download de navegador bloqueado),
  então os prints e a conferência no browser ficam para `npm run shots -- agarrao` / `derrubada` no PC.

## Treino guiado
- `src/game/lessons.ts` (novo): `LESSONS` (9 lições com objetivo, teclas, conjuntos, distância, roteiro do boneco,
  contagem e dicas pelos `SimEvent`s) e `LessonRun` (andamento: contagem, concluída, dica recente).
- `Match`: modo `lesson` (pátio, os dois no meio, `Knight.training`); o boneco é dirigido pela lição.
- Sim: `Knight.training` (golpe e sangramento não matam nem decepam; a vida volta). Só o treino liga.
- UI: `src/ui/lessonhud.ts` (painel), menu Treino com a lista das lições e o Campo livre de antes; `main.ts` cena
  `lesson` (a próxima lição entra sozinha; a última volta ao menu).
- Teste `tests/treino.test.ts`: um aluno roteirizado completa as 9 lições (aparo pelo `impactEta`, perfeito a 0,09 s,
  resposta logo depois, estocada na virilha, chute a 0,9 m, F até o mordschlag, C e esquerdo, E no caído). 62 testes.
- Print `treino` (painel da lição de aparo com o golpe chegando). Como no agarrão, sem Chromium nesta sessão: o print
  fica para o PC.


## Replay da morte
- `src/render/replay.ts` (novo, sem three.js): `ReplayBuffer`, anel de quadros com 7 floats por osso, busca binária e
  interpolação (lerp na posição, nlerp no quaternion). Teste `tests/replay.test.ts` (janela, interpolação, reaproveita).
- `KnightVisual`: `poseTo`/`poseFrom` (copia/aplica os ossos desenhados); o fim de `sync` virou `finishPose` (tocos,
  espada) para o replay usar o mesmo caminho. `KnightsView.capture`/`pose`.
- `main.ts`: grava quem está perto do jogador vivo (e só vítima e matador depois da morte, até o replay começar),
  dispara na morte fora da execução, câmera em órbita, efeitos a 0,35×, Espaço pula. Sem nada gravado não há replay
  (a tela de fim não fica presa esperando).
- Sem Chromium nesta sessão de novo: conferir no PC morrendo num duelo (`?scene=duel&diff=campeao`).

## Torneio
- `data/tourney.json` (campeões e chances) e `src/game/tourney.ts` (estado puro: `newTourney`, `afterBout`,
  `parseTourney`). `DuelBot` aceita `style` fixo (`BotStyle`); `MatchCfg.champion` põe armadura, nome, dificuldade e
  estilo do campeão no adversário.
- UI: `src/ui/tourneyui.ts` (faixa de apresentação, escada do menu), menu → Torneio, `Hud.endTourney` (títulos e
  botão da tela de fim). `?scene=duel&champion=juiz` abre uma luta avulsa contra um campeão (não conta no salvo).
- Teste `tests/torneio.test.ts` (escada coerente, chances, salvo, campeão aplicado na partida).
- Print `torneio` (faixa do Juiz no começo da luta) para o PC; sem Chromium na nuvem.

## Batalha em times
- Sim: `Knight.isAlly`; `HitSystem` (choque, lâmina, chute), `trackThreat` e `findExecVictim` ignoram aliados
  (o `grabTarget` já ignorava).
- `Match`: modo `team` (vale, LOD de física como no BR), `teamSize`, alvo por time (`teamTarget`), resultado com
  `team`, espectar aliado, `KnightStats.kills`, `teamAlive`.
- Render: `lookFor(id, team)` com `TEAM_COLORS` e braçadeiras. UI: `src/ui/teamhud.ts` (placar, losangos, quem
  você assiste), menu → Batalha em times, tela de fim com abates e "dano sofrido" pelo que você levou.
- `?scene=team&size=8` abre direto; `allbots` só bots. Teste `tests/times.test.ts` (sem fogo amigo, 4×4 termina).
- Print `times` (6×6, as linhas se encontrando) para o PC.

## Online (F7)
- Escolha: entradas determinísticas com servidor autoritativo, não estado. Mandar o estado exigiria espelhar no
  cliente tudo que o desenho lê (ossos, decepados, marcas de golpe, equipamento, loot, zona do BR); as entradas são
  sete inteiros por cavaleiro e a sim já era reproduzível pela seed (`quantizeInput` existia para isto).
- `Match`: `cfg.seats` (os humanos) e `cfg.me` (qual é você; -1 no servidor). Duelo, times e BR põem os humanos nas
  vagas e bots no resto. `netFocus`: o foco do LOD de física são todos os humanos, igual em todo lugar (o LOD mexe na
  física, então não pode depender de quem está olhando). `stepNet(frames)` dá um passo com as entradas recebidas
  sem pensar nenhum bot.
- `src/net/`: `proto.ts` (mensagens, entrada em inteiros, hash), `ws.ts` (WebSocket do servidor), `room.ts` (saguão,
  partida, fila de entrada), `server.ts` (HTTP + salas + relógio), `client.ts` (conexão, fila de passos, conferência).
- Teste `tests/online.test.ts` com servidor real e clientes WebSocket do Node com atraso simulado (60/90 ms e 40/70 ms,
  com variação): duelo entre dois humanos (as três sims batem em todos os hashes; cada um dirige o seu; o andar chega),
  times 3×3 com dois humanos e bots, um sai no meio e vira bot, o outro segue em sincronia.
- Em Node, um BR online com um cliente headless: 16 cavaleiros, 800 passos, 13 hashes iguais.
- Achado no caminho: um teste chamava a sim de uma partida já descartada e o Jolt quebrava ("null function"). Não era
  o Jolt: destruir um mundo com outros vivos funciona (conferido); o erro era usar o descartado.
- Não visto no browser (sem Chromium na nuvem). Conferir no PC: `npm run build && npm run server`, abrir duas abas em
  http://localhost:8787, criar a sala numa e entrar com o código na outra. Ver se o aviso de divergência não aparece.

## Polimento (F8): o que ficou do diário
- Bots presos: medido em Node (BR só de bots, seeds 1 a 3, 150 s cada, bot vivo parado 6 s fora de luta e saque).
  Antes 6 travadas (3 em cerca, 1 em casa, 2 sem nada por perto); depois 0 (sobrou um cavaleiro morto que o script
  contava). Quatro causas:
  - Os campos cercados não eram "cercados" para a IA: agora cada um tem portão (o vão do lado sul) e o bot entra e
    sai por ele. A carroça do campo leste estava na frente do vão: foi para o lado.
  - O barranco do rio virava um degrau de até 4 m onde a baixada ficava abaixo da margem (a conta caía para -1000 em
    18 m). Agora a margem desce até o chão natural; o pior degrau no vale caiu de 1,25 para 0,45 m por metro.
  - Ir ao portão: o bot ia direto ao portão de dentro quando estava a 1,5 m de qualquer muro (atravessando a parede
    da igreja). Agora só segue reto quando está no corredor do portão; fora dele vai primeiro à boca do lado de fora.
  - Com o cercado entre o bot e o destino, a sonda achava o vão e ele entrava e saía sem fim: agora contorna por um
    canto. Na luta, muro entre os dois faz o bot dar a volta em vez de encarar a parede. E no desvio ele mantém o lado
    por duas tentativas (antes trocava a cada uma e oscilava rente à quina).
- Saque: o cavaleiro dá um passo até o baú (ou cadáver) e a mão esquerda entra nele e remexe; a direita baixa a
  espada como antes. Usa a mão do agarrão. Teste no `br.test.ts` (chega 0,3 m mais perto, mão a menos de 0,6 m).
- Mapa do canto: estradas (as linhas centrais vêm do mundo, `world.roads`) e o contorno dos campos.
- Muralha de fogo de perto: as camadas aditivas somem até 40% a poucos metros da câmera, a faixa quente da base ficou
  mais estreita e fraca, e a luz pontual perde força nos últimos 15 m. Não vi no browser: conferir no PC com o print
  `br-muralha-*`.
- Teste novo no `mundo.test.ts`: sem degrau acima de 0,8 m por metro no chão andável e todo cercado com portão livre.

## Painel de teclas e comandos simples (pedido do dono)
- Pedido: teclas do momento na direita (como os jogos de tiro mostram), comandos simples para o combate fluir e
  guarda inspirada em jogos de duelo com direção. Mecânica e visual próprios, nada copiado.
- Painel `src/ui/keyhints.ts` (`keyRows` testável sem DOM) + CSS; ligado no laço do `main.ts` depois do HUD.
- Sim (`combat.ts`): fila de golpes (`buf`/`bufT`), investida (`DASH`), golpe saindo do rolamento (`rollT`) e postura
  (`stanceOf(buttons)`) na guarda e no corte. Bots e IA continuam iguais (testes de IA verdes).
- Opções: Guarda (Automática / Direcional) e Painel de teclas (Ligado / Desligado). Tabela de controles atualizada.
- Testes novos em `comandos.test.ts`: fila sai no encaixe e toque velho não vira golpe fantasma, investida com 25% de
  força, postura escolhe guarda e corte, postura passa por rede/replay, painel mostra as teclas certas. 79 testes.
- Não vi no browser (sem Chromium na nuvem): conferir no PC o painel, as cunhas e o limiar do puxão do mouse.
- Depois: painel com símbolos maiores (17 px, teclas 15 px) e ícone de mouse no lugar de "Esq"/"Dir" (botão aceso),
  também nas opções do agarrão. Branch `main` criado igual à versão atual. O Pages passa a publicar a versão clássica
  na raiz e a de câmera livre (branch `claude/versao-livre`) em `/livre/`; o menu no Pages tem o link entre as duas.

## Versão de câmera livre
- Pesquisa: controles do Black Desert (guias só mostram ícones) e do Crimson Desert (WASD, mouse gira a câmera, botão
  do meio trava, golpes por tecla + clique como Shift+esquerdo e Espaço+esquerdo). Daqui: câmera solta, corpo vira
  para onde anda, golpe sai para onde a câmera olha, trava opcional, comandos de uma tecla + clique.
- `src/ui/freecam.ts` (FreeControl) traduz o teclado para o InputFrame; `tests/livre.test.ts`: anda para o lado e vira,
  golpe de costas vira antes de sair, S + esquerdo rola para trás e corta, painel mostra o recuo. 84 testes.
- Não vi no browser: conferir no PC a sensação do giro e da câmera (velocidade de giro é a da sim, 8 rad/s).
- Ajustes pedidos depois de jogar: mira no centro da tela que mostra onde o golpe acerta (parte do corpo e golpe),
  sensibilidade ~30% menor por padrão na câmera livre e controle com valor nas Opções e na pausa. Testes da mira em
  `livre.test.ts` (raio acha cabeça e peito, limiares batem com os da sim, W segue a câmera enquanto o corpo vira para
  a mira). 86 testes. Não vi no browser.

## Jogabilidade da câmera livre (pesquisa)
- Trote sem fôlego andando solto, mira magnética com marca no alvo, trava pelo centro da tela e troca por puxão do
  mouse, Tab sem inimigo recentra a câmera, câmera de luta e de corrida, fôlego e marcador de acerto na mira, pausa
  de impacto pelo dano. `src/ui/target.ts` (escolha de alvo, comum às duas versões). 90 testes. Não vi no browser.

## Corpo segue a mira
- Câmera livre no estilo PUBG: corpo encara a mira, anda de lado e de costas, Alt para olhar em volta; opção "Solta"
  guarda o modo anterior. 92 testes. Não vi no browser.
- Câmera sobre o ombro direito (0,66 m), V troca o ombro, corpo mira o ponto do centro da tela. 93 testes. Não vi no browser.
- Eixo vertical corrigido: mouse para cima olha para cima. Não vi no browser.

## Armas de haste e cavalos (17/12/2026)
- Machado, maça e lança: geometria procedural (cabo de pau escuro, barba do machado, 7 flanges da maça, folha da
  lança), combos próprios, painel de teclas por arma. `tests/armas.test.ts`: maça contra placa > espada ×1,5, machado
  em malha > espada, estocada de lança acerta a 2,2 m, cabo bate de pancada, cadeia do combo.
- Cavalos: sim, render, sons, câmera montada (mais alta e 1,6 m mais longe), tranco no atropelo, painel montado.
  `tests/cavalos.test.ts`: montar e descer, trote e galope com o cavaleiro junto, atropelo derruba, empinar pisoteia,
  sem equilíbrio cai da sela, cavalo sem cavaleiro para, golpe no cavalo e morte, determinismo, cavalos na partida.
  108 testes. Não vi no browser: conferir no PC o tamanho do cavalo, a pose do cavaleiro na sela e as patas no galope.
- O Pages só aceita publicar pelo branch padrão (`claude/clever-davinci-nlvxls`), então ele virou espelho da `main`.

## Mira no modo duelo
- Travado (Tab), o mouse só servia para trocar de alvo e a altura do golpe ficava presa no peito. Agora o mouse vertical
  sobe e desce a mira por cima do enquadramento (respeita "Inverter o eixo vertical"), a câmera acompanha um pouco e a
  mira zera ao travar. Puxão rápido ← → continua trocando de alvo. Teste em `livre.test.ts`. Não vi no browser.

## Liça a cavalo e mira do BR
- Liça (`tiltyardWorld`): campo cercado de 120×64 m com arquibancadas e braseiros. Duelo → "Lutar a cavalo" e Treino →
  "Entrar na liça" (`scene=duel&mounted` ou `scene=sandbox&mounted`). Os dois começam montados. `RiderBot`: investe
  numa linha fixa até 12 m além do alvo, passa pela direita golpeando, dá a volta dentro da cerca e volta; a pé, o
  DuelBot assume e monta de novo se achar cavalo livre. Testes: bot investe a galope, passa a menos de 4 m, fica na cerca.
- Mira do BR: o raio contava acerto até 40 cm acima do elmo e atravessava parede e morro. Agora para logo acima do elmo
  e o cenário e o chão tapam a mira. A cruz ganhou contorno escuro, quatro marcas e ponto mais forte (lê em céu claro e
  pedra escura). Não vi no browser.

## Cavalo realista
- Corpo novo, 16 pelagens (pesadelo raro), andaduras com casco plantado, inércia nas curvas e no freio. 112 testes.
- Primeira IK de 2 ossos dobrava o joelho da frente ao contrário; troquei por perna esticada + boleto que cede.
- Galope afundava o casco 14 cm (o corpo agachava demais); tirei o agachar do galope, sobra ~9 cm na ponta do casco.
- Não vi no browser. Conferir no PC: pelagens, casco no galope, cavaleiro acompanhando.

## Casco, cavaleiro na sela e golpe mais generoso
- Casco da frente afundava 14 cm no galope: a dobra do joelho com a perna avançada endireitava a canela. Perna no ar
  agora faz IK no ponto do passo, dobra conforme o ângulo da coxa e um laço de cinemática direta garante folga do chão.
  Pior caso no galope: 3 cm. Tronco virou uma peça só (tubo de seções), sem os calombos das esferas.
- Cavaleiro escorregava 15 cm à frente da sela no galope: o ragdoll mirava a sela já depois do passo do cavalo e
  chegava um tique adiantado. Mira na sela de antes do passo, inclinação da curva entra na sela, quadril segue o cavalo e
  só o tronco vira para a mira. Erro agora ≤ 2–3 cm (`tests/cavaleiro-sela.test.ts`).
- "Errava golpe": a mira ficava dourada até 2,7 m, mas a espada longa alcançava 1,8 m. Medi cada arma; agora há um passo
  para dentro do golpe (até +0,8 m, gira para o alvo), folga de 5 cm só nos cortes (a estocada fica precisa, senão perde
  as frestas) e a mira dourada usa o alcance real de cada arma. Bots também. Anel que fecha diz "Dir: aparar".
- Prints do cavalo saíram na nuvem com Chromium próprio (`CHROME=/caminho/chromium npm run shots -- cavalo`), preset
  médio (alto estoura o tempo no SwiftShader). 116 testes.

## Revisão visual 1 e fôlego
- Cavalo: tronco mais estreito e com o ventre recolhido no flanco, coxa de trás sem o calombo, antebraço e perna de cima
  afinando até o joelho/jarrete (peça cônica nova), cauda em volume com mechas finas, peitoral de ferro menor.
- Cavaleiro: estribo comprido de cavaleiro de armadura (o pé estava 55 cm abaixo do quadril e a coxa ficava na
  horizontal); agora a coxa desce ~35° ao longo da sela e a canela fica quase vertical.
- Fôlego: barra "cavalo" embaixo do "fôlego" quando montado. Cavaleiro gasta ×0,75 e recupera 26/s (era 20) depois de
  0,5 s (era 0,7); cavalo gasta 7/s no galope (era 11), recupera 13/s (era 8), empinar 16 (era 22).
- Prints novos de revisão: `npm run shots -- cav-` (andaduras de lado e 3/4, cavaleiro de perto, golpe, HUD montado) e
  `duelo-lanca|machado|maca`. Parâmetros novos de `shot=cavalo`: `atk`, `pitch`, `oh`, `play` (câmera e HUD do jogo).

## Revisão visual 2: juntas suaves
- Cavaleiro: pano, malha e couro agora dobram nas articulações. Os vértices perto de cada junta (ombro, cotovelo,
  cintura, quadril, joelho, pescoço) seguem os dois ossos (até 4 ossos por vértice), então a emenda de boneco some ao
  dobrar. Placa continua rígida (é placa). Num membro decepado o peso entre as duas partes é cortado, nada estica.
- Cavalo: musculatura sobre o encaixe das patas (ombro/tríceps, peitoral, coxa e glúteo), raiz do pescoço e uma ponte
  entre a base e o alto do pescoço; joelho e jarrete mais alongados e menos bola. Custo: alguns vértices a mais, sem
  draw call nova.
- Prints: `npm run shots -- junta-` (gibão, malha, placa, golpe) e os `cav-` de antes.

## Arqueiro
- Arco longo como arma (`data/weapons.json` "bow") e classe Arqueiro (chapéu de ferro, coxotes, arco, adaga; 16 flechas,
  máx. 30). Segurar Esq tensiona (0,8 s até o máximo; abaixo de 30% desiste), soltar atira pela mira central. Segurar
  tenso gasta fôlego; sem fôlego a mão solta sozinha. Dir desiste. 3 saca a adaga.
- Flecha é um projétil da sim (`src/sim/combat/arrows.ts`): queda real (9,81), velocidade 20–58 m/s pela tensão, bate
  em parede/chão (crava ou quebra), em osso de cavaleiro (cápsula + folga da armadura) e no cavalo. Dano passa pela
  mesma tabela (estocada, `computeStrike`): placa desvia quase tudo, fresta e pescoço doem, gibão sofre. Teto de 62 fora
  da cabeça; sem desequilíbrio/desarme/decepar.
- Flechas cravadas ficam no corpo ou no chão; passar por cima recolhe. Aljavas (6–12) no saque e no corpo dos mortos.
- Bots: arqueiro mantém 6–14 m, mira com antecipação e compensação de queda, só tensiona com linha livre; de perto saca
  a adaga. No BR luta de até 22 m.
- Visual: arco com braços curvos, corda que acompanha a tensão e vibra, flecha encaixada; tronco gira 40° de lado.
  Sons de corda, cravada, quebra e resvalo. Prints: `npm run shots -- arco-`. 125 testes (+9 em `arqueiro.test.ts`).

## Revisão visual 3: formas
- Cavalo: pernas em perfil de torno (antebraço/gaskin afinando, joelho e jarrete angulosos com ponta do jarrete,
  canela fina, boleto, quartela inclinada e casco). Pescoço é um tubo único em curva da cernelha à nuca, com crina em
  cima; a testeira de ferro virou lâminas sobre a crista. Cauda de crina: sabugo curto e mechas que caem e balançam
  atrasadas. Sela baixa e curva sobre o dorso, assento fino, arções pequenos, cilha fina, loros e estribos.
- Cavaleiro montado: pé alvo logo à frente do quadril (perto do cotovelo do cavalo), canela vertical; o pé não
  escapa mais para a garupa.
- A pé: braços e pernas afinam no pulso e no tornozelo; bíceps/panturrilha com volume; olécrano e patela no pano e na
  malha; joelheira e cotoveleira de placa maiores com ponta. Prints em `prints/revisao-3/` (cav-, junta-, arco-).

## Revisão visual 4
- Cavalo: cabeça nova, um tubo longo da nuca ao focinho afinando (~59 cm), ganacha marcada, beiço e narinas, orelhas
  maiores; cabeçada e chanfrão acompanham. Galope: a perna de trás não deita mais a canela (jarrete limitado a ~60°
  para a frente); no começo do voo o boleto recolhe o casco, no fim a perna estica para pousar.
- Arqueiro: o arco agora fica na mão esquerda estendida e a direita puxa a corda até o queixo (a pose do arco é
  espelhada na animação; o tronco gira o ombro esquerdo para o alvo; flecha sai à esquerda). A solda física da mão
  direita vira um toco com arco equipado. Tensionando, a câmera afasta 0,7 m, sobe e abre o ombro. Travado (Tab), a
  mira do arco fica no peito do alvo com a tensão; a régua de altura do corpo a corpo não aparece mais com arco.
- Sabatons longos e estreitos, em lâminas, com bico e sola; bota e malha do pé mais finas.

### Revisão visual 5
- Cavalo: cabeça 20% maior e mais longa (escala do grupo da cabeça); tronco com cernelha alta, dorso que desce na sela,
  garupa redonda e cilha mais funda que a barriga (a linha de baixo sobe para o flanco); cilha acompanha.
- Cauda: cada trecho tem um ângulo-alvo (cai do sabugo, o vento leva para trás com a velocidade) e uma onda com atraso
  crescente; mechas soltas na ponta, cada uma com fase própria. Some a "banana" rígida.
- O disco escuro de lado era o peitoral de ferro (esfera achatada saindo do peito): virou correia de couro em volta
  do peito com medalhão de ferro.
- Arco: 1,84 m, teixo claro, corda mais grossa e clara, levemente inclinado; o braço da corda puxa com o cotovelo para
  fora na altura do ombro (dica de cotovelo própria no IK); câmera abre mais o ombro ao tensionar.
- Prints: prints/revisao-5/.

### Revisão visual 6
- Manta do cavalo: deixou de ser um tubo vertical (lia como caixa de 3/4); agora é uma casca que segue a curva do
  tronco por cima do dorso até a parte mais larga do barril e dali cai, com a barra esfarrapada e cantos mais curtos.
- Arco na câmera real: o tronco gira menos ao tensionar (22°, era 40°), a câmera sobe e abre mais o ombro, braços do
  arco mais grossos e o arco inclinado ~23° (ponta de cima para fora): o braço de cima aparece à esquerda da cabeça.
- Prints: prints/revisao-6/. Pendente leve: testeira de ferro do cavalo ainda é uma tábua reta.

## Revisão visual 7
- Testeira do cavalo: placa curva de aço que acompanha a cara (casca própria), com nervura central; topete e crina em mechas cônicas; aço com material próprio (mais claro que o ferro antigo).
- Rostos descobertos com relevo: arcada, maçãs, nariz com ponta, queixo, orelhas, boca e bigode; barba castanha em vez de preta.
- Noite: luz de preenchimento fria vinda do lado da câmera (sem sombra) para os lutadores não virarem silhuetas; brilho médio do duelo 18→25.
- Rótulo da mira maior, mais claro e sobre uma faixa escura.
- Prints em prints/revisao-7/.

## Prévia da classe e trato da UI
- Menu: o cavaleiro ao fundo agora é a classe escolhida (troca ao clicar no cartão), lutando com um parceiro de treino; câmera de retrato à direita, de lado, com preenchimento de luz reforçado. Ficha da classe no alto à direita: nome, equipamento, proteção/alcance/agilidade/força em losangos e uma dica. Aparece nos painéis em que a classe vale (duelo, torneio, treino, times, online).
- UI: molduras com cantos dourados (painel, ficha, pausa), cartões com relevo e selecionado em sangue, botões com filete interno, réguas e caixas de marcar próprias (losango, sem o azul do navegador), título e ornamento novos, navegação que desliza.
- Pausa: quadro emoldurado com desfoque do fundo; mira, painel de teclas e aviso somem enquanto pausado.
- HUD: barras com moldura e brilho, rótulos em Cinzel.
- `node scripts/menu-check.ts <classes>` clica nas classes do menu e confere erros.

## Prévia sem travar e rastro do golpe
- Trocar a classe no menu não recarrega mais o pátio: o mesmo cavaleiro troca de equipamento na hora (`Knight.reequip`), sem recriar física, malhas e materiais. Só recarrega se ele estiver caído ou no meio de algo.
- Rastro do golpe: fita aditiva curta (0,13 s) atrás da lâmina durante o golpe de corte, fraca no talo e forte na ponta; uma malha só para todos.

## Prévia: sem tranco em nenhuma troca
- `node scripts/menu-swap-bench.ts` clica todas as 81 trocas de classe (cada classe e depois todos os pares) e mede o pior quadro em 1,8 s depois de cada clique.
- Causa dos trancos que sobravam: a luta de fundo acabava (classe pesada perdia), o cavaleiro morria e o pátio inteiro recarregava; trocar enquanto ele estava morto ou caído também recarregava.
- Agora os dois do fundo lutam em treino (`training` + `spar`: nem golpe, nem sangramento, nem execução matam), a luta não termina e nada recarrega. Caído ou agarrado, a troca espera ele levantar.
- Pré-aquecimento: nos primeiros quadros de cada partida, um triângulo invisível de cada material (com e sem esqueleto), o coto e o arco são desenhados para os shaders compilarem no carregamento.
- Pior quadro (SwiftShader, 480×270): 3,3 s → 0,57 s (a primeira cota de malha, malha grande subindo para a GPU); mediana 0,18 s, igual a um quadro normal ali.

## Mira do arco: o que está sob a mira é o que se acerta
- Causas: (1) o ponto da mira só via o inimigo até 9 m (e por uma coluna grosseira); sem ele a flecha mirava a 140 m pelo eixo da câmera, que fica ~0,7 m ao lado do arco, então de perto era preciso entortar o cursor; (2) a flecha herdava a velocidade de quem atira: a galope e andando de lado ela desviava.
- Agora `aimCast` lança o raio da câmera pelo centro da tela contra os mesmos ossos (com o acolchoado da camada), cavalos e mundo que a flecha acerta, a qualquer distância; passando rente a um inimigo (até 1 m do peito), converge na profundidade dele. `bowAimAt` acha o yaw/pitch para a flecha sair do arco e passar por esse ponto. A queda continua por conta de quem mira.
- A flecha não herda mais o movimento de quem atira. Montado com arco, o tronco gira até 86° (era 66°) na sela.
- Testes em `tests/arqueiro-mira.test.ts`: perto (1,6/2,5/3,5 m, os dois ombros), na beira do ombro do alvo, 10 m, mirando ao lado (não acerta) e a galope com o alvo de lado.

## Online: dessincronia e eixo invertido na LAN
- Causa principal: `npm run server` roda a sim do código atual, mas entregava aos amigos o `dist/` do último `npm run build`. Quem atualizava com `git pull` e só subia o servidor deixava todos jogando a versão velha (com o eixo vertical antigo, invertido) contra um servidor novo: a sim de cada cliente divergia na hora (aviso amarelo).
- Impressão digital da sim: hash de `src/sim`, `src/game`, `src/net`, `data` e da versão do Jolt (`src/net/build-id.ts`). O `npm run build` grava o valor no jogo e em `dist/sim-id.txt`; o servidor recompila sozinho ao subir se o `dist/` for de outra versão, e recusa um navegador com jogo antigo ("versões diferentes ... Ctrl+F5"). `index.html` vai sem cache. Protocolo 1 → 2.
- Segunda causa possível: Math.sin/cos/atan2/exp/pow/hypot podem diferir no último bit entre Chrome, Firefox e o Node. A sim agora usa `src/sim/dmath.ts` (polinômios do fdlibm só com + − × ÷ e raiz, exatos em qualquer motor; batem com o V8 bit a bit em sin/cos/atan/exp). Teste proíbe Math.sin etc. em `src/sim` e `src/game`.
- Menos atraso: a fila de entradas no servidor cai de 6 para 2 passos (até 100 ms a menos entre o clique e o golpe), o servidor manda cada passo assim que dá (60/s em vez de 30/s) e o cliente que ficou para trás alcança mais cedo.
- `tests/online-determinismo.test.ts`: servidor + dois clientes, 1500 passos, duelo arqueiro × lanceiro e machadeiro × maceiro, times e battle royale com arco: hashes iguais em todos os passos; e a recusa de jogo de outra versão.

## Bandagem à vista
- Painel de teclas: quem tem bandagem sempre vê o B. Sem sangrar fica apagado ("bandagem (2): use sangrando"); sangrando acende e entra logo depois das teclas quentes, também no meio da luta. O B nunca é cortado pelo limite de 6 linhas.
- HUD: "2 bandagens (B sangrando)" quando não há ferida aberta.
- Treino: 10ª lição, Bandagem (leve um corte de gibão; ele recua; parado, B enfaixa).

## Painel fixo, Tab e arco, cinema só para quem está envolvido
- Painel de teclas sem limite de linhas: grupos fixos (Ataque, Defesa, Movimento, Itens; a cavalo Ataque/Defesa/Cavalo; com arco Arco/Movimento/Itens). Cada tecla fica sempre no mesmo lugar; o que não dá para fazer agora fica apagado em vez de sumir (agarrar com C aparece sempre).
- Tab sem ninguém por perto gira a câmera 180° de verdade (antes só recentralizava). Com o arco na mão não há trava: Tab vira para trás e a mira continua livre (a trava prendia a mira do arco).
- Cinema da execução: só para quem executa, quem é executado ou quem já está só assistindo (morto/menu). Quem está vivo lutando perto não perde mais a câmera nem o controle, e a câmera lenta do clímax vem junto só para os envolvidos. O replay da morte já era só de quem morreu; no online a câmera lenta segue desligada.

## Tab com o arco segue o alvo
- O Tab com o arco tinha virado só "olhar para trás". Agora segue o inimigo do centro da tela (até 60 m): a câmera acompanha o peito dele e o mouse continua mexendo a mira em volta (até ~20° para cada lado), para mirar acima pela queda ou adiantar quem corre. O desvio fica enquanto segue. Tab de novo solta; sem ninguém na frente, vira para trás. A marca de alvo aparece nele.
- `bowTrackStep` em `src/ui/freecam.ts`; teste em `tests/arco-tab.test.ts` (acompanha o alvo andando, o desvio do mouse fica e para no limite, painel mostra seguir/soltar).

## Otimização para PC fraco: preset Mínimo
- Novo preset Mínimo (abaixo do Baixo): metade da resolução (desce até 34%), sem sombra do sol (mancha escura macia sob cada cavaleiro e cavalo no lugar, uma chamada de desenho), nenhuma luz pontual (tochas e muralha viram brilho falso), sem LUT nem grão, terreno com 5 leituras de textura em vez de ~17, armaduras e paredes sem mapa de normal, metade das partículas e do sangue, grama a 10%, distância de desenho 130 m.
- Autoajuste: na primeira vez começa no Baixo; se nos primeiros segundos ficar abaixo de ~25 quadros, desce na hora (até o Mínimo). Depois, se mesmo na resolução mínima ficar abaixo de 30 quadros por 10 s, desce um preset sozinho e avisa.
- Só visual: nada disso entra na sim (online continua igual entre presets).
- Medido no BR com 16 bots (`node scripts/bench-br.ts`, nuvem sem GPU, 1280×720, WebGL2 por software): Médio 921 ms/quadro, Baixo 634 ms, Mínimo 170 ms (3,7× mais rápido que o Baixo). Desenhos 91 → 82, triângulos 120 mil → 75 mil. A sim de 16 cavaleiros custa ~1,9 ms por passo aqui.
- BR: o painel de teclas sobe e fica mais compacto em telas baixas para não cobrir o mapa.

## Arma invertida e solta na mão
- Solta: trocar de arma só trocava a forma física da mão e a massa, mas a inércia e o resto ficavam da arma anterior (trocar adaga por lança deixava a lança "leve", chicoteando, e o pulso esticava 13–47 cm). Agora a troca refaz o ragdoll com a arma nova (como já acontecia com a armadura), e a troca de forma (mordschlag, desarme) também recalcula a inércia.
- Invertida, três causas no IK do braço (o fantasma pedia algo que o corpo não acompanha):
  - cotovelo: com o punho quase na direção do polo (fim da preparação do corte, mão junto do ombro) o lado do cotovelo ficava indefinido e virava de um quadro para o outro: o braço dava meia volta. O IK agora parte do lado do quadro anterior e só cede ao polo aos poucos;
  - antebraço: quando a mão pedia ~180° de giro, o limite do antebraço pulava de +85° para −85° num quadro. Agora gira no máximo 30° por quadro;
  - pulso: algumas poses pediam o pulso dobrado 130–170° (a junta física para muito antes). Acima de 100° a mão rola em torno da lâmina o mínimo necessário: a ponta continua apontando para o mesmo lugar, só o fio gira.
- Medido (lâmina do corpo × da animação, 6 s golpeando): antes 20–120 quadros com a arma >90° fora, até 180°; agora nenhum, pior desvio < 80°.
- `tests/armas-mao.test.ts`: troca a pé (adaga→lança, machado→lança, lança→espada, →montante), golpeando de perto, adaga (3) e volta, arco→espada e a cavalo: pulso < 10 cm e nenhuma arma invertida.

## Arco invertido ao puxar
- Ao tensionar, a corda aparecia na frente do arco e era puxada para longe de quem atira. A pose do arco (combat.ts) põe o -Y da mão
  (nós dos dedos, como o fio da espada) para o alvo, e o modelo (bow.ts) desenhava a corda justamente no -Y. Medido: o lado da corda
  apontava ~170° longe da mão direita durante toda a puxada, a pé e a cavalo.
- Correção no modelo: meia volta no eixo do cabo (o cabo segue dentro do punho, em (0, GY, 0)); inclinação e lado da flecha refeitos
  para continuar "ponta de cima para fora, flecha à esquerda". Arco em repouso agora com os nós dos dedos para baixo e a corda para cima:
  a mão física para de brigar com o fantasma (desvio 42° → 0°).
- Teste novo em armas-mao: com o arco puxado a ≥50%, o +Y da mão do arco aponta para a mão da corda (< 35°), a pé e montado.

## BR menor e com mais saque
- Pedido: a arena era grande demais e com pouco saque. O vale encolheu para 70% (raio jogável 430 → 300 m, área ~metade): castelo,
  vila, floresta, campos, estradas, rio, montanhas da borda, anel de nascimento (385 → 268 m) e árvores na mesma proporção. Prédios e
  o morro do castelo mantêm o tamanho. Casas e barris da vila não nascem mais dentro do rio (que ficou mais perto dela).
- Fogo: começa em 370 m e fecha em 210/135/80/40/16/0 com esperas e avanços mais curtos: ~7 min até fechar (era ~9 min).
- Saque: 16 acampamentos em dois anéis (110–175 e 175–245 m, era 10 num anel só), carroça ou barril à beira de cada trecho longo de
  estrada, e mais itens por recipiente (casa 2–3, carroça 2–3). Aljavas bem mais comuns: barril, casa, carroça, acampamento e baú.
  Seed 1: 56 recipientes em ~0,28 km² (antes ~40 em ~0,58 km²): quase 3× mais saque por área.
- 16 jogadores mantidos. Testes do mundo ajustados ao vale menor (árvores > 400, varredura de paredões até 270 m). Prints do vale
  reapontados.

## Árvores e água na montanha
- Água: o rio cortava as montanhas da borda num desfiladeiro estreito (leito de ~10 m). De longe o terreno usa LOD grosso (blocos de
  4–8 células) que tapava metade do corte, e a fita de água (plana, sem LOD) aparecia em manchas no meio do morro. Agora o rio acaba
  no pé das montanhas (RIVER_END = 0,86 do raio da borda): o leito sobe e sai da água sozinho, a fita de água para logo depois.
- Árvores: nada acima de 0,9 do raio da borda nem em chão com declive > 0,6 (antes 0,9): na encosta alta elas flutuavam sobre o
  terreno grosso. O reforço de densidade da borda passou para o pé do morro. Tronco apoiado no ponto mais baixo em volta (−8 cm).
- Pinheiros de longe (> 70 m): 5–6 saias mais juntas em vez de 3 bem separadas, que pareciam uma pilha de cones soltos.

## Besta
- Arma nova (data/weapons.json "crossbow", regras em data/damage.json "bolt"): clique com a besta armada ergue até o ombro
  (0,28 s) e dispara ao soltar; clique descarregada gira a manivela por 2,6 s (anda a 40%, custa fôlego). Golpe que fere ou rolagem
  interrompem a recarga e o virote volta para a bolsa.
- Virote: 72 m/s, queda menor que a flecha, `pierce` 0,5 tira metade do que placa e malha absorvem (o gibão não). Peito couraçado
  ~41 de dano (flecha ~5, resvala); sem armadura ~75. Na cabeça com elmo fechado limita a 50, sem crítico. Segura mais o equilíbrio
  e empurra mais que a flecha. Quebra 40% das vezes; o que fica no chão volta para quem tem besta.
- Classe Besteiro (capacete de chapéu, brigantina, calças de malha, besta + adaga no 3), 10 virotes (máx. 20). Saque: besta em
  casa, carroça, acampamento, baú e suporte de armas; virotes em barril, casa, carroça, acampamento e baú. Só uma arma de longe
  por vez no saque; a troca considera a munição.
- Modelo próprio (render/crossbow.ts): coronha, arco de aço, estribo, noz, gatilho, corda que estica durante a recarga e virote
  em cima quando armada. Painel de teclas, mira ("recarregando N%", "pronta: solte para disparar") e HUD com virotes.
- IA: o bot de besta recua enquanto recarrega, recarrega longe (> 5 m) e mira com a queda do virote. Testes em besta.test.ts.

## Feiticeiro
- Arma nova "staff" (Cajado, data/weapons.json) e regras em data/damage.json "spell". Essência 0–100 (barra no HUD): volta 6,5/s
  depois de 0,9 s sem gastar.
- Brasa (clique, custa 25): concentra 0,45 s com o cajado erguido e sai ao soltar. Vai reta a 30 m/s (sem queda) por 1,3 s e
  estoura no que tocar. Dano 26 que atravessa a armadura em parte (gibão ×1, malha ×0,85, placa ×0,7: ~18 no peito couraçado),
  ×1,3 na cabeça, sem crítico nem sangramento; derruba um pouco o equilíbrio e atordoa 0,22 s. Guarda durante a concentração desiste.
- Repulsão (R, custa 40): 0,32 s de preparo e um sopro em leque (110°, 4,2 m) que empurra (~1 m), desequilibra e faz cambalear
  quem está na frente, mais forte de perto. Parede no meio segura. Cavaleiro montado não cai nem é empurrado.
- Sem essência o cajado é bordão: golpes contundentes de alcance 1,5 m. Adaga no 3.
- Classe Feiticeiro: capuz de lã (bico atrás, aba sobre a testa, gola nos ombros) e manto negro até a canela com mangas largas e
  cordão; só pano (gibão como camada). Cajado nodoso com garras de ferro, trapos e cristal que brilha conforme a essência.
- Efeitos: núcleo e halo da brasa com rastro de faíscas, estouro, anel carmesim no chão na repulsão. Sons com o sintetizador
  existente (sopro, estrondo grave).
- Saque: cajado em acampamento, baú e tesouro da torre. IA: mantém distância e lança brasas em linha reta com antecipação;
  perto usa a repulsão; sem essência luta de bordão (no BR o cajado conta como arma de corpo a corpo também).
- Besta: golpe que fere agora interrompe a recarga (antes só a rolagem). Testes em mago.test.ts.

## Polimento geral (10 frentes em paralelo)
Revisão em dez áreas ao mesmo tempo, cada uma com testes novos; 238 testes verdes, cenas sem erro no console.
- Corpo a corpo: estocada em quem não tem armadura parava 2 cm antes do corpo e não contava (folga de 2,5 cm); um golpe não
  conta mais duas vezes na volta; segurar carrega também a lança; pausa de impacto não congela o golpe seguinte depois de queda;
  alcance dourado da lança 2,65 m (campo `stepIn`).
- Defesa: agarrão sem técnica escolhida não trava mais o agarrador; não se agarra nem executa através de cerca/muro nem cavaleiro
  montado; guarda direcional só bloqueia sozinha do lado marcado; aparado não rola para fugir do contra-golpe e cair encerra o
  aparado; a mão esquerda solta corda/agarrão depois de atordoado; agarrado no meio da recarga para o som da manivela.
- Distância: tiro encostado num muro fino não sai do outro lado; flecha que resvala gasta menos a placa (couraça aguenta ~17
  flechas, era 4; virote ×0,5); flecha e brasa não ferem o cavalo de aliado; repulsão só gasta essência quando sai.
- Cavalos: cavalo morto derruba o cavaleiro; ninguém monta no cavalo de quem está descendo; descer junto ao muro escolhe o lado
  livre; cabeça do cavalo não entra no muro; empinar não derruba aliado; rolar escapa do atropelo; sem fôlego trota até 15;
  bot da liça arma o golpe antes da passagem (~16 de 20 acertos, era ~1).
- Bots: arqueiro/besteiro/feiticeiro sem munição ou encurralado saca a espada do outro slot; sem troca de arma em laço; bot sob
  flechas avança ou foge em vez de enfaixar parado; ferido não foge no fim do BR; bot de lança usa clique para estocar e R para varrer.
- Online: Alt+Tab solta as teclas (e o servidor solta após 1,5 s sem notícias); checagem de sincronia cobre todos os ossos,
  cavalos, projéteis e o dado; queda de conexão para a luta com aviso; entrar na sala entre partidas; servidor não cai com
  endereço torto; entrada da rede limitada; folga maior depois de engasgo do Wi-Fi.
- Battle royale: casas não nascem sobre a forca/igreja; barris e carroças fora de casas e cercas; ninguém nasce no rio ou dentro
  de árvore; arco melhor substitui o arco e mantém as flechas; empate na última morte dá 1º e 2º; fogo não queima o vencedor.
- Interface: painel de teclas conferido com o que cada tecla faz (F, R na meia-espada/mordschlag, Q/C com armas de longe, Espaço
  para parar de saquear, teclas quando agarrado); rótulo da mira diz o golpe real; Reiniciar no treino/lição reinicia o modo;
  painéis não aparecem por cima da pausa; grade de classes; tela de Controles com as teclas novas; nome escapado no BR.
- Desempenho: trocar de preset no meio da partida não quebra shaders e aplica grama/LOD/sombras; no Mínimo sem luzes pontuais;
  vazamentos de material entre partidas; céu/névoa sem objetos por quadro; árvores e baús com menos malhas; raio da câmera
  ~3–8× mais barato; sons inaudíveis não criam nós de áudio (74% a menos num BR). scripts/bench-sim.ts e scripts/prof-br.ts.
- Geral: lição da bandagem com janela de 2–5 s; som de manivela e de bandagem; save de torneio além do último campeão;
  liça reinicia montada; memória de gráficos liberada entre partidas.
- Pendentes: estocada de espada longa/montante a ~1,4 m raspa no antebraço (pose da guarda); ~~cavalo ainda atravessa cabeça de
  outro cavalo~~ (resolvido em "Física de encostar"); reentrar numa partida online em andamento; besta recarrega a galope; sim ~2,2 ms/passo (60% na física).

## Pendências, PRs do Vitor e crítico de fora
- Estocada de espada longa a ~1,4 m: o armado subia a ponta do lado direito, onde fica a mão esquerda solta de quem luta com
  arma de uma mão; agora recolhe e centra a ponta antes de erguer (corpo 17→22 de 24; montante 9→12, ainda pega nas pernas a
  1,25 m). Guarda erguida que leu a estocada ainda bloqueia.
- Cavalos: o corpo todo (garupa ao focinho) conta perto de outro cavalo e de muro; virar ou andar para dentro é segurado.
- Online: reconexão automática (até 5 tentativas) e botão Reconectar; o servidor guarda as entradas da partida e quem volta
  refaz a partida sem desenhar ("Reconectando… N%") e retoma o cavaleiro do bot. NET_VERSION 3.
- Besta montada: a galope a recarga para e continua quando o cavalo desacelera (rótulo "parado: a galope").
- Segunda caça (fuzz de ~1.050 partidas): troca de arma no mesmo quadro do golpe, mão decepada pegando adaga, E+Q/E+B no
  cavalo, saque travado depois de chute, vazamento do motor de física (travava após ~150 partidas de BR), cair pelo chão ao
  levantar, levantar encostado no muro. Visual: câmera do replay dentro do muro, rótulo do aparo sobre o anel, cadáver em chamas
  como fantasma, lança do armeiro no chão, zumbido do elmo após a morte, sons em pausa, sangue em declive.
- PR #1 do Vitor (silhueta): juntado sem mudanças. PR #2 (física: ponta fora do chão, tronco antes da lâmina, mão esquerda no
  cabo, estribo, besta deitada, cajado no lugar): juntado; conflito em sim.ts resolvido mantendo a liberação de memória. Quatro
  testes ajustados porque a mão esquerda no cabo e a perna do cavaleiro agora cobrem mais o corpo (mira e limiares).
- Crítico de fora (jogou sem contexto, headless): marcadores de aliado no canto do HUD (era a rotação do losango), painel de
  teclas cortado em 1024x576, tela Online com instruções de desenvolvedor, LUTAR abaixo da dobra, prévia escondida, ordem do
  menu, "Livre (PUBG)", volume sem %, grade de estatísticas, lições sem ✓ (nunca eram salvas), saque através da parede, dano
  sofrido sem sangramento/fogo, lição nova "Primeiros passos", duelo começa em Escudeiro para quem nunca jogou, aviso do fogo
  maior, igreja e cercas de longe, caixotes do Campo livre caindo do céu.
- Pendentes: montante a 1,25 m pega nas pernas; seu próprio cavaleiro tapa o inimigo no corpo a corpo (câmera sobre o ombro);
  cavalo solto no duelo/torneio; câmera atravessa a copa das árvores; sem áudio e sensação de mouse testados (headless).

## 19/12: movimentos do corpo mais naturais
- Repouso por arma: adaga um palmo e meio à frente da barriga com a ponta para a frente e para cima (antes colada no
  corpo, com a guarda de duas mãos); espada de uma mão e maça com o antebraço caído para a frente e a lâmina/cabeça para
  cima; a mão livre fica erguida ao lado do quadril (fora da linha da estocada de quem está à frente).
- Marcha: o braço solto balança ao contrário da perna do mesmo lado, na fase do pé (antes meio passo atrasado); andando o
  cotovelo quase reto, correndo a ~90° com a mão indo do quadril ao peito. Quadril gira com o pé da frente e os ombros ao
  contrário (a cabeça fica parada). A mão da arma acompanha o passo em repouso (`Combat.sway` some ao golpear ou guardar).
- Correndo: arma de uma mão vai com o braço, lâmina em pé; arma de duas mãos carregada em pé junto ao quadril (antes
  apontada para a frente feito lança); arco baixo na esquerda.
- Troca de arma (1/2/3): a mão busca a arma nova no cinto (adaga, uma mão) ou no ombro (duas mãos) e sobe para a guarda.
- A adaga mais para fora do corpo aparava sem querer o fim do corte de quem está à frente (teste do combo): fica a 15 cm
  do centro. 294 testes.

## Saque estilo PUBG e achados da segunda crítica
- Corrigidos antes: seta do jogador no minimapa e seta da zona apontavam para trás; a prévia da classe trocava a besta pela
  adaga quando o outro chegava perto (bot da prévia não troca de arma); gráficos começam no Baixo e só descem (chave nova
  `juizo.preset.v2`, a escolha antiga foi zerada); replay do duelo a cavalo lia o índice de um quadro no outro e travava.
- Saque: E num baú/corpo abre o painel na hora (sem tempo de saque); I abre o inventário com o que está perto; E num item
  no chão pega direto. Painel com três colunas: proximidades (baú/corpo e "No chão"), bolsa de 6 + munição e bandagens,
  equipamento (armadura como corpo, armas 1 e 2, adaga). Arrastar entre colunas; duplo clique/botão direito faz o movimento
  automático; arrastar para a esquerda larga. O item trocado vai para onde o novo estava. Sem tempo de vestir (só 0,5 s de
  gesto). Aberto, anda a meia velocidade e não ataca; fecha com E/I/Tab/Esc, golpe, queda, montaria ou ao se afastar 2,5 m.
- Corpos viram baú; armadura e armas ficam no corpo até alguém pegar. Itens largados ficam no chão visíveis (armas como
  antes, armadura com a malha da peça, flechas/virotes/bandagens em feixes), no máximo 48.
- Cada ação vai no InputFrame e a sim valida (alcance, linha livre, encaixe); protocolo online v4; hash inclui o inventário.
  Bots usam as mesmas ações, uma por vez com pausa de 0,35–0,6 s. Testes em inventario.test.ts.
- Crítica 2: liça com o boneco a 26 m, marcador, painel de instruções e Tab até 45 m montado (Tab com arco/besta/cajado só
  pegava até 14 m); duelo a cavalo não trava mais de frente (cavalo vira a cabeça e passa; bot sai de lado); cavalo não
  atravessa cerca; mensagem de desarme com o nome da arma; lição "Primeiros passos" exige A/D; tela de fim do BR sem HUD por
  baixo e vencedor contando "1 de pé"; S+clique com o nome certo por arma; brasa maior; rodapé com a data da versão;
  Escudeiro anda até você, ataca menos, quase não agarra e nunca executa quem está de pé.
- Pendentes: peso da bolsa; flechas pegas sem arco; aviso quando a bolsa está cheia; DESIGN.md descreve o inventário antigo;
  lança montada segurada de lado (animação); a chapa do chapéu de ferro "bico laranja" não se repetiu nos prints.

## E na mira, ícones, vida do cavalo, otimização e bolsa
- **E perto de cavalo e baú:** a escolha pesa distância e quanto o alvo está fora da mira (`aimCost`); olhando para o baú abre o baú, olhando para o cavalo monta. Teste em `inventario.test.ts`.
- **Ícones:** SVG em linha para cada tipo de arma, peça de armadura, flechas, virotes e bandagens (`src/ui/itemicons.ts`), no baú, no chão e na bolsa.
- **Vida do cavalo:** já existia (190) e golpes, flechas, virotes e brasas já feriam e matavam o cavalo (offline e online, pela sim). Agora há uma barra "vida do cavalo" no HUD quando montado, pulsando abaixo de 30%.
- **Otimização (medida em software, sem GPU real):** tochas e brilhos num lote só, terreno distante em uma malha, pele/acabamento/latão de cada cavaleiro em uma malha, cavalo em ~7 peças (eram ~50), efeitos vazios não desenham, HUD só toca o DOM quando o valor muda, minimapa a 20 Hz, F3 só monta texto aberto. Draw calls: BR Baixo 102→70, duelo Baixo 134→108, duelo montado Baixo 272→93, vila com painel de saque 365→269. JS de render por quadro caiu ~25–35%. Sim igual (mesmos hashes), 201→174 KB/passo. Scripts `prof-cenas.ts` e `prof-draws.ts`.
- **Preset:** primeira vez começa em Baixo; a escolha em Opções fica no localStorage e volta ao reabrir. Se o jogo baixar sozinho por lentidão, sempre avisa, e só grava o mais baixo se o jogador nunca escolheu. Testes em `preset.test.ts`.
- **Bolsa:** itens na bolsa pesam 75% (`bagLoad` em `data/loot.json`) e entram no peso que já afeta corrida, fôlego, rolamento e levantar; teto de peso 1,2→1,5 (armadura vestida sozinha não passa de ~1,07). O painel mostra "Peso · bolsa · −x% na corrida". Flechas/virotes sem arco/besta podem ser carregados arrastando, mas não entram no pegar automático (E, duplo clique, bots) e mostram "sem arco". Ação recusada vira evento `invFail` com motivo: o painel mostra "Bolsa cheia", "Não cabe aí", "Longe demais" etc. e pisca o espaço em vermelho. Nomes quebram em duas linhas e o cursor sobre o item mostra tudo, comparando com o que você veste.

## 19/12 tarde: pegada no F segurado, adaga firme no golpe
- "Espada longa invertida": o F trocava a pegada num toque (meia-espada, depois mordschlag, a espada segurada pela lâmina)
  e no PUBG o F é pegar. Agora a pegada só troca com F segurado meio segundo (`GRIP_HOLD`, só no teclado do jogador:
  bots, treino e testes seguem com o botão), com aviso no meio da tela; painel diz "segure: …", lição do mordschlag idem.
- Medição de cada arma a pé e montada (parada, correndo, guarda, golpes, golpe andando): nenhuma vira sozinha; a adaga
  virava no armado do corte porque a mão pedia até 150° de giro além do antebraço (o pulso físico gira ~12°). A sobra do
  giro da mão da adaga fica em 20° (`distributeTwist` maxHandTwist): quadros fora do pedido caíram de ~140 para ~60 em
  10 s de golpes. Tentativa geral (escolher o lado do cotovelo pelo limite do pulso) ajudou umas armas e piorou a lança e
  a espada longa; ficou de fora. 329 testes.
- Adaga (2ª parte): perto de meia volta o giro pedido do antebraço pulava de +85° para -85° e a adaga rodava na mão;
  com o giro da mão limitado (só a adaga) ele fica do lado em que já está. Quadros fora do pedido em 10 s de golpes:
  ~140 → ~60 → ~40. Nas outras armas essa regra piorava (ficou só na adaga).
- Lança a cavalo: parado, a passo e a trote vai em pé ao lado da coxa direita; no galope, deitada sob o braço com a ponta
  à frente e um pouco para a esquerda (medido: ~horizontal). Antes ia na guarda baixa, atravessada de lado.

## Crítico 4, desempenho 2 e online
- **Crítico de fora (13 de 19 corrigidos, `tests/critica4.test.ts`):** atordoamento na cabeça agora cresce com a força do golpe e execução em pé exige >0,3 s de atordoamento (feiticeiro contra placa era executado 3 em 4); bot a pé chega pelo lado do cavalo e golpeia alto; bots de maça golpeiam (a IA dava valor zero) e maça/machado/lança não ficam presos trocando pegada; Campeão percebe quem só aperta R e segura a guarda; mensagens de morte certas (flechada, virote, brasa, pisoteado pelo cavalo); Controles em 1024×576, texto sob LUTAR/A CAVALO, texto das Opções sobre o preset, volume na pausa, nomes do torneio, painel de saque mais alto em 1080p, "saquear" só no BR. Pendentes: bots do BR não montam; dois bots montados quase não se acertam; estocada muito perto com espada longa (animação); arco/besta sem munição na mão de bot; R a pé não aparece para arco/besta.
- **Desempenho 2:** Baixo com 3 tochas de luz (eram 4) e sem clarão das faíscas; sombra presa ao texel (sem tremor); terreno no Baixo com 11 leituras de textura (eram 16), muralha de fogo e fumaça mais baratas no Baixo/Mínimo; cenário fixo fundido por material e sem recalcular matriz; chama aditiva de dois lados num draw; cavalo longe e fora da vista sai da cena; anisotropia 2 no Baixo e 1 no Mínimo; áudio 3D caro só a <8 m no Baixo/Mínimo; normal/ORM só baixam se usados. Draws duelo Baixo 114→83, Mínimo 50→38; objetos BR 249→151; imagens BR Mínimo 8,8→3,5 MB. Sim igual (~2,3 ms/passo no BR, ~70% física). `scripts/prof-gpu.ts`; F3 mostra passes e luzes.
- **Online (NET_VERSION 5):** caça a dessincronia (`tests/lib/online-fuzz.ts`, `scripts/online-desync.ts`: inventário, cavalos, entrada no meio, sala-isca) sem divergência; cavalos agora valem online (o criador escolhe; BR/times ligado); "atraso N ms" no HUD; lobby com ping, pronto ✓, copiar código, classe e "Começar (x de y prontos)"; servidor derruba conexão muda em 15 s e espera 60 s por quem cair; fila de entrada se apara quando cheia (~17 ms a menos); versão diferente fecha com mensagem que fica; aviso claro sem servidor (Pages/dev). Testes `online-caca` e `online-robustez`.

## Desempenho 3: fim das travadas
- **Pré-aquecimento de shaders** ao carregar a partida (e ao trocar preset): um quadro extra desenha um objeto de cada combinação material/tipo (muralha de fogo e luz, sangue, chuva, cavalos fora da vista…). Shaders compilados no meio da luta: BR Mínimo 81–115 → 0, BR Baixo 7 → 0, duelo 4 → 0. Pior quadro (JS, SwiftShader): BR Baixo 1232 → 58 ms, BR Mínimo 949 → 61, duelo 343 → 52, montado 102 → 27; quadros >100 ms: zero.
- **Mapa de ambiente** refeito no mesmo alvo (cada escurecida do clima recompilava ~40 shaders).
- **Vozes:** sem alocar por amostra (~430 MB de lixo por minuto); vozes e sons comuns gerados em segundo plano.
- **Arma na malha do cavaleiro:** espada, machado, maça e lança vão com um osso extra que segue a mão (−2 draws por cavaleiro na cena e na sombra); arco, besta e cajado à parte. Draws Baixo: BR 68→62, duelo 83→75, montado 91→83.
- **Resolução dinâmica:** desce em ~¼ s (antes ~8 s), ignora pico isolado, tenta subir um degrau a cada poucos segundos com espera crescente. Testada.
- **Online:** no máximo 12 passos de sim por quadro (antes até 50 quando atrasado). `scripts/prof-picos.ts` e parâmetro `?fixo`.
- Sobra: `forwardKinematics` (animação) gera ~200 MB/min de lixo; as 4 luzes no BR Baixo custam ~30% do proxy de GPU.

## Menos lixo de memória, bots a cavalo
- **Simulação sem lixo (resultado idêntico, hashes conferidos):** BR de 16 com cavalos, 30 s: 265 → ~143 MB alocados (com o JIT quente, 168 → 71); ms/passo 2,46 → 2,11. sin/cos/atan reescritos sem chamadas internas que embrulham números; direção da IA, valor do saque (sem listas novas; ordenação igual à do motor), `gapAt` do cavalo e a lâmina sem alocar; campos que nasciam inteiros e viravam decimais agora nascem decimais (deopts 160 → 67). A frente de animação cortou a sua parte (383ac18). `bench-sim.ts --twice --warm --why= --callers`.
- **Bots montados (`rider.ts`):** passam com o inimigo à esquerda a ~1 m (antes cada um sorteava o lado e os cavalos trombavam), golpe no tempo das duas velocidades, alto e baixo misturados, trote para voltar. Bot×bot Cavaleiro 120 s: 0,5 → 4,4 golpes, 12/12 terminam (~24 s). Escudeiro montado erra o tempo de propósito e golpeia em ~45% das passagens. `node scripts/montados.ts`.
- **Bots do BR montam:** indo a >45 m sem inimigo perto, montam um cavalo livre a <20 m, galopam e lutam montados de 28 m; apeiam para saquear ou se enfaixar. Times ainda não montam.
- **Cinto:** arco/besta sem munição vale zero na vaga; bots não pegam e qualquer arma de mão o substitui (duplo clique do jogador também).
- R a pé aparece para arco e besta no painel. DESIGN.md com o inventário novo.
- Teste de reconexão "já morto" com mais folga: o Carrasco leva de 13 a 170+ s para matar, conforme o tempo da rede.

## Mínimo padrão, lag, arco, feitiço e ícones
- **Mínimo é o padrão** (pedido do dono: "no mínimo tá bom"). Quem escolheu um preset em Opções mantém o seu; o que o ajuste automático gravou sozinho não conta (vai ao Mínimo). `DEFAULT_PRESET` em presets.ts.
- **Flechas sem arco:** botão direito, duplo clique e E pegam também (aviso "sem arco"); os bots continuam sem escolher munição sem a arma.
- **F3:** mostra `cpu ms` do quadro e o gargalo provável (placa de vídeo ou processador).
- **Lag (Baixo):** sem FXAA (um passe de tela e um alvo a menos; serrilhado aceito), céu desenhado por último entre os sólidos, desce para o Mínimo com aviso se média >20 ms e p95 >25 ms por 10 s na resolução mínima; pernas, balanço e altura do cavalo e da câmera interpolados entre passos (mais suave a 40–50 fps). SwiftShader Baixo: BR 53–56 → 15–18 ms, duelo 54–62 → 14–17, montado 36–38 → 16–18 (FXAA pesa demais no software; na GPU real o ganho é menor). `scripts/prof-custo.ts`.
- **Arco:** a queda (0,9 m a 25 m, 3,6 m a 50 m) não era compensada e a mira apontava a 140 m quando o raio passava longe do alvo (paralaxe do ombro). Agora compensa até 40 m; além, escada de queda 60/80/100/120 m sob a mira; balanço base menor e a mira abre quando o braço cansa; marcador cinza quando a flecha resvala, marcador no cavalo; rastro fraco da flecha. No peito em pé: 25 m 50% → 100%, 50 m ~8% → 100% com a escada; montado 25 m 42% → 100%; besta 50 m 0% → 100%. `tests/arco-distancia.test.ts`, `tests/medir-arco.ts`. Sem dica de antecipação para alvo andando.
- **Brasa do Feiticeiro:** alcance 39 → 54 m (34 m/s por 1,6 s), rastro brilhante, encolhe no fim e apaga num estouro visível; a mira fica translúcida com o projétil no ar (a brasa ficava escondida atrás do centro da mira); "N m: longe demais" além do alcance.
- **Ícones 3D:** atlas WebP (71 KB, 49 ícones) feito com os próprios modelos do jogo (`npm run icones`, `src/render/iconbake.ts`); moldura dourada (fina) ou ferrugem (enferrujada), escurece com pouca integridade; cartões com ícone de 52 px. Itens no chão (aljava, virotes, bandagem) deitam certo (rotação em graus). Sobra: manoplas quadradas, cristal do cajado claro.

## Visual e mapa (21/12, playtest de jogador novo)
- Chão em anéis no BR em Baixo: era o brilho de brasas (`sin(tempo + ruído × 25)`), não decalque nem queimado; agora fendas finas
  nos dois presets. Corpos: `BODY_SEP` 0,95 m na sim + câmera travada que abre o ombro quando o alvo está colado. Barris,
  carroças e caixas mais claros; porta das casas do BR com batente e tocha; câmera passa para o lado ao revistar; LOD
  longe do terreno com o dobro de resolução e estratos na pedra; fogo no corpo em língua, cortinas somem de perto; lâmina
  mais visível. Liça: sem mudança de sim (cavalos já separados em 1,14 m) e sem barreira (ver DECISOES). Prints em
  `shots/visual-mapa/{antes,depois}`; teste `separacao.test.ts`.

## Mira antecipada, cavalaria nos times, elixir e escalar
- **Dica de mira à distância:** losango discreto onde mirar num alvo andando (arco, besta, brasa), só ao puxar/carregar e quando a correção passa de ~30 cm; âmbar com a mira em cima; além de 40 m inclui a queda. Opções → "Dica de mira à distância". Acerto mirando no losango (arco, de lado a 1,75 m/s): 15/25/40 m 0% → 100/100/90%; correndo 0% → 100/90/50%. `src/sim/combat/lead.ts`, `tests/antecipacao.test.ts`. Projéteis não herdam a velocidade de quem atira.
- **Cavalaria nos times (`src/sim/ai/cavalry.ts`):** os 2 bots de cada lado mais perto dos cavalos montam em ~3 s; escolhem o inimigo mais isolado, desviam de aliados e cavalos, ficam no campo (`TEAM_FIELD`), apeiam se o cavalo morre ou se não acertam nada em 20 s, remontam só seguros; o cavalo mais perto de um humano espera 12 s por ele. Espada aliada não fere cavalo montado por aliado. 4v4 Cavaleiro: 13 golpes da sela por partida, partidas 39 → 71 s.
- **Crítico 6:** tremor de câmera com leve giro (aparece no Mínimo), zoom curto no impacto online (sem pausa de impacto), anel de aparar online desconta o atraso da rede, aviso "Sem fôlego" com a barra piscando, "corte no meio" só com inimigo perto, brasa macia sem bloom, entrar na sala acima de criar (Enter entra), cartões não vazam atrás de LUTAR/A CAVALO, rótulo "vida", HUD de canto 25% maior em 1080p. `tests/critica6.test.ts`. Sobra: o próprio corpo ainda tapa parte do inimigo a ~1,2 m.
- **"Desarmou!"** só para quem desarmou: o evento `disarm` leva `by`.
- **Armas de mão +20% no saque:** além dos sorteios do baú, uma arma de mão extra com chance de 20% da média de armas de mão daquele tipo de baú; o resto fica igual (`meleeExtraChance`).
- **Elixir de ervas (H, `BTN.DRINK`, NET_VERSION 6):** beber leva 1,3 s andando a 45%; fôlego cheio, equilíbrio +40, 20 s de vigor (fôlego volta 1,6× mais rápido) e +12 de vida em 6 s. Interrompe com golpe, chute, rolamento ou queda (não gasta). Não bebe montado, em vigor ou quase cheio. Máximo 3; baús 20–30% (armeiro 0%), sem tirar de nada. Bots bebem fora de luta. Ícone 3D, frasco no chão e na mão, som de rolha e gole. `tests/elixir.test.ts`. Pose: `case 'drink'` pequeno em combat.ts (reaproveita a da bandagem).
- **Espaço contextual (escalar):** olhando para obstáculo estático (carroça, caixote, muro baixo, poço, cerca) de 0,42 a 2,0 m a até ~1 m, aparece "Espaço Escalar"/"Pular por cima"; sobe e fica em cima, ou pula por cima do que tem até 0,7 m de espessura. Campo livre, de costas, ou segurando S/lado: rola. Tempo 0,55 + 0,28·h + 0,25·peso s; fôlego 10 + 6·h + 8·peso (mínimo 12); golpe derruba. Não sai do pátio/liça (`climbArea`) nem do vale, nem entra mais no fogo. `data/climb.json`, `src/sim/knight/climb.ts`. Anim: estado `climb` com `climbPose`/`climbArms` em animator.ts (bruto, para a frente de animação refinar). Bots do BR presos diante de obstáculo baixo escalam.
- Escalar com arma: a mão direita na borda segurava a lâmina deitada ao longo do topo e ela entrava no muro (espada
  longa 12 pontos, montante 24 em 1,3 s de escalada). Agora a lâmina sai do punho para cima, para fora e um pouco para
  trás: espada longa, montante e espada de armas ficam 20–50 cm acima do topo. A lança, pesada, ainda encosta na face do
  muro no começo (a mão física atrasa).

## HUD, avisos e pequenos bugs (playtest de jogador novo)
- **Zona:** queimando, a linha de cima vira "Você está no fogo · −X/s" (X = dps da etapa × agravamento da sim, o mesmo do dano) e uma vinheta vermelha pulsa nas bordas; o cronômetro só aparece para quem está dentro.
- **Anel de aparo:** "Dir quando fechar" → "Dir: APARAR!" (≤ 0,30 s, maior e dourado) → "Dir: AGORA · perfeito!" (≤ 0,12 s, bônus). Anel e seta iguais.
- **Duelo de longa distância:** arco, besta e cajado (seu ou do adversário) começam a 13 m (`RANGED_DUEL_DIST`), simétricos no eixo do duelo; as outras classes seguem no ponto do mapa.
- **Distância na mira do arco:** era a da câmera (~2,5 m atrás do ombro) até o ponto; agora é de quem atira até o cavaleiro mirado (entre centros), ou até o ponto se não há alvo.
- **Opções:** presets em grade de 5 colunas. **Pausa:** troca de preset (mesmo caminho do menu) e "Pular lição" no treino guiado.
- **Treino:** F3 vai para o canto inferior direito durante a lição; a dica antiga some quando chega um lance novo; no treino o sangramento é limitado a 2,5 (nunca "sangrando muito") e o texto do menu diz o que de fato acontece; a lição do Mordschlag manda chegar a ~1,5 m e mostra a distância; o painel do agarrão lista o que pesa na chance (vigor, peso, equilíbrio, pego aberto).
- **Câmera lenta:** `FixedLoop.realtime` mede quanto do relógio a sim acompanha (limite de 5 passos mantido); o F3 mostra "câmera lenta: X% da velocidade real". O ajuste automático desce um preset em ~2 s se o quadro médio passa de ~55 ms (18 fps) na resolução mínima, antes dos 12 fps.

## Escudos
- Broquel e escudo de escudeiro (pedido do dono; prévias aprovadas). Regras em DECISOES "Escudos".
- Prévia: escudo grande atravessava a coxa ao andar (até 11 cm). Corrigido com inclinação de 24°, braço mais à frente e
  escudo no peito ao correr; o teste mede a folga com a perna. Os prints do chão do saque punham os itens na altura do
  terreno e não do piso do castelo (os itens baixos sumiam embaixo do piso): agora usam a altura física.
- 428 testes. `tests/escudo.test.ts`: perna, bloqueio sem dano, flecha cravada, racha e cai, arma de duas mãos, vaga no saque.

## Carregamento: tela com progresso e sem travadas (21/12/2026)
Playtest de jogador novo: o jogo congelava por segundos ao entrar em qualquer modo, sem barra nem aviso.
- **Causa (medida):** a página ficava em branco até o pacote único de 5,2 MB (3,6 MB eram o WASM do Jolt embutido) ser baixado e interpretado; depois, ao entrar num modo, o `load` fazia tudo de uma vez e o aquecimento dos shaders era um quadro síncrono que parava a página, seguido de 1–2 quadros em que a GPU ainda compilava no primeiro desenho. Nada disso aparecia ao jogador.
- **Tela de carregamento** (`src/ui/loading.ts`, `#boot` no `index.html`): título, barra e etapa em curso (mapa, cavaleiros, cenário, tochas, armaduras, shaders n/total, placa de vídeo). Pesos das etapas ≈ tempo medido; o `load` cede ao navegador entre as etapas (`nextPaint`), e o cenário (`Views.build`) em 5 pedaços. O HTML estático aparece em ~0,1 s, antes do JS. Recomeçar a mesma partida (outro boneco, revanche) só mostra a tela se passar de 450 ms; trocar a classe da prévia do menu não mostra. `ready` só vale com a tela fechada.
- **Shaders sem parar a página:** `Gfx.prewarmAsync` usa `compileAsync` do three pelo `PassNode` (compila em paralelo com KHR_parallel_shader_compile / pipelines assíncronos do WebGPU e cede ao navegador), um quadro de cobertura e `gpuIdle()` (cerca do WebGL / `onSubmittedWorkDone` do WebGPU): o jogo só é solto com a GPU ociosa. Se o `compileAsync` falhar ou passar de 60 s, cai no quadro síncrono de antes. `?warm=sync` força o caminho antigo (para comparar).
- **ReadPixels:** não é do jogo. Nenhum `readPixels`/`getBufferSubData`/`finish` é chamado pelo JS (gancho em `prof-entrada.ts --stack`), e uma página com um canvas WebGL2 vazio dá os mesmos 4 avisos "GPU stall due to ReadPixels" no Chromium headless/SwiftShader (presentação do canvas nos primeiros quadros). Fica como está; se aparecer no PC do dono com GPU real, `--headed --stack` mostra se vem do JS.
- **Pacote:** `loadJolt()` virou `import()` dinâmico e é chamado já no começo do `main.ts` (baixa e compila junto da inicialização do renderer). Entrada 5,18 MB → 1,66 MB (gzip 1,44 → 0,51 MB); Jolt 3,58 MB (gzip 0,96 MB) à parte; some o aviso de pacote > 4000 kB. Separar por modo não compensa: BR/times/torneio/online juntos são < 100 KB e o `main.ts` os instancia no boot.
- **Medida:** `node scripts/prof-entrada.ts [--modes=…] [--presets=…] [--dist=<pasta do vite build>]` (clique → jogo solto, por modo e preset; travada = intervalo de quadros > 500 ms e > 2,5× o normal; separa as que acontecem atrás da barra das que o jogador veria). Tabela antes/depois no PR.
- Verificar no PC (GPU integrada): tempo real da etapa "Compilando os shaders" em WebGL2 e em WebGPU (`?backend=webgpu`), se o jogo é solto sem engasgo, e se a tela some só quando o jogo responde.
## Ritmo do BR
- Zona de 7,2 → 11,1 min (primeira espera 75 → 150 s); esconderijo (acampamento) a ≤13 m de cada nascimento; acampamento com mais armadura; bots saqueiam e evitam brigar até a zona apertar (`heat` em `brbot.ts`). `scripts/ritmo-br.ts` mede duração, 1ª morte e "restam 8" por seed; `tests/ritmo-br.test.ts`. Detalhes e tabela em docs/DECISOES.md.

## Física de encostar: ladeiras, cavalo sólido e arma nas vestes (21/12)
Pedido do dono: objetos "mais duros" (atravessar o cavalo, arma passando pela roupa) e o bug das descidas.
- **Ladeiras** (`src/sim/physics/ground.ts`): parado, cavaleiro e cavalo escorregavam (o cavalo pousava com a velocidade
  de queda e a levava rampa abaixo); subindo, a velocidade horizontal era projetada na rampa e a perda se acumulava
  (correndo a 20°: ~1,3 m/s). Agora a velocidade no chão segue a rampa (`alongGround`), a queda zera ao pousar e a subida
  perde de propósito só `1 − k·tan θ` (k 0,3 a pé, 0,25 cavalo). Parado 10 s: 0,00 m de 0° a 38°; correndo sobe
  4,30 → 4,05 m/s a 30°; trote 4,60 → 4,53. `scripts/medir-ladeira.ts`, `tests/ladeira.test.ts`.
- **Cavalo sólido** (`horse.ts` `HORSE_PARTS`): tronco, pescoço, alto do pescoço e cabeça viram cápsulas cinemáticas que
  seguem a pose do desenho (`neckPose` em tempo de sim, o mesmo que o `horseview.ts` usa). Camada `L_HORSE` bate no
  corpo, nos membros e nos destroços; a cápsula de andar do cavaleiro bate no cavalo por `L_CHAR_HORSE`. Quem monta fica
  no mesmo grupo (não bate no próprio cavalo; 1,2 s de graça ao descer). Sem ninguém a 9 m as peças estacionam. Cavalo ×
  cavalo usa a folga 3D das peças (a cabeça não entra no outro) e o atropelo mede pela peça mais perto. `tests/cavalo-solido.test.ts`.
- **Arma nas vestes:** medido contra a malha desenhada (`tests/vestes-medir.test.ts`, `MEDIR=1`; silhuetas em
  `tests/vestes-svg.test.ts`, `SVG=1`): correndo com arma de duas mãos o pomo/cabo passava ~30 cm pela coxa direita em
  74–100% dos quadros. Agora a arma contorna as coxas ao correr sem golpe nem guarda há 0,3 s (`keepWeaponOffBody` no
  animator): 5–12% (montante, lança, machado, espada longa). `tests/arma-coxa.test.ts`.
- **Sobra (ver DECISOES):** na guarda de descanso de duas mãos o cabo ainda cruza a barriga/saia; golpes afundam 5–10 cm
  na armadura desenhada (a cápsula física é mais fina que a placa); saias longas são atravessadas pela lâmina.
- Prints: `waitReady` espera a tela de carregamento sumir e mais 20 quadros (pegava o fade). `scripts/foto.ts` tira
  prints avulsos por query.

## Árvores realistas (21/12/2026)
- Cones serrilhados → árvores com galhos e agulhas: casca procedural com relevo (placas e sulcos), raízes, galhos que
  caem e sobem (abeto), tufos de agulhas compridas (pinheiro), galhos partidos e carvão (morta). Atlas de agulhas com
  recorte, cartões hexagonais, normais da copa, folhagem em Lambert. Detalhes, números e custo em DECISOES "Árvores
  realistas".
- Bug achado no caminho: no `positionNode` de malha instanciada o `positionLocal` já está no mundo; o balanço usava a
  altura no mundo (árvores no alto balançavam mais no pé). Agora `positionGeometry`.
- Verificar no PC: ms/quadro na floresta (Baixo e Médio, WebGL2 e WebGPU), se as agulhas cintilam de longe e se a
  troca perto/longe (50 m no Baixo) aparece andando.

## Playtest de jogador novo (24/12/2026)
Relato de quem nunca tinha jogado; plano aprovado pelo dono e feito em seis frentes paralelas, revisadas e juntadas. Regras
e motivos em DECISOES "Jogador novo".
- **Ferramentas:** `scripts/novato.ts` (iniciante roteirizado contra cada classe: quanto apanha, em quanto tempo morre),
  `scripts/playtest.ts` (o que ele vê: lição 1, bandagem, morte, menu, aviso de aparo, pausa), `scripts/prof-trocas.ts`
  (shaders recompilados ao trocar de partida).
- **Bug da mira travada** (de 19/12, `43c6b68`): o foco da câmera subiu para 1,45 m e a altura do golpe, tirada do ângulo
  dela, desceu junto: −0,26 a −0,45 com o mouse parado ("baixo · virilha"). `lockedPitch` agora recebe a diferença de altura
  dos peitos; medido em 19 mil instantes de luta, 100% no corte do meio. O teste antigo conferia a conta com um ângulo de
  câmera que o jogo não usava; o novo parte do corpo de cada classe.
- **Lição 1:** alcance do corte parado contra o boneco medido (~2,0 m); o passo 1 fechava a 2,6 m.
- **Bandagem:** o evento `bandage` ganhou fases (a interrupção saía igual ao começo e o HUD dizia "Enfaixando…" de novo).
- **Ficha:** as duas classes de escudo apareciam zeradas; os losangos escritos à mão não batiam com os dados.
- **Achados juntos:** botões de gráficos da pausa sem estilo (o escolhido ilegível); `scene=team&allbots` quebrava a tela de
  fim (sem jogador).
- Visto e não é defeito: o corte da esquerda contra quem segura a arma daquele lado bate na arma (faísca), não no corpo.
- **Escudeiro, iniciante roteirizado** (13 classes × 8 seeds = 104 lutas por linha, antes → depois):

  | perfil | perde | morre antes de 20 s | mediana até morrer |
  |---|---|---|---|
  | só aperta botões | 68% → 47% | 48% → 18% | 16 s → 24 s |
  | também guarda | 38% → 22% | 24% → 6% | 17 s → 35 s |

  Cavaleiro: 40 duelos idênticos aos de antes. BR (sorteia alguns bots Escudeiro), 8 seeds: fim em 8,4 min antes e depois.
  Descartado: `pace` 2,8, `error` 0,85/0,95 e golpe 0,75 (não mudam o "também guarda"); menos estocada em fresta (piora: o bot
  troca pelo mordschlag). Escudeiro × Escudeiro ficou longo (média ~73 s; 4 de 100 não acabam em 180 s).
- **Shaders recompilados por troca** (WebGL2 por software; antes, na 2ª volta ou na 1ª onde há *; depois, da 2ª em diante):

  | troca | Mínimo | Baixo |
  |---|---|---|
  | menu ↔ lição | 17 → 0 | 17 → 0 |
  | menu → duelo · revanche | 20 → 0 | 23 → 0 a 2 |
  | menu → times | 28 → 0 ou 1 | 38* → 0 |
  | menu → BR | 35* → 0 ou 1 | 79* → 0 a 2 |
  | duelo, times ou BR → menu | 17 → 0 | 17 → 0 |

  Total vivo estável (Mínimo 86, Baixo 190). Vazava uma geometria vazia por partida no vale; o primeiro escudo que aparecia
  compilava no meio da luta.
- **Revisão independente** achou o pulo da câmera ao destravar, o B perdido em recarga, mira, rolagem e atordoamento, o aviso
  de bandagem a cavalo e o dano do virote na placa sem a perfuração dele (ficha: 21 → 48).
- **Tela branca no BR** (prints `br-muralha` e `br-fogo-perto`, desde a tela de carregamento): tempo de quadro negativo.
- **Conferido:** 146 cenas no Baixo sem erro no console; 518 testes; online sem divergência em duelo, times e BR (com B e H
  apertados à toa e bots Escudeiro); 12 cenas de luta acertadas (a luta acabava antes do momento da foto).
- **Conferir no PC:** a mira travada (clicar parado acerta o peito) e o ritmo do Escudeiro; tamanho da seta do corte e do
  "Aparar"; voltar do treino ao menu e a revanche, com e sem `?manter=0` (a tela de carregamento deve sumir ou só piscar);
  em WebGPU, `?backend=webgpu&manter=1`: menu, duelo, menu, BR com o console aberto. Se estiver bom, ligar por padrão em
  `Gfx.init`. O painel de teclas curto vale para quem não concluiu as 11 lições (Opções → Completo volta ao de antes).
- **Sobrou:** escolhidos à mão, besteiro e arqueiro ainda são duros no Escudeiro para quem só aperta botões (morre antes de
  20 s em 75% e 50%, 16 lutas cada); layout para celular ficou de fora. No SwiftShader uma troca em 36 levou 12,6 s com só 2 s
  de carga, sem etapa que explique; não se repetiu em 26 seguidas.

## Luz e materiais no Mínimo (26/12/2026)
Pedido do dono, a partir de um vídeo com doze efeitos: o jogo bonito **no Mínimo**. Regras e motivos em DECISOES "Luz e
materiais no Mínimo". O que cada conceito virou, do Mínimo ao Ultra:

| no vídeo | aqui |
|---|---|
| ruído procedural | manchas do chão, tijolo e tábua com tom próprio, nuvens, serra, brasas, tudo de uma textura só de ruído |
| relevo, aspereza, oclusão | uma textura só com os três, em tudo; oclusão do cenário assada no mapa de luz; GTAO do Médio para cima |
| sombra macia do sol | cenário assado no carregamento; gente, cavalo e objeto solto em mapa de sombra, com a borda que abre |
| luz que atravessa | folha, grama, pano do estandarte, pele, crina e carne |
| reflexo no plano | chão molhado do pátio (cena redesenhada) e rio (quadro anterior) |
| cáustica | leito e margem do rio |
| contorno contra a luz | gente, armadura, cavalo e água |
| névoa com volume | mais densa no fundo do vale, dourada contra o sol, com raios |
| brilho das luzes | chama, janela, brasa e sol vazam em três tamanhos |
| curva de filme ACES | todos os presets, com o mesmo tratamento de cor |

- **Arquivos novos em `src/render/`:** `light.ts` (atmosfera, mapa de luz, tochas, `LiteMaterial`), `lightbake.ts`, `post.ts`,
  `mirror.ts`, `peaks.ts`, `shadowproxy.ts`, `layers.ts`. Teste em `tests/luz.test.ts`. Prints novos: `rio`, `rio-noite`, `borda`.
- **Custo** (960×540, resolução travada, WebGL2 por software, ms por quadro; vale a proporção, não o número):

  | cena | antes | depois | depois sem MSAA |
  |---|---|---|---|
  | BR, Mínimo | 90 | 144 | 113 |
  | pátio com chuva, Mínimo | 50 | 114 | 91 |
  | BR, Baixo | 379 | 326 | 261 |

  O Baixo antigo dava 35 a 45 fps no PC do dono; o Mínimo novo custa 38% dele, o que projeta uns 10 ms por quadro. O Baixo
  ficou mais leve que o antigo. O que mais ajudou, medido: luz da folhagem no vértice, efeito sem conta de luz (o three a
  montava e jogava fora), sombra de peça opaca com um shader só.
- **Entrada na partida** (Mínimo, por software): duelo 3,3 → 4,4 s, BR 6,8 → 8,6 s, sem travada visível. Menu todo pronto em
  ~21 s (eram ~11): são 72 shaders no lugar de 60 e o dobro de código; numa placa de verdade compila em paralelo e fica em
  cache. Trocar de partida recompila 0 shaders da 2ª volta em diante.
- **Defeitos antigos que apareceram:** fumaça e poça de sangue com riscos pixelados (o número da figura no atlas era
  interpolado e virava 1,9999 na borda do triângulo); chuvisco do GTAO nos objetos distantes; a grade da repetição visível no
  calçamento e no chão (as texturas não emendavam); no Alto e no Ultra, capim, folha e estandarte eram tratados como se
  voassem pela tela (o three media o movimento a partir da malha crua): saíam borrados e rasgados em volta das fogueiras.
- **Execução com adaga:** a mão da arma aparecia solta no ar, 16 a 45 cm fora do pulso, a execução inteira. A troca da espada
  pela adaga mudava só a forma da mão; agora refaz o ragdoll, como a troca normal (1/2/3). Teste em `armas-mao`. A cena
  `exec-decap` dos prints voltou a executar (o executor anda até a vítima).
- **Dentro do fogo do BR:** vista de fora, a muralha acabava num corte reto de cima a baixo (o anel visto de lado); agora as
  línguas rareiam até sumir, e a chama do corpo colada na câmera não vira mais um retângulo amarelo. As cenas `br-fogo` e
  `br-resultado-540` punham o jogador dentro da montanha, aonde ninguém chega (anda-se até ~308 m do centro; ali o chão
  desenhado é o da sim); usam `zs=0.2` e ficam no vale.
- **Chuva no Alto e no Ultra:** o filtro temporal dá uns 5% de peso ao quadro de agora e apagava tudo o que é fino e veloz:
  chuva, respingo, faísca, rastro da espada, brasa do mago. Esses efeitos agora se marcam (`effectOutputs(quick)`, no canal azul
  da velocidade) e ali vale o quadro de agora. Os outros presets nem compilam essa saída.
- **Pátio:** a grade do portão sul era uma chapa clara manchada e o poço, um bloco de pedra: viraram grade de ferro e poço de
  boca redonda com tampa. A colisão não mudou; a câmera bate num anteparo invisível em vez de passar entre as barras.
- **WebGPU sem placa de vídeo:** `scripts/webgpu.ts` compila cada shader, cria os pipelines e valida os comandos na nuvem (o que
  derrubava o aparelho por software era a apresentação na tela, trocada por uma textura). 18 cenas no Alto e no Ultra, que são
  os que usam WebGPU por padrão, e quatro no Mínimo e no Médio: 0 recusas. Com `--foto` ele desenha: pátio e rio saem iguais
  aos do WebGL2, com o reflexo do lado certo.
- **Prints:** `shots/` refeito nos quatro presets com a versão final, agora com o Mínimo; antes e depois em `shots/luz-minimo/`.
- **Conferido:** 149 cenas no Mínimo e 149 no Baixo sem erro no console; quatro modos em duas voltas sem recompilar shader nem
  vazar textura; troca de preset no meio da partida.
- **Conferir no PC:** fps no Mínimo com o F3 no pátio com chuva, no BR e numa batalha de times (a resolução desce sozinha se
  faltar folga; o que não pode é ficar na imagem seca); se o Baixo agora segura 60; a primeira abertura depois da
  atualização, que compila tudo de novo; Alto e Ultra, que usam WebGPU se o navegador tiver.
- **Sobrou:** o custo do MSAA e do espelho numa placa de verdade não foi medido (`?msaa=0` e o F3 comparam); se um deles pesar,
  é o primeiro corte.
