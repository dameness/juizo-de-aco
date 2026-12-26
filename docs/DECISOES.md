# Decisões de gosto e de engenharia

Registro das escolhas feitas sem consultar o dono (prompt: autonomia total). Mais recentes no fim.

## F0
- **Nuvem.** A sessão roda num container sem GPU: prints e bench usam WebGL2 + SwiftShader. O WebGPU do Chromium headless
  perde o device no SwiftShader, então a automação força `backend=webgl2`; o jogo tem fallback automático WebGPU→WebGL2.
  (Desde 26/12 `scripts/webgpu.ts` confere os shaders em WebGPU sem placa: o que derrubava o device era a apresentação na tela.)
- **Jolt `wasm-compat`** (WASM embutido em base64) em vez do `.wasm` separado: mesmo import no Node e no Vite, sem
  configurar caminho de arquivo. Custo: ~1,5 MB a mais no bundle, aceitável.
- **Texturas procedurais geradas no build** (`predev`/`prebuild`) em vez de baixadas: Poly Haven fora da allowlist.
  PNG próprio (encoder com zlib do Node), ORM empacotado como no glTF (R=AO, G=rugosidade, B=metal).
- **Grading:** LUT 3D procedural (sombras azul-esverdeadas, altas âmbar, saturação 62% exceto laranjas do fogo, curva S).
  FXAA roda antes do LUT (a ordem inversa dá tela preta no WebGL2).
- **Tone mapping AgX** (segura melhor o fogo estourado que o ACES, sem puxar para o laranja).
- **Presets:** Baixo/Médio usam WebGL2 por padrão (Ubuntu sem WebGPU); Alto/Ultra pedem WebGPU se existir.
- **Convenção do esqueleto:** Y para cima, cavaleiro olha para +Z, lado direito em −X; repouso com todos os ossos em
  identidade (braços caídos). Facilita autoria procedural de poses e o mapeamento osso → região de dano.

## F1
- **Ragdoll ativo híbrido.** Motores de posição nas juntas (alvo = rotação local da pose fantasma), mola de velocidade na
  pelve até o alvo, compensação de gravidade proporcional à força (`1 − 0,85·força`) e uma "mão de deus" fraca em todos
  os ossos (12 % em pé, 55 % na cambalhota, ~35 % ao levantar). Sem ela a pelve sozinha não consegue girar o corpo todo
  (o solver divide o momento com os 16 outros corpos) e o cavaleiro inclina 13° e não volta.
- **Pernas em pé não colidem com o chão** (camada `L_LIMB`): o chão é da cápsula CharacterVirtual; pés animados por IK.
  Pés físicos arrastando no chão derrubavam o cavaleiro ao andar. Caído/levantando (2ª metade) as pernas voltam a colidir.
- **Jolt:** no SwingTwist, `NormalHalfConeAngle` limita a rotação em torno do eixo do plano (o contrário do nome). Corpos
  do ragdoll nunca dormem (dormir e acordar dava solavanco de 14 cm).
- **Atrito do ragdoll 0,08 durante a cambalhota** (bola de 0,5 m girando 2π em ~2 m precisa escorregar) e 0,9 ao levantar.
- **Cambalhota:** direção pela entrada relativa à câmera; sem entrada, para trás (recuo defensivo). Duração 0,72+0,3·peso,
  distância 2,7−0,6·peso, invulnerável ~0,24−0,1·peso s logo após começar, custo 16+14·peso de vigor.
- **Visual procedural por peça** (não há modelo do dono ainda): tornos com seção elíptica, quilha e faixa angular, juntados
  por material numa malha com skinning rígido (1 draw call por material por cavaleiro: aço, malha, pano, couro, pele…).
  Placas são rígidas por osso (como na vida real); pano/saia misturam pelve↔coxa.
- **Cores heráldicas** por cavaleiro (tabardo na loriga, pano da brigantina, faixa na cintura da couraça) para ler quem é
  quem de longe no BR.
- **Câmera:** ombro direito, 2,5 m, trava de alvo no Tab ou botão do meio; colide com o cenário (não com cavaleiros).

## F2
- **Dano pela velocidade real da lâmina.** 8 pontos no gume + guarda + pomo, varridos do passo anterior ao atual contra
  as cápsulas de carne da vítima, infladas pela espessura da armadura (placa 3,5 cm, malha 2,2 cm, gibão 1,6 cm). A
  velocidade é a do ponto relativa ao osso atingido; se a física já freou a lâmina no contato, vale a do passo anterior.
  A espada é parte do corpo físico da mão: ela bate, resvala e trava de verdade (inclusive na lâmina do outro).
- **Tabela de dano em `data/damage.json`** (testada em `tests/dano.test.ts`): E = (v/vRef)^expo, por tipo (corte,
  estocada, contusão, chute), arma, afiação, carga, região e camada. Placa resvala corte (faísca, amassado, quase sem
  dano); a morte em armadura vem pela fresta (visor, axila, virilha, dobra do cotovelo, atrás do joelho), pelo
  mordschlag na cabeça (atordoa e zumbe) ou depois que a peça quebra (integridade por região; a peça some do corpo).
- **Velocidades calibradas pelo real:** corte de espada longa ~15–20 m/s na ponta, montante ~13–15 (mais pesado),
  estocada 5–8 m/s. Golpe dura ~0,36 s/velocidade da arma; armado 0,34 s (0,22 em combo).
- **Gume:** no golpe intencional o pulso corrige o gume (alinhamento mínimo 0,85). A trajetória física desvia um pouco
  do fantasma no pico e, sem isso, metade dos cortes saía de chapa. Acertos acidentais (lâmina parada, recuo) podem
  pegar de chapa e viram pancada fraca.
- **Guarda que lê a ameaça.** Segurando o botão direito, depois de 0,1 s de reação a guarda vai para a altura e o lado do
  golpe que vem (alto vertical = lâmina atravessada acima da testa; diagonal alto = lâmina em pé no ombro ameaçado;
  meio = lâmina em pé no quadril do lado; baixo = ponta para baixo e para fora). Guarda segurada bloqueia ~7 de 8 cortes
  num teste com todas as alturas e lados; bloqueio custa vigor proporcional ao impulso e sem vigor a guarda quebra.
- **Parry = apertar a guarda nos 0,25 s antes do impacto.** O atacante fica aberto 0,75 s e o defensor ganha 0,7 s de
  contra-ataque 20 % mais rápido. Guarda atrasada (~0,17 s) do lado errado não chega a tempo — de propósito.
- **Guarda de repouso fora da linha** (ponta para a frente e para baixo, à direita): sem segurar o botão direito o corpo
  fica aberto. Com a ponta na linha central as estocadas eram desviadas sozinhas e ninguém acertava ninguém.
- **Chute (Q) quebra a guarda** (0,7 s sem guarda, equilíbrio ×1,5) e empurra; é a resposta a quem só defende.
- **Finta:** guarda durante o armado cancela o golpe (custa 5 de vigor).
- **Empunhaduras (F):** normal → meia-espada (só armas de duas mãos; estocada precisa, ×1,3 em fresta) → mordschlag
  (segura pela lâmina; a cruz e o pomo viram martelo ×1,35, atordoam através do elmo). A forma física da espada na mão
  é trocada (invertida no mordschlag) e o render gira a malha igual.
- **Hitstop:** o golpe do atacante congela 35–140 ms no impacto (na sim, por cavaleiro). Offline, impactos do jogador
  fazem câmera lenta curtíssima (0,05 s a 30 %; pesados 0,13 s a 12 %; parry 0,12 s a 18 %) e tremor de câmera.
- **Faíscas** como riscos aditivos em HDR (o bloom pega) + um clarão de luz pontual que vive ~90 ms. **Sangue** como
  gotas instanciadas esticadas pela velocidade (1 draw call). Amassados afundam a malha da placa no ponto do golpe
  (normal inclinada para o centro); arranhões clareiam o aço; sangue escurece e avermelha os vértices.
- **Resolução dinâmica não pisca mais:** trocar a escala limpava o canvas depois do desenho (quadro preto a cada 2 s
  quando o FPS caía). Agora o redimensionamento acontece logo antes do próximo desenho.

## F3 Brutalidade
- **Execução roteirizada, caminho físico.** O golpe final mata sempre no clímax (não depende da física achar a fresta),
  mas a mão vai por IK até o osso real da vítima e a lâmina física faz o caminho; sangue e eventos saem do ponto real.
- **Tipos.** Arma com `decap` (montante) decapita. Senão saca a adaga: visor se a vítima está de costas, axila se está de
  bruços ou atordoada em pé (cai no começo da execução). Depois volta à espada que estava na mão.
- **Onde o executor fica.** Ao lado do corpo ou além da cabeça, o lado mais perto dele; nunca em cima (pisar empurrava o
  ragdoll e o alvo fugia).
- **Câmera.** Adaga: de frente para o executor, por cima da vítima. Montante: de perfil (a lâmina desce no quadro).
  Câmera lenta 0,42× por 0,3 s quando a lâmina entra → ~1,9 s no total. Respingo na tela é menor nesse plano.
- **Desmembramento.** O pedaço já é corpo físico desde a F2 (a subárvore do ragdoll solta, com a malha skinada junto),
  então não precisa escalar osso a zero nem dividir malha no placeholder procedural. Cotos de carne com osso nos dois
  lados do corte. Com o modelo baixado, o `npm run assets` divide pelo osso dominante (já previsto).
- **Sangue na armadura por vértice**, não render-to-texture: o cavaleiro procedural não tem UV única, e pintar vértice
  por marca custa zero por quadro. Revisitar quando o modelo baixado chegar.
- **Decalques instanciados** (1 draw call): respingos no chão e nas paredes (caixas do cenário), poças que crescem com o
  sangue perdido, secam (escurecem) em ~90 s e a chuva lava (`gore.rain`, ligado ao clima na F4).
- **Respingo na tela** em DOM/canvas 2D à meia resolução: custo zero quando não há sangue; só bem perto ou sendo a vítima.
- **Sons sintetizados** (formantes para as vozes, síntese modal para o aço, ruído filtrado para carne/chuva/fogo):
  o freesound está fora da allowlist. Os samples do dono entram sozinhos pelo manifest do `npm run assets` (pasta =
  categoria). `npm run sons` grava prévias WAV em `sons/` para comparar.
- **Vozes.** 4 atores × altura base por cavaleiro; tomadas sorteadas sem repetir; elmo fechado = passa-baixa 1,8 kHz +
  ressonância em 720 Hz. Limite 6 vozes (Baixo) / 10, por prioridade (morte/agonia > engasgo > dor forte > dor leve >
  esforço/gemido > respiração) e distância; um grito por cavaleiro por vez. Decapitado não grita; adaga no visor ou na
  axila = engasgo.
- **Golpe no elmo:** zumbido (4,10 + 4,17 kHz, batimento), mundo abafado (passa-baixa até 700 Hz) e visão turva (blur CSS
  no canvas, custo zero parado) enquanto durar o `ring`.
