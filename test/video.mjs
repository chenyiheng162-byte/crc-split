// Records public/demo.mp4 from the demo mode: stills from headless Chrome, a dot where the tap goes, no sound.
// Run after `npm run build`. Needs Google Chrome and ffmpeg (FFMPEG=<path> picks another one).
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openChrome, serve } from './chrome.mjs';

const server = await serve('');
const chrome = await openChrome();
const { cdp, run } = chrome;
const dir = mkdtempSync(join(tmpdir(), 'crc-video-'));
const list = [];
const until = async (expr) => {
  for (let i = 0; i < 100; i++) { if (await run(expr).catch(() => false)) return; await new Promise((r) => setTimeout(r, 100)); }
  throw new Error(`timeout: ${expr}`);
};
const still = async (seconds) => {
  const { result } = await cdp('Page.captureScreenshot', {});
  const file = join(dir, `${String(list.length).padStart(3, '0')}.png`);
  writeFileSync(file, Buffer.from(result.data, 'base64'));
  list.push([file, seconds]);
};
/** Shows the screen, then a dot on the button, then presses it. */
const tap = async (selector, read) => {
  await run(`document.activeElement?.blur(); document.querySelector('${selector}').scrollIntoView({ block: 'nearest' })`);
  await still(read);
  await run(`(() => { const b = document.querySelector('${selector}'); const r = b.getBoundingClientRect(); const d = document.createElement('div'); d.id = 'tap-dot';
    d.style.cssText = 'position:fixed;z-index:9;width:36px;height:36px;border-radius:50%;background:#d9a400cc;border:3px solid #fff;pointer-events:none;left:' + (r.left + r.width / 2 - 18) + 'px;top:' + (r.top + r.height / 2 - 18) + 'px';
    (b.closest('dialog') || document.body).append(d); })()`);
  await still(0.7);
  await run(`document.getElementById('tap-dot').remove(); document.querySelector('${selector}').click()`);
};
const ready = (text) => until(`document.getElementById('pay').textContent === '${text}' && !document.getElementById('pay').disabled`);
const wallet = async () => { await until(`document.getElementById('wallet').open`); await tap('#wallet-yes', 2.5); };

try {
  await cdp('Page.navigate', { url: `${server.base}/?demo=1` });
  await until(`document.getElementById('badge')?.textContent === 'You are Mia'`);
  await run('document.fonts.ready.then(() => true)');
  await tap('#create-form button', 5);
  await until(`document.getElementById('progress').textContent === '0 of 2 shares paid'`);
  await tap('#demo-next', 4);
  await ready('Pay 12.5 CRC');
  await tap('#pay', 6);
  await wallet();
  await until(`document.getElementById('pay').textContent === 'Paid ✓' && !document.getElementById('demo-next').classList.contains('hidden')`);
  await tap('#demo-next', 5);
  await ready('Pay 20 CRC');
  await tap('#pay', 5);
  await wallet();
  await until(`document.getElementById('demo-next').textContent === 'Back to Mia' && !document.getElementById('home').disabled`);
  await tap('#demo-next', 3);
  await until(`document.getElementById('progress').textContent === '2 of 2 shares paid' && document.getElementById('badge').textContent === 'You are Mia'`);
  await still(5);
  writeFileSync(join(dir, 'list.txt'), [...list, list.at(-1)].map(([f, s]) => `file '${f}'\nduration ${s}`).join('\n'));
  const out = new URL('../public/demo.mp4', import.meta.url).pathname;
  const r = spawnSync(process.env.FFMPEG || 'ffmpeg', ['-y', '-loglevel', 'error', '-threads', '2', '-f', 'concat', '-safe', '0', '-i', join(dir, 'list.txt'), '-vf', 'fps=10,scale=750:-2,format=yuv420p', '-c:v', 'libx264', '-crf', '26', '-movflags', '+faststart', '-map_metadata', '-1', '-an', out], { stdio: 'inherit' });
  if (r.status !== 0) throw new Error('ffmpeg failed');
  console.log(`ok ${list.length} stills, ${list.reduce((s, x) => s + x[1], 0).toFixed(1)} s`);
} finally {
  await chrome.close();
  server.close();
  rmSync(dir, { recursive: true, force: true });
}
