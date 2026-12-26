# Juízo de Aço: prompt de construção

Você vai construir do zero **Juízo de Aço**, um jogo de navegador: battle royale de cavaleiros em armadura de placa,
com combate de espada baseado em física (ragdoll ativo), gore e gritos de dor, num vale aberto e sombrio.
Uso pessoal do dono, sem distribuição. Jogo original: segue o gênero (combate físico de cavaleiros + battle royale)
sem copiar nome, personagens, arte, mapas, sons ou música de jogo existente.

**Trabalhe de forma autônoma até a última fase. Não pare para perguntar.** Em decisão de gosto, escolha o que deixa o jogo
mais brutal, legível e satisfatório, e registre em `docs/DECISOES.md`. O único bloqueio aceito é asset que só o dono pode
baixar, e mesmo aí siga com placeholder (veja Assets).

**Sessão na nuvem** (Claude Code remoto): container Linux efêmero, sem GPU (4 vCPU, Chromium + Playwright já instalados),
rede restrita a uma allowlist (npm, GitHub e afins). O trabalho só sobrevive se for commitado e enviado (push) para o branch
`claude/clever-davinci-nlvxls` de `dameness/juizo-de-aco`. O dono joga e mede no PC dele: Ubuntu, GPU integrada modesta.
Fale com o dono em português, com respostas curtas.
Primeiro passo: salve este prompt em `docs/DESIGN.md` e crie um `CLAUDE.md` curto (visão, decisões, comandos, regras).

### O que muda por ser nuvem
- **Sem GPU aqui.** Prints, vídeos e bench rodam no Chromium headless com renderização por software (SwiftShader).
  O backend WebGL2 do WebGPURenderer é o caminho garantido; WebGPU é testado se o Chromium do container expuser.
- **Bench em dois níveis.** Na nuvem, `npm run bench` mede em software e serve só para detectar piora entre fases
  (> 10% é defeito). A meta de p95 ≤ 16,7 ms no Baixo é conferida pelo dono no PC dele com `npm run bench -- --headed`;
  o resultado que ele mandar vira a linha de base de hardware em `bench/`.
- **Rede restrita.** Poly Haven e OpenGameArt não estão na allowlist: texturas são procedurais (geradas no build) e os sons
  são sintetizados. Se o dono liberar `api.polyhaven.com` e `dl.polyhaven.org` no ambiente, `npm run assets -- --polyhaven`
  baixa os CC0. Pacotes npm (ex.: ez-tree) e arquivos em GitHub funcionam.
- **Assets do dono chegam pelo GitHub.** O dono baixa (Mixamo, Sketchfab, freesound) no PC, zipa `assets/raw/` e anexa
  como asset de uma Release `assets-raw` do repositório; `npm run assets:fetch` puxa o zip pela API do GitHub e
  `npm run assets` processa. Alternativa: rodar `npm run assets` no PC do dono e commitar `public/assets/`.
- **Entrega.** Cada fase termina com commit, tag e push. Os prints vão para `shots/` (JPG leves, commitados) para o dono
  ver no app. Para jogar: clonar o branch, `npm install && npm run dev`. Opcional: build publicado como artifact privado.
- **Online (F7).** O servidor Node roda em qualquer máquina com Node 22 (o PC do dono ou um VPS); na nuvem ele é testado
  com clientes headless.