- **Reverb por área** com resposta ao impulso gerada: pátio 1,9 s claro, floresta 1,1 s escuro, interior 0,8 s, aberto 0,6 s.
- **Gemidos** de quem rasteja ou está caído sangrando a cada 2,4–4,6 s; respiração ofegante abaixo de 22 de vigor.

## F4 Duelo 1x1
- **IA de duelo lê o estado da sim com atraso**, não o futuro: um anel de "fotos" do adversário com a reação da
  dificuldade (Escudeiro 0,42 s, Cavaleiro 0,28, Campeão 0,19, Carrasco 0,13). Erro de mira, de altura e de tempo
  escala com a dificuldade (0,6 / 0,34 / 0,16 / 0,06). Mesmo `InputFrame` do jogador: o bot não tem atalhos. O Escudeiro
  também golpeia mais devagar e pune menos (ver "Jogador novo").
- **Escolha do golpe pelo valor esperado**: para cada técnica (cortes alto/médio/baixo/vertical, estocada no visor,
  rosto, garganta, peito, virilha, mordschlag, chute) estima o dano atravessando as camadas de armadura da região
  e as frestas, e pesa pela guarda que ele vê. Contra placa completa estoca nas frestas; contra gibão corta.
- **Ritmo**: alterna "observar" (circula na borda do alcance, espera abertura) e "pressionar" (fecha e ataca), com
  janelas sorteadas por estilo (agressão, gosto por estocada, chute, finta). Pune golpe que errou (recuo do outro),
  cancela o próprio armado para defender, finta (arma e cancela), rola para fora de golpe pesado, apara no tempo
  quando lê o golpe vindo; mantém a guarda escolhida por um tempo (sem tremer de quadro em quadro).
- **Enfaixar** (B, um toque): 2,4 s parado-lento, corta 85% do sangramento (zera se já é pouco), 2 bandagens. Dano maior
  que 2 interrompe sem gastar. No meio de um golpe o pedido espera (ver "Jogador novo"). O bot recua para fora do alcance e enfaixa quando sangra muito.
- **Fenda do visor só aceita ponta**: corte que passava pela fenda matava placa completa com um golpe; agora só
  estocada entra (`point` no `armor.json`).
- **Garganta furada**: crítico do pescoço 45 → 58. Abaixo disso a estocada na garganta não matava e o duelo virava
  sangramento lento.
- **Acertos aplicados juntos no fim do passo** (os dois cavaleiros podem se acertar no mesmo quadro, sem vantagem
  para quem é processado primeiro).
- **Mordschlag**: pose nova (arco de cima, pomo/guarda à frente), golpe mais lento e com assistência de velocidade
  (feed-forward da pose anterior): antes ficava curto e nunca acertava.
- **Estocada**: armado mais plano e no eixo do corpo; a guarda contra estocada fica na linha central.
- **100 duelos bot×bot no teste**: média 20–90 s, vitórias dos dois lados, sem NaN, frestas e aparos acontecendo.
- **Pátio do castelo**: quadra de pedra, fachada da menagem com janelas acesas e estandartes, muralhas com ameias,
  torres, portão com grade, galeria de madeira, brecha em ruínas, poço, carroça, caixas, 2 braseiros e 11 tochas.
  Raio de luta 9,5 m. Noite de chuva fixa (a sim decide os raios pela seed).
- **Chuva na GPU**: riscos e respingos calculados no shader numa caixa que segue a câmera (as gotas ficam paradas no
  mundo); molhado global abaixa a rugosidade e escurece. Raio = dois clarões no céu/névoa/luz + trovão atrasado pela
  distância (o atraso vem da sim).
- **Fogo na GPU**: línguas e brasas em quads instanciados (nascem, sobem e morrem pelo tempo, sem CPU).
  Luz falsa (mancha aditiva na parede e no chão) para as tochas que não ganharam luz real (Baixo: 4 luzes).
- **Efeitos transparentes não escrevem nos alvos extras** (normal, velocidade, metal/rugosidade): sem isso o AO/SSR
  desenhava quadrados cinzas em volta do fogo no Ultra.
- **Câmera travada**: mais perto (1,75 m) e mais de lado (1,2 m) que a livre, olhando para o adversário com ele um
  pouco à direita do centro: na distância de duelo o próprio corpo escondia o inimigo.
- **Indicador de altura** discreto à direita do centro: a inclinação da câmera escolhe o corte (alto/meio/baixo/
  vertical) e o alvo da estocada (rosto/garganta/peito/virilha); o texto mostra os dois.
- **HUD**: silhueta por região (cor da camada de fora: placa/malha/gibão; vai para o vermelho com o dano acumulado
  e escurece decepada), vida, vigor (amarelo quando baixo ou com a guarda quebrada), sangramento, bandagens, arma e
  empunhadura; o adversário no topo com nome, dificuldade, vida e silhueta pequena. Avisos curtos (Aparado!, Na
  fresta!, Guarda quebrada, Desarmado). Fim: Vitória/Morto, causa, duração e números; R revanche, Esc menu.
- **Revanche** mantém o adversário (nome e armadura) e muda a seed.
- **Menu**: título em Cinzel, texto em EB Garamond (OFL, em `public/fonts/`), escuro com o pátio ao fundo e dois
  campeões duelando de verdade (bots), câmera girando devagar. Battle royale e online aparecem "em breve".
- **Pausa** quando o mouse solta (Esc/alt-tab) — o duelo é offline, pausar é honesto.

## F5 Mundo
- **Vale de 1020 m** com heightfield 256×256 (célula ~4 m). O Jolt usa blocos de 2 células (era 4): erro do colisor
  contra `heightAt` < 5 cm, os pés não afundam nem flutuam no declive.
- **Terreno em chunks de 32 células** com 4 LODs (passo 1/2/4/8 a 70/170/340 m × `lodBias`), saias contra frestas e no
  máximo 3 chunks construídos por quadro (streaming sem engasgo). LOD fino que ficou longe é descartado depois de ~20 s.
- **Splat por altura**: lama, grama morta, pedra e cinza misturadas pela altura da textura (não por alfa linear), com
  variação macro de cor para o chão não repetir. Chuva escurece e abre poças nas partes baixas da textura.
- **Árvores procedurais** (pinheiro, abeto, morta), sem `ez-tree`. Desde 21/12/2026 com galhos e cartões de agulhas
  (ver "Árvores realistas"); antes eram cones serrilhados. Duas malhas por espécie (perto com sombra, longe sem sombra).
  Corte por frustum e distância na CPU a cada quadro (InstancedMesh com contagem variável).
- **Grama morta só perto da câmera**: tufos posicionados na GPU numa caixa que acompanha a câmera, altura lida de uma
  textura do heightmap, densidade pelo splat (some na pedra, na lama e na cinza). Normal fixa para cima: tufos não
  ficam pretos de costas.
- **Rio escuro e raso**: fita com normal animada por ruído, quase espelho, a chuva enruga. Pisar na água espirra
  gotas e muda o passo (som próprio).
- **Estáticos agrupados** por material + tom + sombra + célula de 128 m e fundidos (`mergeGeometries`): o vale inteiro
  em poucas dezenas de draw calls. Formas por tag: cerca (postes e travessas), barril (aros), carroça (rodas e varais),
  casa (reboco claro com enxaimel escuro; queimada fica cinza), telhado de duas águas, caibros carbonizados com o
  cumeeira quebrada, forca com corda e laço, campanário com flecha.
- **Fumaça das casas em brasa** na GPU (puffs do atlas subindo 22 m, deriva com o vento). Fogo das casas maior que o das
  tochas (tamanho pela luz `fire`).
- **Clima amarrado ao relógio**: no vale o ambiente é `dusk-night` — começa no entardecer cinzento e vai para noite com
  chuva e raios em ~10 min (na F6 quem manda é a zona). Névoa no vale bem mais leve que no pátio (`0,0028 + noite·0,0045`).
- **Som por área**: o reverb troca pela menor área que contém o ouvinte (pedra no castelo, aberto nos campos, abafado
  na floresta, vila); passo pela superfície real sob o pé (`surfaceAt`: estático, água, splat).
- **Câmera livre do vale** (`scene=vale`): WASD/Shift voando rente ao chão, órbita até 400 m.

## F6 Battle royale
- **16 cavaleiros na borda do vale** (anel de spawns a ~385 m), cada um num lugar e com um nome sorteados pela seed.
  Todos começam iguais: **gibão, adaga e 1 bandagem**. O que separa os vivos é o que acham — e de quem tiram.
- **Muralha de fogo em 6 etapas** (espera → avanço): raios 520 → 300 → 190 → 110 → 55 → 22 → 0, ~8 min e 45 s até
  fechar. O centro final é sorteado perto da frente do castelo (a torre é o último lugar seguro, não o pátio fechado).
  Cada centro anda no máximo metade da redução do raio, com desvio lateral: o próximo círculo é sempre alcançável.
- **Dano do fogo** cresce por etapa (1 → 10 por segundo) e com a profundidade (até 2× a 40 m da borda); fechado, 15/s.
  Quem queima grita (`burn`) e pega fogo no corpo (chamas nos ossos). **O último que te feriu nos últimos
  20 s leva o abate** de quem morre no fogo ("A jogou B no fogo") — empurrar para a muralha vale.
- **Saque em tempo de mundo**: revistar trava o cavaleiro agachado por 0,7 s + 0,55 s por peça de armadura + 0,2 s por
  arma (+0,3 s para abrir). Golpe que entra interrompe. Saquear é se expor — é o risco que dá sentido ao loot.
- **Pega só o que melhora** (planTake): a melhor peça de cada encaixe se ganhar ≥ 8 pontos, as duas melhores espadas,
  adaga se não tiver, bandagens até 5. O que você trocou **fica no recipiente** para o próximo. Um E faz tudo (sem
  tela de inventário: o jogo é de espada, não de planilha).
- **Onde está o quê** (`data/loot.json`): barris e carroças dão bandagens e lixo; casas e acampamentos dão peças
  soltas; baús e armeiros do castelo dão placa e espadas boas; o tesouro da torre é o melhor do mapa. Qualidade
  enferrujada/comum/fina muda dano, peso e integridade.
- **Cadáveres** são recipientes: tudo que o morto vestia e carregava. Tirar a couraça de um morto é o caminho mais
  rápido para a placa.
- **Armas**: duas espadas no cinto + a adaga (1/2/3 troca; G larga). Pegar arma do chão com E.
- **LOD de física**: no máximo ~4 ragdolls completos perto da câmera além dos obrigatórios (caído, mutilado, morrendo,
  executado). Os outros andam só com a cápsula e a pose animada vira o colisor dos golpes (o acerto não depende do
  ragdoll). O ragdoll nasce da pose atual com a velocidade da cápsula e só é desfeito parado e com erro de pose < 7 cm:
  sem pulo visível. Cadáveres congelam quando assentam (ou 10 s depois).
