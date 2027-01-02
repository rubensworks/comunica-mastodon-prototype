#!/usr/bin/env node
// Draws the PNG icons of the home screen app from public/icons/icon.svg. Needs Playwright: node scripts/icons.cjs
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');

const DIR = path.join(__dirname, '../public/icons');
const SIZES = { 'apple-touch-icon.png': 180, 'icon-192.png': 192, 'icon-512.png': 512 };

(async () => {
  const svg = fs.readFileSync(path.join(DIR, 'icon.svg'), 'utf8');
  const browser = await chromium.launch();
  for (const [file, size] of Object.entries(SIZES)) {
    const page = await browser.newPage({ viewport: { width: size, height: size } });
    await page.setContent(`<style>html,body{margin:0}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`);
    await page.screenshot({ path: path.join(DIR, file), omitBackground: false });
    await page.close();
  }
  await browser.close();
})();
