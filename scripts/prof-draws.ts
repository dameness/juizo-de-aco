// Um quadro dissecado: draw calls por passo (sombra/cena/pós) e por objeto (nome do pai mais próximo com nome), com
// triângulos e materiais distintos. Uso: node scripts/prof-draws.ts "<query>" [--port=5212]
import { startSession, openGame, waitReady } from './lib/browser.ts';

const args = process.argv.slice(2);
const query = args.find((a) => !a.startsWith('--')) ?? 'scene=br&allbots&seed=5&preset=baixo';
const port = Number(args.find((a) => a.startsWith('--port='))?.split('=')[1] ?? 5212);
const s = await startSession({ port });
try {
  const { page } = await openGame(s, `${query}&backend=webgl2`);
  await waitReady(page, 600_000);
  await page.waitForTimeout(3000);
  const out = await page.evaluate(() => new Promise<string>((resolve) => {
    const gfx = (window as any).__juizo.gfx, r = gfx.renderer, be = r.backend;
    const orig = be.draw.bind(be);
    const rows = new Map<string, { n: number; tris: number; mats: Set<string> }>();
    let armed = false, done = false;
    const scene = gfx.scene;
    // a raiz (filho direto da cena) diz de onde veio: o nome, ou o tipo e quantos filhos tem
    const label = (o: any) => {
      let x = o, path: string[] = [];
      while (x && x.parent && x.parent !== scene) { if (x.name) path.push(x.name); x = x.parent; }
      const top = x && x.parent === scene ? `#${scene.children.indexOf(x)}${x.name ? ':' + x.name : ''}(${x.type},${x.children.length})` : '?';
      const vc = o.geometry?.attributes?.position?.count ?? 0;
      return `${top} ${path.join('<')} ${o.type}${o.isInstancedMesh ? `[inst ${o.count}]` : ''} ${o.material?.type ?? ''} v${vc}${o.castShadow ? ' S' : ''}`;
    };
    be.draw = (ro: any, info: any) => {
      if (armed && !done) {
        // espelho: o chão molhado do pátio · tela: passe de tela cheia (depois da cena)
        const shadow = ro.object.isQuadMesh ? 'tela' : ro.camera?.isOrthographicCamera ? 'sombra' : ro.camera === gfx.camera ? 'cena' : 'espelho';
        const k = `${shadow.padEnd(7)} ${label(ro.object)}`;
        let e = rows.get(k); if (!e) rows.set(k, e = { n: 0, tris: 0, mats: new Set() });
        e.n++;
        const g = ro.object.geometry, idx = g.index ? g.index.count : g.attributes.position?.count ?? 0;
        e.tris += (idx / 3) * (ro.object.isInstancedMesh ? ro.object.count : 1);
        e.mats.add(ro.material.uuid);
      }
      return orig(ro, info);
    };
    requestAnimationFrame(() => { armed = true; requestAnimationFrame(() => { requestAnimationFrame(() => {
      done = true; be.draw = orig;
      const list = [...rows].sort((a, b) => b[1].n - a[1].n);
      const tot = list.reduce((a, [, v]) => a + v.n, 0), tt = list.reduce((a, [, v]) => a + v.tris, 0);
      resolve(`total ${tot} draws, ${(tt / 1000).toFixed(0)}k tris (em 2 quadros: divida por 2)\n` + list.map(([k, v]) => `${String(v.n).padStart(4)} ${String(Math.round(v.tris / 1000)).padStart(5)}k  mats ${v.mats.size}  ${k}`).join('\n'));
    }); }); });
  }));
  console.log(out);
} finally { await s.close(); }
process.exit(0);