- **IA de BR por utilidade** sobre o bot de duelo: avalia a cada ~0,3 s fugir (vida baixa e inimigo mais forte perto),
  lutar (perto, ou quem te feriu há pouco, ou alguém executável), enfaixar (longe do perigo), voltar para a zona
  (a borda chegando), caçar (bem equipado ou no fim) e saquear (valor do saque × e^(−d/85)); anda contornando
  estáticos e árvores, entra no pátio e na igreja pelo portão, corre com histerese de vigor, se desempaca.
- **Morto, você assiste** quem te matou (2,5 s no seu corpo antes), Espaço troca. O resultado aparece 5,5 s depois
  (dá para continuar assistindo) e de novo no fim: colocação, abates, tempo vivo, quem te matou e como, onde você
  acertou (dano por região).
- **Abates no canto**: "A decapitou B", "A executou B", "A jogou B no fogo", "B queimou na muralha", "B sangrou até a
  morte (A)", senão "A matou B · estocada na garganta".
- **HUD do BR**: de pé/abates no topo, tempo da muralha, seta e metros até a próxima zona quando você está fora dela
  (laranja pulsando dentro do fogo), mapa no canto com o anel atual, o próximo tracejado e cruzes vermelhas onde
  alguém morreu, o que E faz (apagado se não melhora nada), barra do saque, o cinto (1/2/3) e o que você pegou.
- **Muralha no render**: cortina circular seguindo o chão, chamas em shader (ruído esticado, altura variando ao longo
  do anel), fumaça escura por cima, brasas no trecho perto da câmera, uma luz laranja pulsando nesse trecho. O chão
  de fora vira cinza com uma faixa de brasas na borda, as árvores carbonizam e a grama some — o vale queimado fica.
- **Som**: rugido grave vindo do ponto mais perto do anel (mais alto dentro do fogo), sino três vezes a cada aviso,
  tampa de baú rangendo, malha remexida no cadáver.
- **Clima pela zona**: o progresso da muralha dirige o entardecer → noite de chuva; a última etapa é no escuro.

## Defesa: parry que se sente (depois da F6)
- **Diagnóstico.** Medindo em Node, o parry contra corte só acontecia numa janela de ~50 ms (guarda apertada entre
  0,25 e ~0,2 s antes do contato: mais tarde a lâmina física da guarda não chegava a tempo) e **estocada nunca era
  bloqueada nem aparada** (a guarda de linha central não alcançava a ponta). Por isso a defesa parecia não existir.
- **A guarda que leu o golpe apanha a lâmina.** Cada cavaleiro acompanha o golpe mais perto vindo na direção dele
  (`threatId`, `threatT`), esteja guardando ou não. Depois de 0,1 s de leitura, se ele segura a guarda e está de
  frente (±70°) para quem golpeia, a lâmina que chegaria ao corpo para na guarda (`HitSystem.intercept`): bloqueio
  ou parry, com faíscas no ponto entre as duas lâminas. O choque físico de lâminas continua valendo por fora disso.
  Golpe de quem você não leu (segundo atacante, pelas costas, finta que trocou a linha em cima da hora) passa.
- **Parry = guarda apertada até 0,3 s antes do contato** (era 0,25 s e na prática 0,05 s). **Perfeito = até 0,12 s**:
  o atacante fica aberto 1 s (0,75 no normal), perde 10 de vigor e 22 de equilíbrio e cambaleia. Segurar a guarda
  continua bloqueando, mas custa vigor por golpe; para aparar é preciso soltar e apertar de novo na hora.
- **Contra-golpe (resposta).** Atacar na janela depois do parry (0,75 s; 1 s no perfeito) sai com armado de 0,1 s,
  sem carga, 15% mais rápido e com força ×1,2 (×1,38 no perfeito). Do botão ao corpo leva ~0,2 s, contra ~0,45 s de
  um golpe normal: entra com o outro ainda aberto (ele só escapa rolando).
- **Aviso de golpe no HUD** (Opções: completo / só a direção / desligado; padrão completo): seta na borda de um anel
  em volta do peito do atacante, do lado de onde o golpe chega (estocada = ponto no centro, acima/abaixo pela altura).
  Um anel externo fecha até o contato; fica dourado dentro da janela do parry e branco na do perfeito. Ensina o tempo
  do parry sem tirar a leitura do corpo do outro.
- **Sensação.** Aparo do jogador: câmera lenta 0,16 s a 20% (perfeito 0,3 s a 10%), zoom curto de 7,5% no FOV,
  clarão claro no centro da tela, chuveiro de faíscas maior (perfeito: anel de faíscas) e luz mais forte. Som próprio
  do perfeito: estalo seco, aço tinindo longo com batimento e baque grave. Resposta que entra: câmera lenta, tremor,
  "Resposta!" e som de corte pesado.
- **Bots.** O bot aperta perto do contato estimado (0,065 + 0,12 × erro s antes): o Carrasco busca o perfeito, o
  Escudeiro aperta cedo ou tarde. 100 duelos (Cavaleiro): média 37 s (era 34), vitórias 50 × 49; aparos por duelo
  0,7 no Escudeiro e 3,2 no Carrasco.

## Agarrão (depois da F6)
- **C estende a mão esquerda** (0,28 s, 10 de vigor). Pega quem estiver a até 1,3 m à frente, em pé e livre; errou,
  fica 0,45 s de braço estendido. **Agarrar vence a guarda; golpe que encosta no armado vence o agarrão** (mesmo
  resvalando na placa). Quem chega primeiro ganha: a estocada que entra no passo 17 corta um agarrão do passo 3–15.
- **Segurando, escolhe em até 1,5 s:** esquerdo derruba (cai e fica executável), direito desarma (a espada voa; saca
  a adaga), R pomo no rosto (dano contundente na cabeça + atordoamento de 0,5 s: E na hora executa), Q empurra
  (sempre quase dá certo: distância e cambaleio; no BR, para dentro do fogo). Sem escolha, solta sozinho.
- **Chance por técnica** (mostrada no HUD): base (derrubar 0,5, desarmar 0,55, pomo 0,55, empurrar 1) + diferença de
  vigor × 0,004 + diferença de peso × 0,25 + 0,15 se o outro está sem equilíbrio + 0,2 se ele estava golpeando ou se
  recuperando quando foi pego − 0,12 por aperto de luta. Limites 0,12–0,96 (empurrar ≥ 0,9). Falhou: o outro escapa e
  quem segurava cambaleia.
- **Preso: apertar qualquer botão luta** (4 de vigor cada). 4 apertos soltam (±1 pela diferença de vigor, +1 se quem
  segura é bem mais pesado); cansado não luta. Dano > 2 de um terceiro solta os dois.
- **Equilíbrio.** Com pomo a 0,85 e 0,6 s de atordoamento, 38% das mortes eram execução logo depois de um agarrão: forte
  demais. Valores acima deixam 26% (13% sem agarrão), duelos de 30,5 s e vitórias 50 × 49.

## Treino guiado
- **Onze lições, nesta ordem:** primeiros passos (andar, Tab, corte dos dois lados), guarda (segure 4 golpes), aparo (3),
  aparo perfeito (2), resposta (2 que entram), estocada na fresta (3 na placa completa), chute que quebra a guarda (2),
  mordschlag na cabeça (2), agarrar e derrubar (2), execução (1), bandagem (1). Menu → Treino; cada lição também abre por `?scene=lesson&lesson=<id>`.
- **Ninguém morre de golpe** (`Knight.training`): a vida para em 1 e volta 6/s, sangramento some, nada é decepado.
  Só a execução mata. A física, o equilíbrio, a queda e o atordoamento são os de verdade.
- **O boneco segue roteiro** (`src/game/lessons.ts`), só por `InputFrame`: corta a cada 1,6–2,4 s alternando a altura
  e nunca se defende (guarda, aparo, resposta); parado de guarda baixa (fresta, mordschlag, execução) ou de guarda
  fechada (chute, agarrar). Previsível de propósito: a lição é a sua técnica, não ler o adversário.
- **Contagem pelos eventos da sim:** `clash` com você bloqueando, `parry` (e `perfect`), `hit` com `riposte`, `hit`
  de estocada com `gap`, `kick` que deixou `guardBreak`, `hit` contundente na cabeça em mordschlag, `grapple` de
  derrubada que deu certo, `execution`. Erros comuns viram dica no painel ("Tarde. Olhe o anel…", "Resvalou na placa…").
- **Concluída, a próxima entra em 3,5 s;** a última volta ao menu. Painel no canto superior esquerdo: lição n de 11,
  objetivo, teclas, losangos do progresso, dica.
- **Teste:** um aluno roteirizado (só InputFrame, sem tocar na sim) completa cada lição; ninguém morre de golpe; a
  execução mata. Chute só encosta a ~1 m (o aluno de 1,07 m errava todos), por isso o texto diz "chegue perto".

## Replay da morte
- **Quando:** você morreu no duelo ou no BR de golpe, sangramento ou queda. Não na execução (ela já tem câmera própria
  e câmera lenta no golpe final). Começa 1,3 s depois da morte, ou quando a câmera da execução termina.
- **O quê:** os 2,6 s antes da morte e 1 s depois, a 0,35× (≈ 10 s de tela), de lado na linha entre você e quem te
  matou, girando devagar em volta do meio dos dois. Faixas pretas em cima e embaixo, "Replay" no canto; o HUD some.
  Espaço, Esc ou Enter pulam. A tela de fim do duelo e o resultado do BR esperam o replay acabar.
- **Como (só render):** `src/render/replay.ts` guarda, a cada quadro desenhado, posição e rotação de cada osso de
  quem está a menos de 25 m de você (5 s, buffers reaproveitados). No replay o render pinta essas poses por cima do que
  a sim diz; a sim segue andando atrás (no BR os outros continuam lutando). A sim não sabe que existe replay.
- **Fica de fora:** sangue e faíscas do momento (o efeito não é regravado; o que já está no chão aparece), membro
  decepado aparece cortado desde o começo do replay, som não repete.

## Torneio
- **Sete campeões no pátio, nesta ordem** (`data/tourney.json`): Dom Mendo, o Moço (malha, escudeiro, bate sem
  pensar) → Sir Bertrand, o Paciente (duelista, cavaleiro, espera e estoca) → Dom Sancho, o Touro (bruto, cavaleiro,
  chute e agarrão) → Sir Osric, a Agulha (placa completa, campeão, frestas) → Dom Afonso, o Lutador (duelista,
  campeão, agarrão) → Sir Wulfstan, o Raposo (malha, carrasco, fintas) → **O Juiz de Aço** (placa completa, reação
  0,10 s e erro 0,03, melhor que o carrasco; o estilo junta tudo).
- **Cada campeão é a mesma IA de duelo** com dificuldade e `style` fixos (agressividade e peso de estocada, chute,
  finta, agarrão); sem o `style`, a seed sorteia como antes. Nada novo na sim.