## Decisões fechadas
| Tema | Decisão |
|---|---|
| Modo | Contra bots primeiro; online na penúltima fase (a arquitetura já nasce pronta para isso) |
| Combate | Física híbrida: cada cavaleiro é um ragdoll ativo. Animações (swings, cambalhotas) dão a pose-alvo, motores das juntas perseguem essa pose, e o impacto é físico (dano pela velocidade real da lâmina). O corpo cambaleia, tropeça e cai de verdade |
| Câmera | 3ª pessoa sobre o ombro, com trava no alvo opcional |
| Gore | Sangue, armadura manchada e amassada, desmembramento, decapitação, execuções |
| Armadura | Realista por região: corte resvala na placa com faísca. Mata-se com estocada nas frestas, golpe de pomo/guarda (mordschlag) ou depois que a peça quebra |
| Armas | Só espadas, mais a adaga inicial |
| Partida | 16 cavaleiros, ~7 min, vale de ~0,3 km² jogáveis (raio 300 m) |
| Mapa | Castelo em ruínas num vale, vila queimada e floresta |
| Clima | Começa num entardecer cinzento e vira noite de chuva, raios e tochas conforme a zona fecha |
| Zona | Muralha de fogo fechando rumo ao castelo |
| Loot | Nasce de gibão com uma adaga; acha armas e peças de armadura por nível em baús e no chão; saqueia os mortos pelo painel de inventário (estilo PUBG) |
| Áudio | Pacotes livres + processamento (variação, voz abafada no elmo, reverb) |
| Hardware | Presets de Baixo a Ultra. O Baixo precisa dar 60 fps no PC do dono |
| 1ª entrega | Duelo 1x1 brutal e polido, antes do battle royale |

## Stack
- Vite + TypeScript (strict). `three` com `three/webgpu` (WebGPURenderer + TSL). No Ubuntu o browser pode não ter WebGPU:
  o backend WebGL2 do mesmo renderer é o caminho principal dos presets Baixo e Médio. Teste os dois (`forceWebGL`).
- Física: `jolt-physics` (WASM). Use o Ragdoll do Jolt com motores levando à pose (há exemplo de ragdoll no JoltPhysics.js).
  Se faltar algum binding, use constraints SwingTwist/Hinge com motor de posição. Locomoção com CharacterVirtual.
- Áudio: Web Audio API direto, sem engine de áudio.
- Testes: vitest para lógica e simulação em Node; Playwright para prints, vídeo e benchmark.
- Dependência nova só se poupar semanas (ex.: `@gltf-transform/cli` para comprimir, ez-tree para árvores).
  Nada de framework de ECS, state manager ou UI: a UI é DOM/CSS simples.

## Arquitetura (o mínimo que sustenta o online)
- `src/sim/`: simulação pura (física, combate, dano, IA, regras do BR), com passo fixo de 60 Hz e sem importar three.js.
  Roda no browser e em Node (testes e o servidor futuro).
- Todo cavaleiro é dirigido por um `InputFrame` por passo: mover, olhar, atacar, guardar, rolar, empunhadura, interagir.
  Jogador, bot e, depois, a rede só produzem InputFrames.
- `src/render/` lê o estado da sim e desenha, interpolando entre passos. Ao lado ficam `src/audio/` e `src/ui/`.
- Conteúdo é dado: espadas, peças de armadura, níveis, loot e vozes ficam em `data/*.json`.
- Seed por partida. A sim deve ser determinística o bastante para reproduzir um bug com o seed e o log de inputs.

## Combate físico
- A pose-alvo vem do mixer de animação num esqueleto "fantasma", e o ragdoll a persegue com motores. A força dos motores
  cai quando o cavaleiro leva golpe (cambaleia) ou perde o equilíbrio (cai, ragdoll total). Ela volta ao levantar, com uma
  animação que parte da pose no chão (de bruços ou de costas).
- Locomoção: uma cápsula CharacterVirtual carrega o quadril por uma mola. Quando o cavaleiro é derrubado, a mola solta.
- Lâmina: uma forma física presa à mão. A detecção varre vários pontos do fio entre a posição anterior e a atual, para não
  atravessar nada a 10 m/s. Dano = f(velocidade do ponto de contato, ângulo do fio, tipo, região, armadura, qualidade da espada).
- Tipos de golpe: corte, estocada e mordschlag (segurar pela lâmina e usar a cruz como martelo, que amassa o elmo e atordoa).
  Empunhaduras: normal, meia-espada (estocada precisa nas frestas) e mordschlag.
- Guarda e parry: segurar o botão = guarda (bloqueio físico com a lâmina, custa stamina). Apertar no tempo certo = parry
  (desvia e abre o inimigo). Choque de lâminas dá faísca e recuo.
