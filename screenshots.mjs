import puppeteer from 'puppeteer';
import { setTimeout } from 'timers/promises';

const BASE = 'https://mirror.nexus-aio.com';
const FAUCET_ADDR = '0x9472f1451147E5C66474c639F960e8a8760686ee';
const RECIPIENT_ADDR = '0x2222222222222222222222222222222222222001';
const FORWARDER_ADDR = '0x4444444444444444444444444444444444444444';
const DELEGATED_ADDR = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';

const shots = [
  // Faucet wallet — Transactions tab (OUT pills)
  { name: 'faucet-txs', url: `${BASE}/address/${FAUCET_ADDR}`, desc: 'Faucet wallet Transactions tab' },
  // Faucet wallet — Internal Txns tab (OUT pills, value filter ON)
  { name: 'faucet-internal', url: `${BASE}/address/${FAUCET_ADDR}`, tab: 'Internal Txns', desc: 'Faucet wallet Internal Txns' },
  // Recipient — Transactions tab (IN pill)
  { name: 'recipient-txs', url: `${BASE}/address/${RECIPIENT_ADDR}`, desc: 'Recipient Transactions tab' },
  // Recipient — Internal Txns tab (IN pill)
  { name: 'recipient-internal', url: `${BASE}/address/${RECIPIENT_ADDR}`, tab: 'Internal Txns', desc: 'Recipient Internal Txns' },
  // Forwarder contract — Internal Txns with filter ON
  { name: 'forwarder-internal-on', url: `${BASE}/address/${FORWARDER_ADDR}`, tab: 'Internal Txns', desc: 'Forwarder Internal Txns (filter ON)' },
  // Delegated address — badge
  { name: 'delegated-badge', url: `${BASE}/address/${DELEGATED_ADDR}`, desc: 'Delegated EIP-7702 badge' },
];

async function run() {
  const browser = await puppeteer.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
  });

  for (const theme of ['dark', 'light']) {
    for (const shot of shots) {
      const page = await browser.newPage();
      await page.setViewport({ width: 1400, height: 900 });

      await page.goto(shot.url, { waitUntil: 'networkidle2', timeout: 30000 });

      // Set theme
      await page.evaluate((t) => {
        document.documentElement.setAttribute('data-theme', t);
      }, theme);
      await setTimeout(300);

      // Click tab if needed
      if (shot.tab) {
        const buttons = await page.$$('button');
        for (const btn of buttons) {
          const text = await btn.evaluate(el => el.textContent.trim());
          if (text.includes(shot.tab) || text.startsWith(shot.tab.split(' ')[0])) {
            await btn.click();
            await setTimeout(3000);
            break;
          }
        }
      }

      await setTimeout(500);

      const filename = `/home/arisedev/mirrorChainDevNet/screenshots/${theme}-${shot.name}.png`;
      await page.screenshot({ path: filename, fullPage: false });
      console.log(`[${theme}] ${shot.desc} → ${filename}`);
      await page.close();
    }
  }

  await browser.close();
  console.log('Done!');
}

run().catch(e => { console.error(e); process.exit(1); });