- **Regras:** você escolhe a armadura uma vez, para o torneio todo. A vida volta inteira a cada luta. Perder repete a
  mesma luta; 3 derrotas são perdoadas no torneio inteiro e a quarta encerra. Recomeçar no meio de uma luta (pausa)
  não conta; sair depois de morrer conta (a derrota é registrada na hora).
- **Salvo no navegador** (`juizo.tourney`, melhor marca em `juizo.tourney.best`): o menu mostra a escada (vencidos
  riscados, o próximo com seta), "Continuar · luta n" e "Recomeçar".
- **Apresentação:** faixa no alto no começo de cada luta (luta n de 7, nome, epíteto, armadura, uma linha sobre ele,
  chances que sobram), some em 5 s. Tela de fim: "Próximo: …", "Lutar de novo (n sobrando)", "Fim do torneio" ou
  "Campeão".
- **Medido em Node** (bot campeão de duelista no lugar do jogador, 8 seeds cada): vence 7, 6, 6, 4, 5, 3 e 2 das 8.
  Um bot carrasco vence de 7 a 9 de 10 contra os seis primeiros e 1 de 10 contra o Juiz. O Juiz é para ser difícil;
  se ficar injusto na mão, os números dele estão no JSON.

## Batalha em times
- **Onde:** a esplanada ao sul das ruínas do castelo, no vale (plana, sem árvores, perto de onde o BR termina). Duas
  linhas a 22 m, frente a frente; a segunda fila um pouco atrás. 4×4, 6×6 ou 8×8 (menu → Batalha em times).
- **Você é vermelho** e escolhe a armadura; os outros vêm sorteados entre duelista, malha, placa completa e bruto.
  A dificuldade vale para todos (aliados e inimigos).
- **Aliado não é inimigo** (`Knight.isAlly`): lâmina, chute, choque de lâminas, execução, agarrão e a leitura de
  ameaça da guarda ignoram o mesmo time. Sem fogo amigo: numa briga de 16, um corte de aliado nas costas seria
  frequente e frustrante, não interessante.
- **IA:** a mesma de duelo, com o alvo escolhido pela partida: o inimigo mais perto, mas fica com o atual, troca para
  quem acabou de feri-lo e evita ser o terceiro em cima do mesmo (dois num, o resto procura outro). Revê a cada 0,5 s.
- **Leitura:** pano e calças na cor do time (vermelho, azul) e braçadeiras por cima de qualquer braço; losango
  vermelho sobre a cabeça dos aliados; placar de vivos no alto. Tab trava só em inimigo; o painel do adversário mostra
  o travado ou o inimigo mais perto.
- **Morto:** replay, depois a câmera segue o aliado vivo mais perto (Espaço troca). A tela de fim vem quando um lado
  acaba: Vitória/Derrota, abates, "Outra batalha" (R).
- **Medido em Node** (só bots, cavaleiro): 6×6 em 12 seeds, vermelhos 7 × 5 azuis, 31 a 67 s por batalha; 8×8 a
  1,8–2,3 ms por passo da sim.

## Online (F7)
- **Como funciona:** o servidor (`npm run server`, porta 8787) roda a partida de verdade, com a mesma sim, e a cada
  passo manda para todos as entradas que usou para todos os cavaleiros (as dos bots também, já quantizadas). Cada
  cliente roda a mesma sim com essas entradas. Como a sim é determinística (mesma seed, mesmo binário do Jolt, mesmo
  V8), todos veem a mesma luta sem mandar estado: sangue, decepados, loot, muralha de fogo, tudo sai igual de graça.
  São ~30 bytes por cavaleiro por passo.
- **Autoridade:** só o servidor decide o que entra em cada passo; o cliente só manda a própria entrada. A cada segundo
  o servidor manda um resumo do estado (hash de posição, vida e fôlego de todos); se o do cliente divergir, aparece um
  aviso amarelo no canto ("esta partida divergiu do servidor") e o servidor registra. Não há correção: divergiu, a
  partida daquele cliente segue errada. Risco conhecido: Firefox (outro motor de JS, funções como `Math.sin` podem
  diferir no último bit). Chrome, Edge e Node usam o mesmo V8.
- **Predição: não tem (ainda).** A câmera e a mira giram na hora (são locais), mas o corpo do seu cavaleiro responde
  com o atraso da rede: ida e volta ao servidor mais ~2 passos de folga (na rede de casa, ~50–80 ms; pela internet,
  somando a ida e volta). Prever direito exige voltar a sim no tempo e refazer passos (rollback), e a sim ainda não
  sabe salvar e restaurar o estado inteiro (Jolt e cavaleiros). Ficou para depois, se o atraso incomodar na prática.
  Os outros cavaleiros não precisam de interpolação especial: o desenho já interpola entre passos.
- **Ritmo:** o servidor anda a 60 Hz pelo relógio dele e repete a última entrada de quem atrasar. O cliente guarda 2
  passos antes de tocar; se a fila crescer, dá 2 passos por quadro até alcançar; se secar, espera juntar de novo. Se o
  cliente adiantar (rede engasgou e chegou tudo junto), o servidor junta as sobras sem perder botão apertado.
- **Salas:** código de 4 letras (sem I, L, O). Modos: duelo (2), times (2×4 a 2×8, os humanos se alternam entre os
  lados; "Trocar de time" no saguão) e battle royale (16). As vagas que sobram são bots da dificuldade escolhida.
  Quem cria é o anfitrião e começa a partida; depois do resultado, R pede outra (com outra seed) para a sala toda.
- **Quem cai:** no saguão sai da lista; na partida, o cavaleiro dele vira bot na hora e a sala segue.
- **Onde jogar:** o servidor também entrega o jogo compilado (`npm run build` antes) na mesma porta: os amigos abrem
  `http://IP-do-PC:8787`. A página do GitHub Pages é https e o navegador não deixa ela falar com `ws://`; ela só
  serviria com um servidor em `wss://` (atrás de um proxy com certificado). No `npm run dev`, `/ws` vai para o 8787.
- **Sem dependência nova:** o WebSocket do servidor é feito à mão sobre `node:http` (`src/net/ws.ts`, ~90 linhas:
  handshake, quadros de texto, ping e fechamento). O cliente usa o WebSocket do navegador (o do Node nos testes).
- Fora do online: clima por URL (`wx`) é ignorado (mexe na sim); câmera lenta e pausa não param a sim.

## Polimento (F8)
- **IA andando:** sem malha de navegação. Cercados (pátio, igreja, campos) têm portão de fora e de dentro; o bot passa
  por eles e contorna pelos cantos quando o cercado está no caminho. O resto continua nas sondas à frente e no desvio.
  Uma malha seria o próximo passo se aparecerem travadas que isso não resolve.
- **Saque com passo:** durante o saque o cavaleiro anda sozinho até um ponto entre o lugar de alcance e o baú (35% do
  caminho) e não anda pela entrada; chute ou golpe ainda cancelam. Fica mais exposto, de propósito.
- **Margem do rio:** a margem desce suave até o chão em volta. Mudou o relevo perto do rio, e com ele árvores e saque
  que dependem da inclinação.

## Painel de teclas e comandos simples
- **Painel de teclas (à direita):** lista curta (até 6 linhas) do que dá para fazer agora, por prioridade: agarrado,
  segurando, saque/bandagem (Q cancela), contra-golpe, executar, golpe vindo (aparar ou golpear o agarrão), rolamento,
  encaixe do combo, luta perto (cortar, investida, estocada, guarda, chute se o outro guarda, agarrar a menos de
  1,8 m, travar), fora de luta (saquear, enfaixar, travar, correr, rolar, empunhadura). As urgentes acendem em dourado.
  Só lê o estado da sim; muda o DOM no máximo 10 vezes por segundo. Opções: Automático (só o essencial até concluir o
  treino), Completo ou Desligado (ver "Jogador novo").
- **Comandos simples (sem sequência longa para decorar):** cada um é uma tecla só no momento certo.
  - Fila de golpes: esquerdo, R ou Q apertados durante um golpe ficam guardados 0,35 s e saem no encaixe do combo.
  - Investida: golpe correndo (Shift) sai com 25% mais força, passo longo e o cavaleiro não freia; +6 de fôlego.
  - Golpe do rolamento: até 0,4 s depois da cambalhota o golpe arma mais rápido (0,22 s no corte, 0,2 s na estocada).
- **Guarda direcional (opção, desligada por padrão):** com o alvo travado o mouse escolhe a postura (puxão de ~28 px:
  cima, esquerda ou direita; começa em cima). A guarda fica nela e não segue mais o golpe sozinha; o corte sai do lado
  da postura (cima = vertical). Três cunhas em volta do alvo: a minha acesa, a do golpe que vem em vermelho. Sem alvo
  travado volta à guarda automática. A postura vai em 2 bits livres de `buttons` (`STANCE_SHIFT = 12`), então passa
  pela rede e pelo replay sem mudar o formato. Os bots não usam (postura 0 = automática).

## Versão de câmera livre (branch `claude/versao-livre`, Pages em /livre/)
- Pedido do dono: câmera mais livre e personagem que vira e anda solto, no jeito dos jogos de ação de mundo aberto
  (referência principal: Black Desert e o sucessor Crimson Desert; câmera e trava como nos jogos de ação em terceira
  pessoa). A versão clássica continua na raiz do Pages e no branch `main`/`claude/clever-davinci-nlvxls`.
- O que mudou, só na entrada (`src/ui/freecam.ts`, a sim é a mesma, então rede e replay não mudam):
  - Sem alvo travado, a câmera gira solta e o WASD é relativo a ela; o cavaleiro vira para onde anda e, parado, fica
    virado para onde estava (não encara mais a câmera o tempo todo).
  - Golpe, estocada, chute ou agarrão: vira para onde a câmera olha e fica assim 0,7 s (anda de lado, como no clássico).
    Apertado de costas, o golpe espera o giro (até 0,35 s ou 0,55 rad de erro) para não sair para o lado errado.
  - Segurando a guarda, encara a câmera.
  - S + esquerdo: recuo com corte (rola para trás e solta o corte do rolamento quando volta de pé).
  - Tab/botão do meio trava no alvo e volta ao modo duelo (anda de lado encarando o outro). No duelo não começa
    travado; no treino sim (as lições contam com isso).
  - Câmera um pouco mais longe (3,1 m) e mais atrás do ombro (0,32 m). Opção Câmera: Livre / Clássica.
- Por que na entrada e não na sim: os bots continuam iguais e a versão livre pode ir para o clássico como opção depois,
  sem mexer no determinismo.
