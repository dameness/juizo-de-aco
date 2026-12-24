# Juízo de Aço

Cavaleiros em armadura de placa, espada física, sangue, chuva. Jogo no browser, uso pessoal.

## Rodar
```bash
git clone https://github.com/dameness/juizo-de-aco.git
cd juizo-de-aco
git checkout main
npm install
npm run dev
```
Abra http://localhost:5173 (abre no menu). O anel que aparece em volta de quem te ataca fecha até o golpe chegar: dourado = hora de aparar, branco = aparo perfeito (Opções → Aviso de golpe). Menu → Torneio: sete campeões em sequência até o Juiz de Aço (o progresso fica salvo). Quem nunca jogou começa em Menu → Treino: 11 lições curtas (primeiros passos, guarda, aparo, resposta, fresta, chute, mordschlag, agarrar, execução, bandagem). Ao morrer (fora a execução) vem um replay em câmera lenta; Espaço pula. Atalhos por URL: `?scene=duel`, `?scene=lesson&lesson=aparo`, `?scene=br` (battle royale), `?scene=team&size=8` (batalha em times), `?scene=sandbox`, `?scene=vale` (câmera livre no vale: WASD, Shift, mouse), `?preset=baixo`, `?stats`, `?wx=0.8` (fixa o clima: 0 entardecer → 1 noite de chuva).

## Versões
- Principal (Pages na raiz e em `/livre/`, branch `main`): câmera livre estilo
  PUBG, o corpo segue a mira; Tab trava no alvo e vira o modo duelo. É onde o jogo continua sendo feito.
- Clássica (o cavaleiro sempre encara a câmera): guardada no branch `claude/versao-classica`, sem publicar e sem
  desenvolvimento novo desde 17/12/2026.

## Controles
| Tecla | Ação |
|---|---|
| W A S D / Shift | andar / correr |
| Espaço | cambalhota na direção |
| Botão esquerdo | cortar — a altura da câmera escolhe alto/meio/baixo/vertical, A/D o lado; segurar carrega |
| R | estocada — a altura da câmera mira rosto, garganta, peito ou virilha |
| Botão direito | guarda (vai sozinha para a linha do golpe); apertar logo antes do golpe chegar = aparar (em cima da hora = perfeito) |
| Botão esquerdo / R depois de aparar | resposta: contra-golpe rápido e mais forte enquanto o outro está aberto |
| Botão esquerdo / R durante um golpe | fica na fila e sai no encaixe do combo (não precisa acertar o tempo exato) |
| Shift + botão esquerdo / R | investida: correndo, o golpe sai com passo longo e 25% mais força (gasta mais fôlego) |
| Espaço e logo esquerdo / R | golpe saindo do rolamento: armado mais curto |
| Mouse (guarda direcional, alvo travado) | puxe para cima, esquerda ou direita: a guarda fica desse lado e o corte sai de lá (Opções → Guarda) |
| Q | chute (quebra a guarda) |
| C | agarrar (vence a guarda). Segurando: esquerdo derruba, direito desarma, R pomo no rosto, Q empurra. Agarrado: aperte tudo para se soltar |
| F | empunhadura: normal → meia-espada → mordschlag |
| E | executar quem está no chão ou atordoado |
| B | enfaixar: um toque, 2,4 s parado (estanca o sangue); no meio de um golpe, começa quando ele acaba |
| Tab / botão do meio | travar no adversário (modo duelo: mouse ↑ ↓ sobe e desce a mira, puxão ← → troca de alvo) |
| E (battle royale) | revistar baú, armeiro, carroça, cadáver; pegar arma do chão |
| 1 / 2 / 3 · G | trocar entre as duas espadas e a adaga · largar a arma |
| E (perto de um cavalo) | montar; E de novo desmonta (só devagar) |
| Montado: W A S D · Shift · Espaço | leva o cavalo para onde a câmera aponta (trote) · galope (atropela, gasta o fôlego do cavalo) · empinar e pisotear |
| Espaço (morto) | assistir outro cavaleiro |
| Esc | pausa · F3 desempenho |

Armas de haste (achadas no saque ou escolhidas como Machadeiro, Maceiro e Lanceiro): machado (o 3º golpe seguido é uma
machadada de cima), maça (amassa a placa; cada 2º golpe é pancada de cima) e lança (clique estoca longe, R varre; a 3ª
estocada seguida vai mais longe). Escudos (classes Espada e broquel e Espada e escudo, ou achados no saque): com arma de
uma mão, o botão direito ergue o escudo; o golpe e a flecha que batem nele param, apertar em cima da hora apara, e ele
gasta até rachar. Com arma de duas mãos ele vai nas costas. Cavalos de várias pelagens (negro, branco, castanho, pampa e outras) ficam soltos no mapa (Opções → Cavalos).

Na direita da tela fica o painel com as teclas do momento: só o essencial até você concluir o treino, depois tudo (contra-golpe, executar, saquear, agarrão, combo). Opções → Painel de teclas muda para Completo ou Desligado.

## Online com amigos
```bash
git pull
npm run server     # porta 8787 (PORT=... muda); mostra os endereços da máquina
```
O servidor recompila o jogo sozinho quando o código mudou (o `npm run build` antigo deixava os amigos com uma versão
velha, que dessincronizava). Depois de atualizar, todos recarregam a página com Ctrl+F5; um jogo de outra versão é
recusado na entrada com esse aviso. A simulação usa a própria trigonometria, então Chrome, Firefox e o servidor batem
passo a passo.
Os amigos abrem `http://SEU-IP:8787` → Online → um cria a sala e passa o código de quatro letras, os outros entram com
ele. Duelo, times ou battle royale; as vagas que faltarem ficam com bots. Pela internet, abra a porta 8787 no roteador.
A página do GitHub Pages (https) não consegue falar com o servidor: use o endereço do servidor.

## Ferramentas
- `npm test` · `npm run typecheck` · `npm run server` (online)
- `npm run duelos -- --n=100` — 100 duelos bot×bot em Node (resumo de causas de morte e vitórias)
- `npm run shots` — prints em `shots/` · `npm run bench -- --headed` — ms/quadro com a GPU do PC
- `npm run sons` — prévias dos sons em `sons/`

Especificação em `docs/DESIGN.md`, decisões em `docs/DECISOES.md`, diário em `docs/DIARIO.md`.