- Stamina e peso: a armadura pesa. Com placa completa a cambalhota é mais lenta e cara, mas possível, e tem uma janela curta
  de invencibilidade.
- Equilíbrio: golpes fortes, chutes e quedas tiram equilíbrio. Zerou, o cavaleiro cai.
- Controles base (ajuste se achar algo melhor): WASD; Shift corre; Espaço faz cambalhota na direção; botão esquerdo corta
  (segurar carrega; a inclinação da câmera dá a altura do golpe; o lado alterna no combo e segue a tecla de direção); R estoca;
  botão direito guarda/parry; F troca a empunhadura; Q chuta; botão do meio trava no alvo; E interage, abre o baú ou o
  corpo, pega o item do chão ou executa; I abre o inventário.
- Sensação (prioridade máxima): hitstop de 40 a 90 ms nos golpes pesados, tremor de câmera, faísca com flash de luz, recuo da
  arma quando resvala, câmera lenta curta em morte e execução, som em camadas. Golpe no elmo deixa zumbido no ouvido e visão
  turva por alguns segundos.

## Dano e armadura
- Regiões do corpo: cabeça, pescoço, tronco, virilha; e, de cada lado, braço, antebraço, mão, coxa, canela e pé.
- Camadas: gibão acolchoado < cota de malha < placa. Peças de loot: elmo, peitoral, braços, manoplas e pernas.
- Cada peça tem cobertura, frestas (visor, axila, cotovelo, virilha, atrás do joelho), absorção por tipo de golpe
  (corte/estocada/impacto), integridade e peso. A peça amassa de forma visível; quebrada, cai do corpo e deixa a região exposta.
- Corte na placa = faísca, amassado e pouco dano. Estocada na fresta = dano alto e sangramento. Em carne exposta, o corte
  decepa quando a velocidade passa do limiar daquela região.
- Efeitos: sangramento (a vida cai até estancar ou matar); perna ferida manca; mão cortada larga a espada; dano em cabeça
  e pescoço é crítico.
- A tabela de dano fica em `data/` e tem teste no vitest cobrindo todos os casos acima.

## Brutalidade
- Sangue: partículas na GPU (jato, gotas, névoa); decals no chão e nas paredes; máscara de sangue pintada na armadura no
  ponto do golpe (render-to-texture por cavaleiro); respingo na tela quando perto; poça embaixo de quem sangra.
  A chuva lava o sangue devagar.
- Desmembramento e decapitação: no corpo, o osso cortado vai a escala zero. No lugar nasce o pedaço solto (malha do segmento
  + a peça de armadura dele) como corpo físico, com coto de carne e osso e jato pulsante. O pipeline de assets prepara a malha
  dividindo-a pelo osso dominante.
- Feridos sem perna rastejam e gemem até sangrar até a morte ou serem executados.
- Execuções (E perto de um inimigo no chão ou atordoado): adaga pela fresta do visor ou da axila, ou decapitação com o montante.
  Câmera cinematográfica curta com câmera lenta, nunca mais de ~2 s.
- Gritos, por categoria: esforço (no swing), dor leve, dor forte, agonia (membro cortado), engasgo (pescoço), morte,
  respiração ofegante (stamina baixa), gemido de ferido.
  - Cada cavaleiro tem uma voz (um conjunto de sons + um pitch base). O sorteio não repete, e pitch e volume variam.
  - Elmo fechado abafa a voz: passa-baixa em ~1,8 kHz + ressonância.
  - PannerNode HRTF e reverb por área (pátio de pedra, floresta, interior).
  - Limite de vozes simultâneas, com prioridade.
- Aço e ambiente: lâmina contra lâmina, lâmina resvalando na placa, amassado, corte de carne, osso partindo, estocada furando
  malha, passos com som de armadura em lama/pedra/madeira, fogo, chuva, trovão, corvos, sinos distantes.

## Gráficos (dark realista)
- Direção de arte: paleta fria e dessaturada; o fogo laranja é a principal cor quente; sangue vermelho-escuro; metal PBR
  refletindo o fogo; névoa densa; grading com LUT; vinheta e grão leves.