- **Mira no centro (pedido do dono):** na câmera livre, sem alvo travado, o centro da tela é a mira. Um raio da câmera
  cruza os inimigos de pé (coluna de 0,42 m de raio até 9 m); a parte do corpo onde cai escolhe a altura do golpe
  (acima da cabeça = corte vertical, cabeça = alto e estocada no rosto, pescoço = alto e garganta, peito = meio,
  quadril = estocada na virilha, pernas = baixo) e o corpo vira para o ponto. Mira acende no inimigo e fica dourada ao
  alcance (2,7 m armado). Sem ninguém na mira vale a inclinação da câmera, como antes. Substitui a régua de altura ao
  lado do centro (que continua no modo travado e na clássica).
- **Sensibilidade:** na câmera livre a base é 0,0015 rad por pixel (era 0,0022, ~30% menos), multiplicada pelo
  controle (30% a 250%), que agora mostra o valor e também está na pausa.

## Jogabilidade com base em referências (câmera livre)
- Pesquisa: câmera em 3ª pessoa (Unreal, "Six ingredients for a dynamic third person camera"; Game Developer sobre
  problemas de câmera, Batman centraliza na luta e na corrida), lock-on (critpoints; texto do Elden Ring na UX
  Collective; seleção direcional do Ravenwhisp), buffer e cancelamento (Game Developer sobre God of War; texto de
  input buffering), hit-stop e reação de golpe (Avowed na PC Gamer; Game Developer sobre animação de impacto), mira
  assistida (Witchfire) e HUD na visão periférica (Game Developer).
- Trote: andando solto na câmera livre o cavaleiro trota (bit `BTN.JOG`, 2,85 m/s com gambeson, 2,3 com placa) sem
  gastar fôlego; guardando ou golpeando volta ao passo. Andar a 1,75 m/s com a câmera solta parecia lerdo.
- Mira magnética: errou a mira por pouco, o golpe vai para o inimigo mais alinhado num cone de 40° até 4,6 m
  (ângulo pesa mais que distância; o atual fica a menos que outro seja claramente melhor). Marca discreta no alvo.
- Trava: Tab escolhe quem está no centro da tela (não o mais perto); sem ninguém, a câmera volta para as costas.
  Travado sem guarda direcional, um puxão lateral do mouse troca para o vizinho daquele lado (pausa de 0,28 s).
- Câmera de luta: inimigo a menos de 6 m sem trava afasta a câmera 0,45 m e a puxa para o centro; correndo, a câmera
  centraliza e o FOV abre 7%.
- Na mira: arco de fôlego (some cheio, pulsa vermelho abaixo de 22%) e marcador de acerto (branco, vermelho no forte,
  cinza quando desviou ou foi aparado). Pausa de impacto e tremor crescem com o dano.
- Não entrou: cancelamento por esquiva (já existia: rolar corta qualquer golpe), buffer (já existia, 0,35 s).

## Corpo segue a mira (estilo PUBG), padrão da câmera livre
- Pedido do Bernardo: a mira mexia e o cavaleiro não olhava para lá. Agora, na câmera livre, o corpo encara a câmera o
  tempo todo: A/D andam de lado, S anda de costas (sem trote), W trota. Correndo (Shift) o corpo vai para onde corre.
- Alt segurado olha em volta sem virar o corpo (o andar segue o corpo); ao soltar, a câmera volta em 0,3 s.
- O jeito anterior (vira para onde anda) ficou como opção "Solta" em Opções → Câmera; o valor salvo "livre" passa a
  ser o estilo PUBG.

## Câmera sobre o ombro (câmera livre)
- O cavaleiro tapava o adversário com a mira reta: a "câmera de luta" centralizava (ombro ×0,45) e o ombro era 0,32 m.
  Agora o ombro é 0,66 m e não centraliza mais na luta (só afasta 0,4 m); correndo centraliza só metade. V troca o ombro.
- Com a câmera deslocada, o eixo dela não passa pelo cavaleiro: o corpo vira para o ponto do centro da tela a ~8 m
  (convergência, como nos jogos de tiro em 3ª pessoa), e o golpe sem alvo sai para lá; com alvo, para o ponto acertado.

## Eixo vertical do mouse
- Mouse para cima olhava para baixo (o pitch da entrada, que é a altura do golpe, ia com o mesmo sinal para a câmera,
  em que pitch positivo olha para baixo). Agora mouse para cima olha para cima e o golpe sobe junto. "Inverter o eixo
  vertical" continua em Opções para quem prefere o contrário.

## A câmera livre vira a versão principal (17/12/2026)
- Decisão do dono: a versão livre é a principal, porque o Tab já dá o modo travado da clássica. Ela foi para a `main`
  (merge que mantém a árvore da livre, então a `main` só avançou) e é publicada na raiz do Pages e em `/livre/`.
- A clássica não é publicada: fica guardada no branch `claude/versao-classica`, sem desenvolvimento novo. O menu não
  tem mais link entre as duas. Armas novas e cavalos só entram na principal.

## Armas de haste: machado, maça e lança (17/12/2026)
- Pedido do dono: "armas diferentes". Três novas em `data/weapons.json`, com `head` (tipo da cabeça) e `headFrom`
  (onde o cabo acaba, em fração do comprimento): só a cabeça corta ou fura; o cabo bate de pancada a 35% da força.
- Machado dinamarquês (2 mãos, 2,3 kg): corte forte em malha e couro, decapita; o 3º golpe seguido vira machadada de
  cima ×1,3. Maça flangeada (1 mão): só pancada, atordoa e amassa a placa; cada 2º golpe é pancada de cima ×1,2.
  Lança (2 mãos, 1,55 m de haste): clique estoca (alcança ~2,2 m), R varre com a ponta; a 3ª estocada seguida ×1,35.
- F (empunhadura) não vale para arma de haste. Entram no saque (carroça, casa, acampamento, baú, armeiro, torre) e como
  três classes no menu.

## Cavalos (17/12/2026)
- Pedido do dono: "uma opção de cavalos, visual dark, mecânicas com bastante movimento". Cavalo é da sim
  (`src/sim/horse.ts`), com cápsula de locomoção própria do Jolt numa coleção separada (não esbarra nas cápsulas dos
  cavaleiros; quem está na frente é empurrado ou atropelado à mão). Determinístico, dirigido pelo InputFrame de quem monta.
- E monta o cavalo livre mais perto (2,4 m); E de novo desmonta, só a 3 m/s ou menos, pelo lado esquerdo. W/A/S/D
  levam o cavalo para a direção da câmera (o giro é limitado, mais lento no galope); trote andando, galope com Shift
  (gasta o fôlego do cavalo, que volta devagar), Espaço empina e pisoteia na frente.
- A galope (acima de 4 m/s) atropela quem estiver na frente: golpe de corpo inteiro pela velocidade e derruba.
  Bater numa parede a galope empina o cavalo e tira o equilíbrio do cavaleiro. Cair, morrer ou perder o equilíbrio
  derruba da sela. O golpe montado leva a força do galope. Golpes no cavalo (tronco e pescoço) ferem; com dor ele pode
  empinar sozinho; morto, tomba para o lado.
- Visual (`src/render/horseview.ts`): pelagem quase preta (4 variações), testeira de ferro com máscara de osso e
  chifre, olhos de brasa que pulsam (apagam ao morrer), crina e cauda longas, manta esfarrapada, sela de couro escuro,
  ferraduras. Passo, trote e galope com a sequência de patas de cada andamento; empinada com as patas da frente no ar.
  Sons sintetizados: casco ferrado, relincho e bufo.
- Onde aparecem: duelo, treino livre e explorar (um ao lado do jogador), BR (9 à beira das estradas do vale), batalha
  em times (dois atrás de cada linha). Bots não montam. Online e prints ficam sem (a opção é local e mudaria a partida).
  Opções → Cavalos liga e desliga; `?horses=0/1` força.

## Liça a cavalo (17/12/2026)
- Arena própria, não o pátio: a cavalo a luta é de passagens (investida, golpe, volta), e o pátio não dá distância de
  galope. Bot montado passa pelo lado da espada; 25% das vezes pelo outro, para não ficar previsível.
- Mira não atravessa cenário: o que está atrás de parede ou morro não acende a cruz nem puxa o golpe.

## Cavalo realista (17/12/2026)
- Pedido: cavalo mais realista; "dark" era dark fantasy/medieval, não só cavalos negros. Pelagens variadas.
- 16 pelagens sorteadas por cavalo (`look`): negro, castanho com pontas negras, alazão, tordilho rodado, branco, pampa,
  baio, ruão e variações com meias e listra na cara. A 16ª é o **pesadelo** (máscara de osso, chifre de ferro, olhos de
  brasa), raro (1 em 16). Arreio dark fantasy por `look % 3`: só sela; xairel rasgado; crineira de ferro e peitoral.
- Corpo refeito com proporções de cavalo de guerra: pescoço em dois segmentos, cabeça em cunha, garupa, crina e cauda
  em cadeia com mola. Peças fundidas por material (poucos draw calls); pelagem por cor de vértice.
- Andaduras com a sequência real das patas, misturadas pela velocidade: passo (4 tempos, apoio 60%), trote (diagonais),
  meio-galope (3 tempos) e galope (4 tempos). Na patada de apoio a perna fica esticada e o boleto cede, então o casco
  fica parado no chão; na suspensão joelho/jarrete dobram. Passada em `HORSE_STRIDE` (sim) para o ritmo bater.
- Inércia: a curva tem velocidade angular com aceleração (o cavalo inclina para dentro), arranque e freada viram
  "surge" que joga o corpo para trás/frente e levanta/baixa a cabeça. Cabeça balança no galope, crina e cauda seguem.
  O cavaleiro acompanha a sela (balanço do galope e o mergulho da freada entram no `saddle()`).
- Teste `cavalo-visual`: 16 pelagens montam sem NaN; nos 3 ritmos o casco não afunda e passa parte do tempo apoiado.

## Casco, sela e alcance real (17/12/2026)
- **Casco:** perna no ar = IK no ponto interpolado do passo + dobra do joelho somando o ângulo da coxa + laço de FK
  analítica (`hoofY`) até o casco ficar 6 cm·sen(πs) acima do chão. Sem agachar no galope.
- **Cavaleiro na sela:** o alvo do quadril é a sela antes do passo do cavalo (a física do cavaleiro roda depois do
  cavalo); `saddle()` inclui a inclinação lateral; pelve segue a direção do cavalo, abdômen e peito voltam o ângulo para
  a mira.
- **Alcance:** cada arma tem `reach` em `data/weapons.json` (adaga 1,0 … lança 2,3, medido centro a centro contra boneco).
  `STEP_IN` (combat.ts): no preparo e no início do golpe, alvo em pé no cone de ±34° até `reach + 0,8` → anda até
  `reach − 0,1` (4,2 m/s) e gira 1,6× mais rápido para ele. `strikeReach = reach + 0,6` é a borda da mira dourada.
  `HIT_SLACK` 5 cm só nos cortes. `tests/alcance.test.ts` garante acerto na borda e erro 0,7 m além.
- **Anel do aviso:** o rótulo diz o que apertar, com o desenho do mouse (texto atual em "Jogador novo").

