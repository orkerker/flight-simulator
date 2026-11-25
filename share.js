// Starts the simulator server plus a free Cloudflare "quick tunnel", which gives a public
// https link (valid certificate, no router or firewall changes). The link works while this
// window is open and changes every time it starts.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const isWin = process.platform === 'win32';
const BIN = path.join(__dirname, 'bin', isWin ? 'cloudflared.exe' : 'cloudflared');
const DOWNLOADS = {
  'win32-x64': 'cloudflared-windows-amd64.exe',
  'win32-ia32': 'cloudflared-windows-386.exe',
  'linux-x64': 'cloudflared-linux-amd64',
  'linux-arm64': 'cloudflared-linux-arm64',
};

async function ensureCloudflared() {
  if (fs.existsSync(BIN)) return BIN;
  const file = DOWNLOADS[`${process.platform}-${process.arch}`];
  if (!file) {
    console.error('  התקן את cloudflared ידנית: https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/');
    process.exit(1);
  }
  const url = `https://github.com/cloudflare/cloudflared/releases/latest/download/${file}`;
  console.log('  מוריד את cloudflared (פעם אחת בלבד, כ-60MB)…');
  const res = await fetch(url);
  if (!res.ok) throw new Error(`ההורדה נכשלה: ${res.status}`);
  fs.mkdirSync(path.dirname(BIN), { recursive: true });
  fs.writeFileSync(BIN, Buffer.from(await res.arrayBuffer()));
  if (!isWin) fs.chmodSync(BIN, 0o755);
  return BIN;
}

const bin = await ensureCloudflared();
const { setPublicUrl } = await import('./server.js');

const tunnel = spawn(bin, ['tunnel', '--no-autoupdate', '--url', `http://localhost:${PORT}`], { stdio: ['ignore', 'pipe', 'pipe'] });
let found = false;
const onOutput = (chunk) => {
  const m = String(chunk).match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
  if (m && !found) {
    found = true;
    setPublicUrl(m[0]);
    console.log('\n  ════════════════════════════════════════════════');
    console.log('  🌍 קישור לשיתוף (עובד מכל מקום, כל עוד החלון פתוח):');
    console.log(`     ${m[0]}`);
    console.log('  פתח אותו במחשב, וסרוק את קוד ה-QR עם הטלפון.');
    console.log('  ════════════════════════════════════════════════\n');
  }
};
tunnel.stdout.on('data', onOutput);
tunnel.stderr.on('data', onOutput);
tunnel.on('exit', (code) => {
  console.error(`  המנהרה נסגרה (קוד ${code}). הקישור הציבורי לא זמין יותר; הרשת המקומית ממשיכה לעבוד.`);
});
setTimeout(() => { if (!found) console.error('  המנהרה עדיין לא מוכנה. בדוק את חיבור האינטרנט.'); }, 30000).unref();

const stop = () => { tunnel.kill(); process.exit(0); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