- Em todos os presets: sombra do sol, céu visível e clarão das tochas assados num mapa por mundo (`lightbake.ts`), todas as
  tochas numa luz só, relevo + aspereza + cavidade em cada material, chão molhado e rio que refletem, névoa por altura com
  clarão do sol, curva de filme (ACES), vinheta e grão. Motivos em DECISOES "Luz e materiais no Mínimo".
- Presets. O padrão é o Mínimo. A resolução dinâmica segura os 60 fps; se mesmo na resolução mínima a média fica abaixo de
  ~50 fps (p95 acima de 25 ms) por 10 s, desce um preset (com aviso); no Mínimo, troca para a imagem seca.
  - Mínimo: cena a 0,5 da tela com MSAA 4×, ampliada a 0,8 seguindo as bordas; brilho das chamas e raios de sol a 1/4;
    espelho do pátio molhado na metade da resolução; sombra em tempo real só de quem se mexe (512, até 22 m).
  - Baixo: o mesmo com a cena a 0,7 e a saída na resolução da tela; sombra 1024 até 34 m; mais grama, partículas e alcance.
  - Médio: 2 cascatas com o cenário junto, GTAO em meia resolução, bloom do three, FXAA.
  - Alto: 3 cascatas de 2048, GTAO, SSR nas poças, TRAA.
  - Ultra: tudo do Alto + motion blur, DOF nas execuções, sombra das tochas, mais partículas e vegetação mais densa.
- LOD em tudo: cavaleiros (3 níveis), árvores (malha e depois impostor), construções. Instancing para grama, pedras e destroços.
- Medidor de FPS e ms no F3; seletor de preset no menu de opções.

## Mundo
- Vale de ~0,3 km² jogáveis (raio 300 m, era 430): terreno por heightmap com textura em camadas (lama, grama morta, pedra, cinza queimada), rio raso e estradas.
- Castelo em ruínas no centro-norte (pátio, muralhas quebradas, torre final), vila queimada (casas em brasa, igreja, forca),
  floresta escura (ez-tree) e campos cercados.
- Clima amarrado ao fechamento da zona: entardecer cinzento → noite com chuva, raios e tochas. A chuva molha as superfícies
  (rugosidade, poças).
- Muralha de fogo: anel que fecha em etapas para um ponto perto do castelo. Chamas em shader, brasas, fumaça e luz.
  Queima a vegetação e deixa chão de cinza. Fora do anel, dano contínuo e gritos.

## Battle royale
- 16 cavaleiros, nascendo na borda do vale.
- Saque: casas, carroças, armeiros e baús no castelo, e cadáveres (o corpo vira baú: armadura, armas, bolsa, munição e
  bandagens e elixires ficam nele até alguém pegar). Sem tempo de saque: E num baú ou corpo abre o painel na hora; E num item no chão
  pega direto; I abre o inventário com o que está perto.
- Espadas: adaga (inicial e usada nas execuções), espada de armas (uma mão, rápida), espada de mão e meia, espada longa,
  montante (lento, longo alcance, decapita). Qualidades: enferrujada, comum e fina (a fina corta melhor e quebra menos).