## Fôlego mais generoso (17/12/2026)
- Pedido do dono. `STAMINA` em knight.ts: gasto ×0,75, recupera 26/s menos 6×peso, pausa 0,5 s. Vale para todos
  (bots e rede usam a mesma regra). Cavalo: galope 7/s, recupera 13/s, empinar 16. HUD mostra os dois, rotulados.

## Arqueiro (17/12/2026)
- Pedido do dono. Arco é arma da mão direita (o arqueiro é "canhoto": a mão esquerda puxa a corda), porque todo o
  resto do corpo já trata a arma na direita. Flechas são simulação pura (determinísticas, rede e replay valem).
- Equilíbrio: tensão máxima em 0,8 s, fôlego ao segurar, munição limitada e recolhível, dano baixo contra placa e
  corpo-a-corpo fraco (pancada com o arco ou adaga). Ajustes em `data/damage.json` bloco `arrow`.

## Peso do golpe, fluxo do corpo, empunhadura e estribo (18/12/2026)
- **Ponta fora do chão** (`keepTipOffGround`, animator.ts): no corte baixo o fantasma desenhava a ponta do montante
  abaixo do chão; a lâmina real raspava, soltava e chicoteava a 29–43 m/s. Agora a ponta fica a ≥ 10 cm do chão
  (`bladeReach` no AnimInput). Dano igual em 34/42 casos da bancada; só caíram os cortes que tocavam o chão.
- **"Força máxima no braço" descartada:** limitar a força/torque do assist da mão quase não muda a velocidade da ponta
  (os motores do braço nem saturam) e o limite de torque deixa o corte alto mais rápido. Sem assist nenhum o montante fica
  mais lento que a espada, mas o corpo não acompanha (passa 1,5–2,8 m do ponto final).
- **Correção do centro de massa no assist da mão** (puxar o centro de massa, não a origem do osso) achada e deixada de
  fora: rastreia melhor (0,47 → 0,33 m) mas muda o dano (+30 %, mais golpes na cabeça) e quebra `comandos.test`.
- **Tronco antes do braço** (`cutTwist`, moves.ts): o peito gira com smoothstep(0; 0,7) do golpe em vez de 0,2–0,85, e
  a espada é desenhada contra o giro antigo (`swordTwistYaw/Pitch` giram o referencial do peito em `armsIK`). Assim o
  caminho da lâmina, o alcance, o instante do contato e o dano não mudam. Varredura (dano em 144 golpes): quanto mais
  adiantado o peito, mais golpes na cabeça (+33 % no mais forte); o escolhido dá +2 %. Peito no pico da ponta 0,50 → 0,69.
- **Empunhadura** (`leftArmToHilt` + `holdHilt`): a mão esquerda física ficava 11–14 cm fora do cabo (mediana; pior
  ~48 cm), porque o braço seguia o fantasma e o pulso físico (junta 70°/40°) dobra menos que os 100° do animador. O braço
  esquerdo agora é refeito contra o corpo físico mirando o cabo da arma real, com pulso até 60° e um termo integral no
  referencial do peito (0,15; teto 15 cm), e a mão é puxada para o cabo (ganho 0,9). Mediana 4–6 cm, p95 10–17 cm.
  Armas de uma mão: dano idêntico; duas mãos: −4 % no total (golpes na borda do alcance). A mão direita tem a mesma
  diferença de pulso (lâmina parada ~33° fora do fantasma) e ficou como está: mexer nela muda a geometria do combate.
- A besta fica fora da empunhadura nova (a esquerda segue o fantasma como antes; vai girada na mão).
- **Besta e cajado na mão.** A junta do pulso físico torce ±12° e dobra 70°/40°; o fantasma pedia além disso e a arma
  virava na mão. Besta: segurada "de lado" como espada, o braço tinha de torcer ~170° (antebraço ±85° + pulso ±12° dão
  ~97°) e a coronha ficava em pé ("porrete", ~76° fora da mira). Agora a mão segura a coronha por baixo, dedos para cima
  (`gripFlip`: a besta vai girada 180° em X em volta da empunhadura, na forma física, nos pontos de golpe, no desenho e
  ao largar no chão): ~9° fora da mira. Cajado: o fantasma dobra o pulso até 45° (`tightWrist`, a mão rola em volta do
  cajado): ~3° em vez de ~60°. O virote e o feitiço saem da mira (`bowMuzzle`), então o tiro não muda.
- **Mão esquerda no cajado.** A esquerda ia 42 cm abaixo da direita no cajado; em guarda isso ficava fora do alcance do
  braço e a mão boiava na barriga, a ~25 cm do cajado. Agora segura um palmo (15 cm) acima da direita, parado e
  conjurando, entra na empunhadura nova (`holdHilt`) e o pulso esquerdo do fantasma também fica em 60°: 1–2 cm do cajado.
- `brutalidade.test` (execução pelo visor): a vítima largada caía de bruços ou de costas conforme a pose de pé; o teste
  agora a empurra para trás depois da queda. Passa no código antigo e no novo.
- `besta.test` (bot besteiro): com a mão esquerda no cabo o antebraço do duelista parado não cobre mais o peito; o
  1º virote pega no peito (41) em vez do antebraço (21) e dois já matam, antes do 3º tiro. O alvo agora tem 1000 de vida,
  porque o teste é sobre atirar e recarregar. Passa no código antigo e no novo.
- **Estribo** (`mountedLegs`): a barriga do cavalo tem 0,5 m de largura na altura do joelho e a perna descia quase reta
  do quadril: a canela entrava até 10 cm no flanco (o pé ficava por baixo da barriga). Pé 14 cm mais alto e 5 cm mais
  para fora, joelho aberto (polo da IK para o lado); estribos do horseview seguem o pé. Canela 3–7 cm fora do flanco no
  passo, trote e galope (`tests/estribo.test.ts`, mede contra a casca do tronco via `barrelHalfWidth`).

## Visual e mapa: playtest de jogador novo (21/12/2026)
- **Chão em anéis no BR (Baixo):** as brasas do terreno (faixa de 22 m fora da muralha) usavam
  `sin(tempo + ruído(11 m) × 25)`: as curvas de nível desse ruído são círculos concêntricos laranja/marrom. No Ultra, a
  versão antiga (manchas de 3 m com limiar) estourava em laranja com o bloom. Agora os dois presets leem o mesmo ruído
  fino (3 m) como **rede de fendas** (cume do ruído, linha fina) com pulsação lenta e intensidade menor. Não era o mapa
  de queimado nem decalque: o Mínimo (uma faixa lisa) nunca teve o problema.
- **Corpos:** a cápsula (r 0,3) parava dois cavaleiros a ~0,66 m, e com o ombro e o braço da arma isso é um corpo dentro
  do outro. `BODY_SEP = 0,95 m` (centro a centro) em `keepApart` (`knight.ts`): quem anda para cima de outro em pé perde
  só a parte da velocidade que o aproxima (cheia a 0,95, some a 1,15 m) e quem nasceu dentro é afastado devagar
  (≤ 1,2 m/s). Não vale para agarrados (`GRAP.dist` é de propósito), execução, saque, rolamento, montado nem caído. Alcance de
  todas as armas é ≥ 1,0 m, então nenhuma fica sem poder acertar. Teste `separacao.test.ts`.
- **Câmera travada colada:** abaixo de ~2,4 m o ombro abre (+1,1 m), a câmera sobe um pouco e o olhar não passa de
  22° para baixo; a 0,95 m o jogador sai do centro da tela e o alvo fica visível (antes: mesmo ponto da tela, olhar
  de cima para dentro do próprio corpo).
- **Cavalos na Liça:** medido bot×bot (3 sementes, 90 s): centro a centro nunca abaixo de 1,14 m (as cápsulas de 0,55
  de raio seguram isso) e o corpo do cavalo tem ~0,7 m de largura, então os corpos não se cruzam na sim. Subir
  `HORSE.gap` (cabeça/garupa) de 0,6 para 0,9 só piorou: trombadas a galope 3 → 8 em 6 duelos. **Barreira entre as raias:
  não adotada.** A Liça é de passagens livres (investida, golpe, volta, 25% pelo outro lado, atropelo, jogador a pé
  também usa a arena); uma cerca no meio exigiria duas raias fixas e mataria a volta e o atropelo. Fica como ideia
  para um modo "torneio de lança" à parte.
- **Caixas e barris pretos:** o tom `timber` (0x4e3e33) multiplicava a madeira escura sob a luz fraca do BR; barril, carroça
  e caixa ganham o tom `crate` (0xa88660), arcos de ferro 0x5a544c. Casas e cercas ficam como estavam.
- **Casa do BR:** vão da porta com batente de madeira clara (só visual) e uma tocha ao lado, para achar a entrada de longe;
  o caminho (vão de 1,4 m, recipiente a 0,85 m para dentro, lado de alcance livre) já existia.
- **Revistar:** com o painel de saque aberto a câmera passa 1 m para o lado, sobe e olha para o recipiente.
- **Montanhas:** a borda do vale agora tem LODs longes de passo 2 e 4 (eram 4 e 8: ~11 e 22 m por degrau na crista) e a
  pedra ganha estratos horizontais e crista mais clara com a altura. Cartão pintado não foi preciso.
- **Fogo no corpo:** língua estreita e alta (era quadrado redondo), 40 Hz, no máx. 3 por osso, ponta mais escura, opacidade
  0,5. A cortina de chamas e a de fumaça da muralha somem a poucos metros da câmera (antes o mínimo era 0,4): dentro do
  fogo a tela não vira névoa laranja. O texto do HUD da zona é de outra frente.
- **Espada no escuro:** a cor de vértice do aço da lâmina sobe 2,1× (armadura intacta): metal só reflete o ambiente, e o
  pátio à noite quase não tem.
- **Cota de malha "descalça":** as calças de malha (`chausses`) cobrem perna e pé de propósito e não há bota por cima; é o
  visual da classe, não bug. **Cavalo no pátio do duelo:** é a opção Cavalos (DECISOES "Cavalos": um solto ao lado do
  jogador no duelo, para montar); desliga em Opções. **Placa laranja ruidosa na tela de morte:** não reproduzi.

## Escudos (21/12/2026)
- **Dois escudos, duas aparências cada** (`data/shields.json`, visual em `src/render/shield.ts`, forma em
  `src/sim/knight/shield.ts`): **broquel** (aço polido ou couro com cravos, 36 cm, alça no punho) e **escudo de
  escudeiro** (heater de 94 × 62 cm, curvo, brasão pintado ou tábuas com faixas de ferro, preso no antebraço).
  "Escudeiro" no jogo é o nível de bot mais fácil; o escudo grande é um item, não uma classe.
- **Só com arma de uma mão** (espada de armas, maça, adaga; a de mão e meia fica de uma mão). Com arma de duas mãos,
  arco ou o braço esquerdo cortado, o escudo vai nas costas e não protege. Classes "Espada e broquel" e "Espada e
  escudo" no menu; aparecem nas batalhas em times.
