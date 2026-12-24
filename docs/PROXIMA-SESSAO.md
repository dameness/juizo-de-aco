# Próxima sessão: seguir a lista do dono

Ponto de partida de uma sessão nova. Leia inteiro antes de mexer em código.

## Onde estamos
- **17/12/2026, decisão do dono:** a versão de câmera livre é a principal ("o Tab já tem o modo bloqueado"). Ela está
  na `main`, publicada na raiz do Pages e em `/livre/` (o workflow do Pages só publica push no `claude/clever-davinci-nlvxls`, que não é mais atualizado). A clássica fica
  guardada no branch `claude/versao-classica`, sem publicar e sem desenvolvimento novo. Armas novas e cavalos só na
  principal.
- **Armas de haste e cavalos: prontos** (17/12; DECISOES "Armas de haste" e "Cavalos"). Conferir no PC: pose do
  cavaleiro na sela, patas no galope, tamanho do cavalo, sons de casco e relincho.
- **Cavalo realista e liça: prontos** (17/12; DECISOES "Cavalo realista" e "Liça a cavalo"). Conferir no PC: as 16
  pelagens, casco no chão no galope, cavaleiro acompanhando a sela; duelo/treino a cavalo na liça.
- **Casco, sela e alcance real: prontos** (17/12; DECISOES "Casco, sela e alcance real"). Conferir no PC: casco no
  galope, cavaleiro parado na sela nas curvas, mira dourada na distância certa, rótulo do anel de aparar. Prints na
  nuvem: `CHROME=<chromium> npm run shots -- cavalo cavalo-galope cavalo-pampa --presets=medio`.
- F0–F6 prontas (`ef10cfc` F6 battle royale; o jogo é publicado no GitHub Pages a partir de `claude/clever-davinci-nlvxls`).
- Depois da F6 o dono pediu, nesta ordem: **parry que se sente → agarrar e derrubar → treino guiado → replay da morte →
  torneio → batalha em times → online com amigos (F7)**.
- **Parry que se sente: pronto** (`1ee91ce`, também em `claude/clever-davinci-nlvxls`, então está no Pages).
- **Agarrão: pronto** (também em `claude/clever-davinci-nlvxls`). Regras em `docs/DECISOES.md` ("Agarrão"), números
  em `docs/DIARIO.md`. Falta só tirar os prints `agarrao` e `derrubada` e conferir no browser (`npm run shots -- agarrao`
  no PC): a sessão que fechou o agarrão não tinha Chromium na nuvem.
- **Treino guiado: pronto** (11 lições, `src/game/lessons.ts`; DECISOES "Treino guiado"). Print `treino` para o PC.
- **Jogador novo: pronto** (24/12/2026; DECISOES "Jogador novo", DIARIO "Playtest de jogador novo"): seta do corte, avisos de
  bandagem, Escudeiro mais lento, menu e ficha das classes, painel de teclas curto, shaders guardados entre partidas. O que
  conferir no PC está no fim da seção do DIARIO.
- **Replay da morte: pronto** (`src/render/replay.ts`; DECISOES "Replay da morte"). Conferir no browser do PC.
- **Torneio: pronto** (7 campeões em `data/tourney.json`; DECISOES "Torneio"). Print `torneio` para o PC.
- **Batalha em times: pronta** (4×4 a 8×8 na esplanada do castelo; DECISOES "Batalha em times"). Print `times` para o PC.
- **Online (F7): pronto** (`src/net/`, `npm run server`; DECISOES "Online (F7)"). Entradas determinísticas, servidor
  autoritativo, salas por código, bots nas vagas, testado com atraso simulado em Node. Sem predição do próprio corpo
  (explicado na DECISOES). Conferir no PC com duas abas e, se possível, com um amigo na rede.
- Leia: `CLAUDE.md`, `docs/DESIGN.md`, `docs/DECISOES.md`, `docs/DIARIO.md`, `README.md`.

## Próximos (planos combinados com o dono, nesta ordem)
- **F8 Polimento:** o que ficou do diário está feito (bots presos, saque animado, estradas no mapa, muralha de perto;
  DIARIO "Polimento (F8)"). Falta o que precisa dos olhos do dono no PC: conferir a muralha de perto e o saque nos
  prints, e dizer o que mais incomoda na sensação, variedade (animações, gritos, VFX) e desempenho.
  Pedido do dono (feito, ver DIARIO "Painel de teclas e comandos simples"): painel de teclas do momento na direita,
  comandos simples para fluir (fila de golpes, investida, golpe do rolamento) e guarda direcional opcional. Ajustar o
  que ele disser depois de jogar (limiar do puxão do mouse, combos novos).
  Se o atraso do online incomodar: predição com rollback (salvar/restaurar a sim inteira).
- Para cada item: testes verdes, prints, DECISOES/DIARIO/README, commit e push nos dois branches.

## Regras de trabalho
- Fale com o dono em português, respostas curtas.
- Branches: desenvolvimento na `main`. A clássica
  (`claude/versao-classica`; os antigos `claude/clever-davinci-nlvxls` e `claude/dreamy-archimedes-qe8s5w` também
  são ela) não recebe mais nada. Sem PR. Nada sobrevive sem push.
- Commits em português no estilo dos anteriores. Nenhum identificador de modelo em commits ou código.
- Privacidade: nenhum dado do dono (nome, e-mail) em requisições externas.

## Armadilhas já conhecidas
- Node 22 roda TS por "strip": sem `enum`, sem parameter properties, imports com `.ts`.
- Cada `Sim` aloca memória WASM do Jolt: testes e scripts chamam `sim.dispose()`. Objetos criados com `new J.X` → `J.destroy`.
- `src/sim/` não pode usar `Math.random`, three.js nem DOM (há teste). Tudo pela seed (`Rng`, `noise.ts`).
- Ordem do passo: `preStep` de cada cavaleiro (combate → cápsula → fantasma → ragdoll) → física → `postStep` → acertos →
  BR → LOD. A técnica do agarrão resolve dentro do `preStep` de quem segura; o LOD cria o ragdoll de quem caiu no fim
  do passo (por isso `Knight.thrown` guarda o impulso até lá).
- Render em TSL com MRT: material transparente/efeito usa `mrtNode = effectOutputs()` (`src/render/gfx.ts`).
- Na nuvem: WebGL2/SwiftShader. `npm run shots -- <nome> --presets=baixo` roda um print só; olhe as imagens.
- `npm test` leva ~3 min na nuvem; `npm run duelos -- --n=100` ~25 s.