- Inventário estilo PUBG, num painel de três colunas: à esquerda o baú/corpo aberto e o que está no chão ao alcance
  ("Proximidades"); no meio a bolsa de 6 vagas, a munição (flechas, virotes), as bandagens (estancam o sangramento, mas
  demoram e deixam o cavaleiro vulnerável) e os elixires de ervas; à direita o equipamento: 5 peças de armadura no corpo, armas 1 e 2 e a adaga.
  - Arrastar entre as colunas move; duplo clique ou botão direito faz o movimento automático (veste ou empunha se for
    melhor, senão vai para a bolsa); arrastar para a esquerda larga no chão. Trocar põe o item velho onde o novo estava:
    pegar do chão larga o seu no chão, pegar do baú devolve o seu ao baú. Sem tempo de vestir (só o gesto, 0,5 s).
  - O que está na bolsa pesa 75% e entra no peso que afeta corrida, fôlego, rolamento e levantar.
  - Itens largados ficam no chão, visíveis (armas, armadura com a malha da peça, feixes de flechas, virotes, bandagens e
    frascos de elixir), e qualquer um pega.
  - Elixir de ervas (H; até 3; frasco de barro vidrado em verde, rolha com lacre): bebe em 1,3 s andando devagar, com a
    arma baixa e o frasco na boca. Pronto, o fôlego enche, o equilíbrio se firma e vem o vigor: 20 s com o fôlego voltando
    1,6× mais rápido (a barra fica verde) e +12 de vida aos poucos em 6 s. Golpe que fere, chute, rolar ou queda
    interrompem sem gastar o frasco. Não se bebe montado, com o vigor ainda ativo ou com fôlego e vida quase cheios.
    Sai em baús (sorteio à parte, 20–30% por recipiente, fora o armeiro; não tira a vez de outro item) e nos corpos; ninguém
    começa com ele. Bots bebem longe de todos quando estão sem fôlego ou feridos. Números em `data/damage.json` ("elixir")
    e `data/loot.json` (maxElixirs, chance por recipiente).
  - Munição sem a arma dela (flechas sem arco, virotes sem besta) só vai arrastando: o automático, o E e os bots pulam.
  - Ação recusada avisa o motivo no painel ("Bolsa cheia", "Não cabe aí", "Longe demais", "Já não está aí", "Aljava
    cheia", "Sem arco: arraste para levar"…).
  - Com o painel aberto o cavaleiro anda a meia velocidade e não ataca; fecha com E, I, Tab ou Esc, ao apanhar, cair,
    montar ou se afastar 2,5 m.
  - Cada ação vai na entrada (InputFrame) e a sim valida: vale igual para jogador, bot e online.
- Bots usam a mesma interface de InputFrame.
  - IA de BR por utilidade: saquear, ir para a zona, caçar, fugir com pouca vida, entrar na briga dos outros.
  - IA de duelo: lê a guarda e a armadura do inimigo, mira nas frestas, finta, rola e faz parry. A dificuldade muda o tempo
    de reação e o erro.
- LOD de física: até ~4 ragdolls ativos completos perto da câmera; mais longe, animação com cápsulas de acerto; muito longe,
  sim simplificada. A troca não pode dar pulo visível.
- Fim de partida: espectar quem te matou; tela de resultado (posição, abates, regiões atingidas, como morreu);
  kill feed ("A decapitou B").

## Assets
Na F0, escreva `docs/ASSETS.md` com a lista exata do que o dono baixa, de onde, com quais opções e em que pasta solta
(`assets/raw/...`). O script `npm run assets`:
- converte FBX em GLB (FBX2glTF, ou o Blender CLI se houver);
- redimensiona e comprime (gltf-transform, KTX2/meshopt);
- divide as malhas pelo osso dominante;
- gera `public/assets/`.

Rode o script de novo a cada fase: o que chegou entra, o que falta continua em placeholder.
- O dono baixa (precisa de login):
  - Mixamo: auto-rig do cavaleiro e as animações de espada, todas no mesmo esqueleto, a 30 fps e sem skin ("without skin"):
    idle, andar, correr, strafe, cortes, estocadas, golpes carregados, cambalhotas nas 4 direções, esquivas, reações a golpe,
    quedas, levantar, rastejar ferido, morte e apunhalar.
  - Cavaleiros em armadura de placa: Sketchfab CC-BY ou Fab grátis, com licença que permita uso fora da Unreal.
    De preferência com as peças separadas.
  - Kits de castelo e vila medieval (Fab ou Sketchfab).
  - Gritos e golpes do freesound.org (CC0 ou CC-BY).
- A sessão baixa sozinha (sem login), dentro da allowlist da nuvem: pacotes npm (ez-tree para árvores procedurais) e
  arquivos do GitHub. Poly Haven e OpenGameArt ficam opcionais (só se o dono liberar os hosts); sem eles, texturas
  procedurais e sons sintetizados.
- Placeholders enquanto falta algo:
  - cavaleiro procedural de placas metálicas PBR sobre um esqueleto simples (pode começar com o Xbot dos exemplos do three.js);
  - cenário de blocos com materiais do Poly Haven;
  - sons sintetizados mínimos.
- `docs/CREDITOS.md` com o autor e a licença de cada asset. `assets/raw/` fica fora do git.

## Fases
Cada fase termina com commit, tag, prints e notas em `docs/DIARIO.md`. Só avance com os testes passando.
- **F0 Fundação:** projeto, loop de passo fixo, sim separada, Jolt carregando, presets, F3, scripts de teste/prints/bench,
  `docs/ASSETS.md`, `CLAUDE.md`.
- **F1 Cavaleiro:** ragdoll ativo seguindo a animação, locomoção, câmera, cambalhota, cair e levantar, armadura por peça.
- **F2 Combate:** espada física, tipos de golpe, empunhaduras, guarda/parry, stamina, equilíbrio, chute, armadura por região,
  faíscas, amassados, hitstop.
- **F3 Brutalidade:** sangue, desmembramento, decapitação, rastejar, execuções, áudio completo.
- **F4 Duelo 1x1 (primeira entrega, tag `v0.1-duelo`):** pátio do castelo à noite com chuva e tochas, bot duelista, menu sombrio,
  HUD (silhueta do corpo com as regiões feridas, stamina) e revanche. Polir a sensação aqui antes de seguir.
- **F5 Mundo:** vale completo, clima, LOD, vegetação, streaming, presets validados no bench.
- **F6 Battle royale (tag `v0.2-br`):** 16 cavaleiros, loot, inventário, muralha de fogo, IA de BR, LOD de física, espectar,
  fim de partida.
- **F7 Online (tag `v0.3-online`):** servidor Node autoritativo rodando a mesma sim (Jolt em Node), WebSocket, predição do próprio
  cavaleiro e interpolação dos outros, salas por código, bots completando as vagas.
- **F8 Polimento:** o que mais melhorar a sensação; mais variedade de animações, gritos e VFX; otimização.

## Validação autônoma (sem o dono olhando)
- `npm test`:
  - tabela de dano e armadura;
  - ragdoll parado 10 s sem cair nem explodir;
  - cambalhota termina em pé;
  - 100 duelos bot×bot em Node, sem NaN, com duração média de 20 a 90 s e vitórias dos dois lados;
  - partida BR headless acelerada com 16 bots termina com 1 vencedor em menos de 15 min de jogo.
- `npm run shots`: o Playwright abre cenas fixas (duelo, golpe congelado no impacto, decapitação, vila em chamas, castelo à
  noite, menu) nos presets Baixo e Ultra e salva em `shots/`. Abra e olhe as imagens a cada fase. Se parecer feio, genérico ou
  "low poly de jogo de celular", refaça antes de avançar.
- Animação: grave clipes curtos (Playwright recordVideo) e extraia quadros com ffmpeg para conferir swings, cambalhotas e quedas.
- `npm run bench`: o Playwright percorre um caminho fixo de câmera com 16 cavaleiros em cada preset e grava ms/quadro
  p50/p95 em `bench/`. Na nuvem roda headless em software (linha de base para regressão: piora de mais de 10% entre fases é
  defeito). No PC do dono, `npm run bench -- --headed` usa a GPU real: no Baixo, o p95 precisa ser ≤ 16,7 ms.
- O console do browser não pode ter erros em nenhuma cena.

## Ao fim de cada fase, para o dono
Resumo curto em português:
- o que já tem;
- como rodar: `git clone` do repositório, `git checkout claude/clever-davinci-nlvxls`, `npm install && npm run dev` e abrir
  http://localhost:5173;
- o que falta baixar, se faltar;
- guia de teste objetivo: o que tentar no duelo e no BR, e o que reportar (FPS no preset Baixo, golpes que pareceram errados).