- **Pose** (`shieldArm`): broquel como um soco à frente do peito, disco de frente para o inimigo; escudo grande com o
  antebraço atravessado na frente da barriga. A guarda (botão direito) sobe os dois. **Coxa:** o dono viu o escudo
  grande atravessar a coxa. Agora ele fica 6 cm mais à frente e 7 cm mais alto, inclinado 24° com a ponta para a frente,
  e sobe até o peito ao correr. Folga medida contra coxa e canela (em pé, andando, trotando, correndo, guarda): mais de
  3 cm além da perneira (`tests/escudo.test.ts`).
- **Bloqueio pela forma:** o escudo é um corpo físico na mão esquerda (a lâmina bate e para nele) e o golpe cuja lâmina
  passa pela face dele não fere: vira bloqueio (fôlego × 0,75 no broquel, × 0,55 no grande; sem guarda × 1,4 e perde
  equilíbrio). Guarda apertada em cima da hora apara como a espada; a janela do broquel é 1,5× maior, a do grande 0,8×.
  Não há cone fixo: de lado ou de costas o golpe não passa pelo escudo. Chute e agarrão ignoram o escudo.
- **Desgaste:** cada bloqueio gasta velocidade × massa da arma × 0,5; flecha 4–5, virote 12–14, brasa 10 (broquel) e
  30 (madeira). Sem integridade racha e cai (evento `shieldBreak`, som de madeira rachando).
- **Projéteis:** flecha e virote que chegam pela face cravam no escudo (seguem a mão esquerda); no broquel de aço
  resvalam. A brasa estoura no escudo.
- **Peso:** o escudo conta inteiro no peso do cavaleiro (broquel 1,3 kg, grande 5 kg ≈ 4% menos de corrida); 30% dele
  vai no corpo físico da mão (o motor do ombro não segurava a guarda com tudo na ponta do braço).
- **Saque do BR:** vaga própria "Escudo" no equipamento (`L_SHIELD`), cabe na bolsa, cai no chão deitado, fica no corpo
  do morto. Baús, carroças, acampamentos, armeiros e a torre têm escudos; bots pegam o melhor.
- **Duelos de bots** (Cavaleiro, 10 cada): escudo grande × Duelista 5:5, broquel × Duelista 4:5, escudo grande × Bruto 4:6,
  broquel × Malha 6:4.
- Prints: `npm run shots -- escudo` (inclui `escudo-costas`). Online: mesma sim, entrada igual (sem campo novo no fio).

## Carregamento (21/12/2026)
- **Tela de carregamento em DOM, com etapas reais.** O progresso é a soma dos pesos das etapas já feitas mais a fração da atual (shaders = compilados/total); os pesos seguem o tempo medido. Nada de barra falsa: a etapa "placa de vídeo" não tem fração e fica parada com o brilho correndo (animação por transform, que continua mesmo com o JS ocupado).
- **Soltar o jogo só com a GPU ociosa.** O driver compila no primeiro desenho; esperar `gpuIdle()` troca "jogo travado nos primeiros segundos" por "mais um pedaço da barra". No SwiftShader o tempo total de entrada fica parecido ou até maior (o `compileAsync` cede a um rAF lento); o ganho é a página nunca congelada à vista. No PC o rAF é de ~16 ms e o `compileAsync` paraleliza onde há KHR_parallel_shader_compile: conferir lá.
- **Jolt em pacote dinâmico, o resto não.** O WASM é ~56% do código; o resto dos modos junto não chega a 100 KB, então não se dividiu por modo (mexeria no `main.ts`, que outras frentes editam, sem ganho).
- **Shaders ficam entre partidas; materiais, geometrias e texturas não** (24/12). Trocar de partida solta tudo o que é dela,
  menos os programas de shader já compilados: são poucos, iguais de uma partida para outra e caros de refazer (~20 por troca,
  até ao voltar do treino ao menu). `src/render/shaderkeep.ts` põe um "usuário" a mais na conta de uso do three; é o único
  lugar que mexe em campo interno dele, confere a forma antes e, se uma versão nova mudar, volta a recompilar. Em vez de
  guardar os materiais: isso exigiria mudar o descarte de cada vista, e segurar o programa não prende textura nem geometria.
  Trocar de preset solta todos; no máximo 256 parados. No WebGPU fica desligado até ser conferido num PC com GPU
  (`?manter=1` liga lá; `?manter=0` desliga em qualquer um, para comparar).
- **Tela de carregamento só se demorar:** modo que já compilou tudo neste preset a mostra depois de 450 ms, em qualquer troca;
  a primeira vez de cada modo mostra na hora.
- **Tempo entre quadros nunca é negativo** (`core/loop.ts`, 24/12): depois de uma carga longa o primeiro quadro pode vir
  marcado com hora anterior à do `start`; o clarão do aparo crescia em vez de apagar (tela branca) e a sim devia passos.
- **Regra do projeto mantida:** `src/sim` continua sem three/DOM; o único toque nele é o `import()` do Jolt em `physics/jolt.ts` (resultado idêntico no Node e nos testes).

## Ritmo do BR (playtest de jogador novo)
- **Problema medido** (6 seeds, 16 bots só de bots, `node scripts/ritmo-br.ts`): fim em 2,8–5,0 min, 8 vivos em 1,3–2,4 min, primeira morte em 34–61 s. A zona começava a andar aos 75 s e o jogador novo nascia de gibão a 40 m do primeiro saque.
- **Alvo (decisão do dono): partida de 8 a 12 min com 16 cavaleiros.** Calendário da zona em `ZONE_STAGES`: primeira espera 150 s (2,5 min parado), depois 80/65/55/45/30 s; avanços 60/45/40/35/30/30 s; fecha em 11,1 min. `zs` (zoneScale) continua multiplicando tudo.
- **Esconderijo de nascimento:** cada um dos 16 pontos de nascimento ganha um acampamento garantido a 7–13 m (`valley.ts`, sorteio próprio `krng`: o resto do vale não muda). Peso de armadura no acampamento subiu (~39% dos itens, ~70% de achar ao menos uma peça por abertura); o resto de `data/loot.json` ficou.
- **Bots menos agressivos cedo** (`brbot.ts`): `heat` = quanto da zona já correu (0 até 40%, cheio em 80%). Caçar só com `heat > 0` e alcance × `heat`; só briga a mais de 3,2 m (salvo provocação ou os 10% mais briguentos) até `heat > 0,75`; evita recipiente que outro bot alcança antes (cada um saqueia o seu lado). No fim (≤3 vivos ou etapa ≥ 4) caça sem limite de alcance, como antes.
- Sobra: os mais fortes (Brasa do feiticeiro, 54 m) ainda decidem finais depressa; a primeira morte de duas seeds fica perto de 1 min (duelo de adaga no mesmo acampamento).

## Física de encostar (21/12/2026)
- **Subida mais lenta só de propósito:** fator `1 − 0,3·tan θ` a pé (0,25 no cavalo); descer não acelera além da corrida
  (a gravidade não empurra quem está no chão). Parado em rampa andável ninguém desliza.
- **Cavalo duro com peças cinemáticas, não ragdoll:** quatro cápsulas seguem a pose desenhada; o cavalo continua sendo
  movido pela sua própria cápsula. Ragdoll e cavaleiro a pé batem nelas; a própria sela não. Peças estacionadas longe de
  todos (custo zero no BR).
- **Arma contorna só as coxas, só correndo, só duas mãos.** A versão que tirava a arma também da barriga e do peito em
  toda pose de descanso pôs o antebraço esquerdo na frente do corpo: 7–8 de 8 flechas paravam no antebraço em vez da
  couraça, e estocadas, aparos e testes de escudo mudaram (22 testes). Restringir ao descanso ainda mexia no contra-golpe
  (aparo → resposta); daí o atraso de 0,3 s e a soltura rápida. Montado não (cavalaria dos times mudava). Uma mão
  passava a ~2 cm da coxa e mexer nela mudava um tiro de longe da IA do BR: fica de fora.
- **Rejeitado: empurrar a saia no shader.** Deslocar os vértices da roupa para longe da lâmina não reduziu nada medível:
  os triângulos da saia (~5×15 cm) são maiores que a lâmina e o eixo fura o triângulo de qualquer jeito.
- **Pendente, decisão do dono:** (a) guarda de duas mãos com o cabo ao lado do quadril (muda a silhueta e o tempo de
  guarda → golpe); (b) cápsulas físicas mais grossas por armadura (a lâmina para na placa desenhada, mas placa fica maior
  como alvo e mais pesada de empurrar); (c) saia com mais vértices só perto da lâmina. Cada uma mexe no equilíbrio do
  combate; nenhuma foi feita.

## Árvores realistas (21/12/2026)
- **Pedido do dono:** árvores mais realistas. Continuam procedurais (sem pacote e sem modelo baixado), geradas no
  carregamento em `src/render/vegetation.ts`; as texturas novas saem do `scripts/gen-textures.ts` (tex-v7).
- **Casca** (`bark_*`, 512²): placas compridas e irregulares (Voronoi esticado na vertical, bordas onduladas) com sulcos
  fundos avermelhados, fibras e líquen; albedo, normal e ORM. Tronco com 8 lados, raízes em lóbulos no pé e leve curva;
  no pinheiro a casca fica alaranjada no alto e há tocos de galhos secos no tronco nu.
- **Agulhas** (`conifer_atlas`, 1024², recorte por alfa): em cima um ramo de abeto visto de cima (raminhos laterais,
  agulhas curtas, brotos claros nas pontas), embaixo dois tufos de pinheiro (agulhas compridas em pincel).
- **Abeto:** verticilos a cada ~0,6 m com 4–5 galhos que caem e voltam a subir na ponta; cada galho é um cartão
  hexagonal (o contorno do ramo no atlas, sem pagar os cantos transparentes) que segue a curva do galho, com as abas
  caídas; os galhos compridos ganham dois ramos laterais; miolo escuro opaco de cor lisa (não se vê o céu através da
  copa; com a textura de casca parecia um barril listrado de perto), fino e mais alto na malha de perto.
  **Pinheiro:** tronco nu até ~5 m, copa redonda de galhos que sobem com tufos (dois quads cruzados) ao longo e na
  ponta. **Morta:** tronco torto com o topo partido, galhos que se ramificam duas vezes (alguns quebrados), carvão no pé.
- **Luz:** a folhagem usa normais "da copa" (para fora e para cima, misturadas com a do cartão) e não vira no verso:
  a copa tem volume e os planos não aparecem. Interior e base dos galhos mais escuros (cor por vértice), tom sorteado
  por ramo. Folhagem em Lambert: mais barata por pixel e sem o reflexo do céu que no Standard parecia geada; como o
  Lambert não recebe a luz do céu do ambiente, o albedo das agulhas vai ×2,3 (senão a copa ficava preta).
