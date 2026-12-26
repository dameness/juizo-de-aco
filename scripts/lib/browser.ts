// Utilitários Playwright: sobe o Vite, abre o Chromium (headless com SwiftShader na nuvem; --headed usa a GPU real).
import { createServer, type ViteDevServer } from 'vite';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
// Playwright vem pré-instalado no container da nuvem; no PC do dono, `npm i -D playwright` resolve.
function loadPlaywright(): typeof import('playwright') {
  try { return require('playwright'); } catch { /* tenta o global */ }
  return require('/opt/node-tools/node_modules/playwright');
}

export interface BrowserSession {
  server: ViteDevServer; url: string;
  browser: import('playwright').Browser;
  close(): Promise<void>;
}

/** `webgpu`: aparelho WebGPU por software (ver scripts/webgpu.ts) */
export async function startSession(opts: { headed?: boolean; port?: number; webgpu?: boolean } = {}): Promise<BrowserSession> {
  // sem HMR/watch: editar arquivos durante prints/bench não recarrega a página no meio
  const server = await createServer({ server: { port: opts.port ?? 5199, strictPort: false, host: '127.0.0.1', hmr: false, watch: null }, logLevel: 'silent' });
  await server.listen();
  const addr = server.httpServer!.address() as { port: number };
  const url = `http://127.0.0.1:${addr.port}/`;
  const pw = loadPlaywright();
  const args = opts.headed
    ? ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--enable-gpu-rasterization']
    : [...(opts.webgpu ? ['--use-webgpu-adapter=swiftshader', '--enable-features=Vulkan', '--use-vulkan=swiftshader'] : ['--use-angle=swiftshader']),
      '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu', '--autoplay-policy=no-user-gesture-required'];
  // CHROME=/caminho usa outro Chromium (ex.: o do pacote @sparticuz/chromium quando o do Playwright não baixa)
  const browser = await pw.chromium.launch({ headless: !opts.headed, args, ...(process.env.CHROME ? { executablePath: process.env.CHROME } : {}) });
  return { server, url, browser, async close() { await browser.close(); await server.close(); } };
}

export interface PageRun {
  page: import('playwright').Page;
  errors: string[];
}

export async function openGame(s: BrowserSession, query: string, size = { width: 1280, height: 720 }, video?: string): Promise<PageRun> {
  const ctx = await s.browser.newContext({ viewport: size, deviceScaleFactor: 1, ...(video ? { recordVideo: { dir: video, size } } : {}) });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('console', (m: any) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e: any) => errors.push(String(e)));
  await page.goto(`${s.url}?${query}`, { waitUntil: 'load' });
  return { page, errors };
}

export async function waitReady(page: import('playwright').Page, timeoutMs = 120_000) {
  await page.waitForFunction(() => (window as any).__juizo?.ready === true || ((window as any).__juizo?.errors?.length ?? 0) > 0, null, { timeout: timeoutMs, polling: 250 });
  const errs = await page.evaluate(() => (window as any).__juizo.errors as string[]);
  if (errs.length) throw new Error('erro no jogo: ' + errs.join('\n'));
  // no SwiftShader (nuvem) o print logo depois do "pronto" ainda saía com o quadro velho (a tela de carregamento):
  // espera o jogo desenhar mais uns quadros
  const f0 = await page.evaluate(() => (window as any).__juizo.frames as number);
  await page.waitForFunction((f: number) => (window as any).__juizo.frames >= f + 20, f0, { timeout: timeoutMs, polling: 100 });
}