- **Recorte:** alfa compensado pelo mip (limitado a 4 níveis; sem isso as agulhas somem de longe) e cartão de perfil
  esmaece (sem isso os ramos vistos de lado viravam riscos). Fora da muralha as agulhas caem e o resto carboniza.
- **Variação:** cada árvore com altura ±12% e inclinação de até ~1,7°, além do giro e da escala de antes.
- **Vento:** a altura e o tremor vêm de `positionGeometry` (no `positionNode` o `positionLocal` já tem a instância
  aplicada: o tremor pela distância ao eixo virava ±3 m no vale e as copas pareciam cortinas).
- **Custo:** triângulos por árvore (perto/longe): abeto 2069/376, pinheiro 1062/164, morta 756/84 (antes ~210/140).
  Detalhe até `20 + 50·lodBias` m (Baixo 50 m; era 72). SwiftShader, Baixo: floresta densa 392 → 446 ms/quadro,
  floresta de longe 308 → 310; bench do vale igual (p50 83,3 → 83,3 ms, p95 150 → 150). Conferir no PC (GPU real).
- **Câmera do ombro:** o teste de "dentro da copa" usa o raio da copa nova (`canopyRadius`).
- Prints: `arvore-abeto`, `arvore-pinheiro`, `arvore-morta`, `floresta-longe`. Os do vale (`vale`, `floresta`,
  `arvore-*`) levam `fixo`: no SwiftShader o vigia de desempenho baixava o preset no meio e o print saía com a tela
  de carregamento (acontecia também com o código antigo). O `br-muralha` branco era outra coisa: tempo de quadro negativo
  (24/12, ver "Carregamento").


## Arremesso de lança e golpe de escudo (22/12/2026)
- Uma tecla só, **T** (ação especial), que depende do que está na mão: lança = segurar mira, soltar arremessa; escudo no
  braço (arma de uma mão) = golpe de escudo. Tecla própria para não mudar o que clique, guarda e contra-golpe já fazem.
- **Lança:** voa a 24 m/s com queda, fere como estocada forte, placa boa desvia, escudo para. Crava no chão ou no corpo (cai
  em 1,2 s). Volta para quem arremessou ao passar por cima; só com o dono morto outro (desarmado) a pega.
- **Golpe de escudo:** alcance 1,55 m à frente, empurra, tira equilíbrio e quebra a guarda (o escudo grande mais forte e
  mais lento). Contra escudo erguido vale metade. Números em `data/damage.json` (`spearThrow`, `shieldBash`).
- Os bots ainda **não usam** nenhum dos dois.

## Jogador novo (24/12/2026)
Um playtest de fora (janela de ~500×684, toques curtos de tecla) travou na lição 1, perdeu duas vezes no Escudeiro (uma em
14 s) e morreu com as 2 bandagens na bolsa. Regra geral do que mudou: o jogo diz na hora e com todas as letras o que fazer.
- **Mira travada no peito:** com Tab e o mouse parado, a altura do golpe saía da inclinação da câmera, que olha de cima
  (desde 19/12): todo corte ia para as pernas ou passava no vazio. Agora sai da reta entre o meu peito e o do alvo mais o
  ajuste do mouse; no plano é o corte do meio em qualquer classe e distância, e a cavalo ou na ladeira acompanha. Ao
  destravar, a mira livre parte de onde a câmera está (sem isso ela pulava ~9°).
- **Seta do lado do corte:** uma marca de um lado da mira mostra de onde o golpe vem: dourada quando A/D (ou a postura)
  escolheu, fraca quando vai só alternar. Usa a mesma função da sim (`nextCut`), então nunca mente. Some quando o clique
  não é corte, agarrado, montado, na pausa, no replay e com "Aviso de golpe: Desligado".
- **Lição 1:** o passo de chegar perto fecha a 1,9 m (a 2,6 m o corte parado não alcança); o último passo diz de que lado
  veio o primeiro corte e qual tecla falta; a dica de erro fica até o próximo lance. Golpe que termina sem tocar em nada
  explica por quê: de longe, baixo demais ou sem travar (também em Resposta, Fresta e Mordschlag).
- **Bandagem:** o aviso vai no meio da tela (sangramento ≥ 0,5 e com bandagem; "muito" a partir de 2; "afaste-se" com
  inimigo a menos de 4 m), com barra enquanto enfaixa ou bebe, e a tela de morte lembra quem morreu com bandagem sobrando
  e 15 ou mais de vida perdida sangrando. Com o aviso aceso o B nunca se perde calado: no meio de um golpe, rolando,
  atordoado ou levantando, B e H ficam guardados (1,2 s depois que o corpo responde); mirando ou recarregando, largam isso e
  começam na hora; a cavalo, o jogo manda desmontar. Atacar, guardar, rolar, chutar, agarrar, usar o T, cair ou levar mais de
  2 de dano desiste. Vale o último comando; B e H juntos, o B.
- **Escudeiro: golpe mais lento e menos castigo.** Só nele o bot golpeia a 0,8 da velocidade (a pé) e pune metade das
  aberturas; a tabela de dano não muda. Tempo para ver e aparar ensina mais do que dano menor, mas só o golpe lento não
  bastou para quem anda, clica e guarda: o bot emendava um golpe em cada erro, fora do ritmo dele, e por isso `pace` e
  `error` não mudavam nada. O fator sai da cfg da partida (`Match.spawn`), nunca do bot, senão o online divergiria. A cavalo
  não vale: os golpes caíam de 1,7 para 1,0 por luta. "Qualquer um" no Escudeiro não sorteia arqueiro nem besteiro.
- **Começo:** sem lição concluída e com menos de 3 duelos, o Treino ganha o selo "Comece aqui" e o Duelo uma linha com a
  lição 1. A dificuldade fica no pé fixo do Duelo e de Times, junto do botão: no meio das cartas ninguém a via.
- **Ficha da classe com números, tirados dos dados** (`src/ui/classsheet.ts`). Proteção: fração do dano que a armadura
  segura (corte, estocada e pancada, frestas incluídas; escudo à parte). Alcance: o da arma; arco e besta, até onde a mira
  compensa a queda; cajado, até onde a brasa vai. Agilidade: kg de armadura, arma e escudo. Força: vida tirada de um peito
  nu e, ao lado, quanto passa numa couraça de placa (sem isso o machado parecia melhor que a maça contra placa).
- **Painel de teclas curto:** em Automático (o padrão) mostra só o essencial da arma na mão, o urgente, o B quando há o que
  enfaixar, E e I no battle royale e a tecla da lição; fica completo depois do treino. Controles em sete grupos, com só "O
  básico" aberto.
- **Aviso de aparo:** um texto só do começo ao fim do golpe ("Aparar" ou "Golpeie!", com o botão do mouse), 18 a 25 px, em
  fundo escuro e parado abaixo do anel: o golpe leva ~0,6 s e não dá tempo de reler. Quem muda é cor, tamanho e brilho.
- **Tela de fim e janela pequena:** no fim só a tela de fim (nada do HUD por trás). Abaixo de 960×540 uma faixa pede janela
  maior e a ficha da classe sai em vez de ser cortada. Não há layout de celular: o jogo é de teclado e mouse.
- **De fora, de propósito:** sangramento mais lento. É a identidade do jogo, e quem morria não sabia do B.

## Luz e materiais no Mínimo (26/12/2026)
Pedido do dono, a partir de um vídeo com doze efeitos de imagem: o jogo tem de ser bonito **no Mínimo**, que é onde ele e os
amigos jogam. Regra: o que não muda durante a partida é calculado uma vez, no carregamento; o que muda usa contas baratas.
- **Um mapa de luz por mundo** (`src/render/lightbake.ts`, ~0,1 a 0,5 s na tela de carregamento): até que altura o sol está
  tapado em cada ponto, quanto céu o chão enxerga e o clarão das tochas. Dá sombra comprida e macia de montanha, muro e
  árvore no mapa inteiro, em gente e em parede também, sem sombra dinâmica. O mapa de sombra em tempo real ficou só para
  quem se mexe, perto da câmera, e a borda abre com a distância.
- **Todas as tochas são uma luz só** (`TorchField`, `src/render/light.ts`): cada ponto consulta numa grade as três tochas mais
  fortes que o alcançam. O custo não depende de quantas há, então o Mínimo ganhou luz de fogo de verdade na pedra, no chão e
  na armadura. A muralha de fogo entra na mesma conta e ilumina ~40 m à frente dela.
- **Relevo em tudo, com menos textura:** cada material são dois arquivos (cor; relevo + aspereza + cavidade) no lugar de três,
  e os quatro chãos do vale dividem dois. Metade do tamanho de antes. Toda textura emenda nas bordas (teste visual: a grade da
  repetição aparecia no calçamento do castelo).
- **`LiteMaterial`:** a nossa conta de luz para o cenário em todos os presets; aço, couro e pelo continuam no material físico
  do three, que o ambiente do céu ilumina.
- **Chão molhado do pátio espelha a cena** (metade da resolução; cada cavaleiro entra no espelho como uma malha só). Sai
  quando seca. O rio reflete o quadro anterior, mostra o leito com luz ondulante e tem espuma na margem.
- **Imagem final própria nos presets leves** (`src/render/post.ts`): névoa por altura com clarão do sol, brilho das chamas e raios
  tirados de uma cópia de 1/4 da imagem, curva de filme (ACES), vinheta e grão. A cena é desenhada pequena **com MSAA 4×**:
  segura a lâmina e o galho fino, que sem isso piscam em movimento. O custo dele numa placa de verdade não dá para medir na
  nuvem (no emulador, +28%), então é a primeira coisa a sair quando falta folga. Cor em 32 bits por pixel (R11G11B10) no
  lugar de 64: numa GPU integrada o gargalo costuma ser a memória.
- **Serra em volta do vale só para os olhos** (`src/render/peaks.ts`): a borda da sim é um paredão liso; o desenho vira picos com neve e
  um passo do lado do sol. Onde se anda, o chão visto é o da sim (teste em `tests/luz.test.ts`). Nos mapas planos a serra é
  pintada no céu, com relevo, neve e névoa no pé.
- **Folha e grama recebem a luz no vértice**, não no pixel: são muitos pixels um sobre o outro e a luz muda devagar. Efeito
  sem luz (chama, poeira, sangue, fumaça) não monta conta de luz nenhuma: o three montava e jogava fora.
- **Menos shaders:** peça opaca divide um shader de sombra só, e cor e escala de textura são parâmetros, não shaders novos.
- **Se não aguentar**, em ordem: a resolução desce sozinha, como antes, e a imagem final encolhe junto; já com um pouco de
  borrão sai o MSAA; se nem na menor resolução der, o Mínimo troca para a **imagem seca** (sem espelho, brilho e raios, com a
  borda ainda suavizada) e só fica nela se o quadro melhorar. Vale para a sessão.
- **Noite no campo mais clara** que a física pediria: sem tocha por perto, é preciso ver o inimigo.
