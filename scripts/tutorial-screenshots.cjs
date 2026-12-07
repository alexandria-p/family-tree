#!/usr/bin/env node
/**
 * Regenerates the tutorial screenshots in public/tutorial/ by driving the real app.
 * Run after any user-facing change:   npm run tutorial:screenshots
 *
 * Needs Playwright with Chromium available (`require('playwright')`); it builds the
 * app, starts `vite preview` on a spare port, captures each scene, then stops.
 * Each scene's file name must match an `image` in src/tutorial.ts. Every scene is captured twice: on a
 * computer screen (public/tutorial/) and on a phone screen (public/tutorial/phone/, shown on phones).
 * `--only=desk` or `--only=phone` captures just one of them.
 */
const { spawn, execSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'public', 'tutorial');
const PORT = 4179;
const URL = `http://127.0.0.1:${PORT}/family-tree/`;
const MODES = {
  desk: { out: OUT, ctx: { viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 }, quality: 82 },
  phone: { out: path.join(OUT, 'phone'), ctx: { viewport: { width: 390, height: 700 }, deviceScaleFactor: 2 }, quality: 72 },
};

const HL_CSS = `.tut-hl { outline: 3px solid #e8590c !important; outline-offset: 3px; border-radius: 8px; box-shadow: 0 0 0 9px rgba(232,89,12,0.18) !important; }`;

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  // the local demo build (.env.demo): example tree, no sign-in — screenshots never touch the real database
  if (!process.argv.includes('--no-build')) execSync('npm run build -- --mode demo', { cwd: ROOT, stdio: 'inherit' });
  const server = spawn('npx', ['vite', 'preview', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort', '--bypass-lock'], { cwd: ROOT, stdio: 'ignore' });
  try {
    await waitFor(URL);
    const only = process.argv.find((a) => a.startsWith('--only='))?.slice(7);
    for (const mode of Object.keys(MODES)) if (!only || only === mode) await capture(mode);
  } finally {
    server.kill();
  }
}

async function waitFor(url) {
  for (let i = 0; i < 150; i++) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('preview server did not start');
}

/** A browser tab signed in as a given person (one shared context, so tabs can see each other). */
async function newUser(ctx, name, color, initials) {
  const page = await ctx.newPage();
  await page.addInitScript(
    ([name, color, initials]) => {
      localStorage.setItem('ft-tutorial-seen', '1');
      if (!sessionStorage.getItem('ft-me'))
        sessionStorage.setItem('ft-me', JSON.stringify({ id: name + Math.random(), name, color, initials }));
    },
    [name, color, initials],
  );
  return page;
}

async function capture(mode) {
  const { out: dir, ctx: ctxOpts, quality } = MODES[mode];
  const phone = mode === 'phone';
  console.log(phone ? 'Phone:' : 'Computer:');
  fs.mkdirSync(dir, { recursive: true });
  const browser = await chromium.launch();
  const ctx = await browser.newContext(ctxOpts);
  const page = await newUser(ctx, 'Alex Morgan', '#1c7ed6');
  await page.goto(URL);
  await page.waitForSelector('.card');
  await page.addStyleTag({ content: HL_CSS });
  await page.waitForTimeout(600);

  const shot = async (file) => {
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(dir, file), type: 'jpeg', quality });
    await page.evaluate(() => document.querySelectorAll('.tut-hl').forEach((e) => e.classList.remove('tut-hl')));
    console.log('  ✓', file);
  };
  // highlight; on a phone (the card fills the screen) also scroll it to the top
  const hl = (sel) =>
    page
      .locator(sel)
      .first()
      .evaluate((e, phone) => {
        e.classList.add('tut-hl');
        if (phone && e.closest('.panel')) e.scrollIntoView({ block: 'start' });
      }, phone);
  const closePanel = async () => {
    if (await page.locator('.panel').count()) await page.click('.close-btn');
  };
  const open = async (name) => {
    await closePanel();
    await page.locator('.react-flow__node', { hasText: name }).first().dispatchEvent('click');
    await page.waitForSelector('.panel');
  };
  // phones: the whole tree on screen (cards off screen can't be dragged between)
  const fit = async () => {
    if (!phone) return;
    await page.click('.react-flow__controls-fitview');
    await page.waitForTimeout(400);
  };
  const expand = (title) =>
    page.locator('.panel details.section > summary', { hasText: title }).first().evaluate((s) => (s.parentElement.open = true));

  // board
  await fit();
  await shot('board.jpg');

  // new card
  await hl('.toolbar button:has-text("New card")');
  await page.click('.toolbar button:has-text("New card")');
  await hl('.toolbar button:has-text("New card")');
  await page.fill('[data-field="firstName"] input', 'Eleanor');
  await page.fill('[data-field="surname"] input', 'Whitmore');
  await shot('new-card.jpg');
  await page.click('.panel-footer button.danger');
  await page.click('.confirm-dialog button.danger-solid');
  await page.waitForTimeout(200);

  // photo: show the row-matching step with a sample handwritten-style card
  const cardImg = path.join(ROOT, 'node_modules', '.tutorial-card.png');
  await makeCard(browser, cardImg);
  await page.click('.adv-menu > button');
  await page.click('.adv-menu-list button:has-text("Card from photo")');
  // first time: the download notice (Wi-Fi) before the photo can be chosen
  if (await page.locator('.download-notice').count()) await page.click('.photo-import button:has-text("Continue")');
  await page.setInputFiles('.modal input[type=file]', cardImg);
  await page.waitForSelector('.map-row', { timeout: 120000 });
  await page.locator('.row-box').nth(1).click();
  await shot('photo.jpg');
  await page.click('.modal button:has-text("Cancel")');

  // details
  await open("Mary Elizabeth");
  await hl('.panel details.section');
  await shot('details.jpg');

  // connect: drag from Ruth's dot to Lily
  await closePanel();
  await fit();
  if (phone) {
    // phones don't zoom out far enough to drag between Ruth and Lily: use "+ Add relationship" on Ruth's card
    await open('Ruth');
    await page.click('.panel button.add:has-text("Add relationship")');
  } else {
    const fromName = 'Ruth';
    await page.hover(`.card:has-text("${fromName}")`);
    const from = await page.locator(`.react-flow__node:has-text("${fromName}") .react-flow__handle[data-handleid="right"]`).boundingBox();
    const to = await page.locator('.react-flow__node:has-text("Lily") .react-flow__handle[data-handleid="left"]').boundingBox();
    await page.mouse.move(from.x + 5, from.y + 5);
    await page.mouse.down();
    await page.mouse.move(to.x + 5, to.y + 5, { steps: 12 });
    await page.mouse.up();
  }
  await page.waitForSelector('.modal');
  await hl('.radio-list');
  await shot('connect.jpg');
  await page.click('.modal button:has-text("Cancel")');

  // move: hover a draggable line segment
  await closePanel();
  await fit();
  const seg = await page.evaluate(() => {
    const r = [...document.querySelectorAll('.seg-handle.seg-y')]
      .map((e) => e.getBoundingClientRect())
      .filter((r) => r.left >= 0 && r.right <= innerWidth && r.top > 120 && r.bottom < innerHeight)
      .sort((a, b) => b.width - a.width)[0];
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  await page.mouse.move(seg.x, seg.y);
  await page.mouse.down();
  await page.mouse.move(seg.x, seg.y - 18, { steps: 5 });
  await shot('move.jpg');
  await page.mouse.move(seg.x, seg.y, { steps: 3 });
  await page.mouse.up();
  await page.keyboard.press('Escape');

  // immediate family
  await open("Ruth");
  await hl('.panel details.section:nth-of-type(2)');
  await shot('family.jpg');

  // jobs
  await open("Arthur “Art” James");
  await expand('Jobs');
  await page.locator('.panel details.section > summary', { hasText: 'Jobs' }).scrollIntoViewIfNeeded();
  await hl('.panel details.section:has(> summary:has-text("Jobs"))');
  await shot('jobs.jpg');

  // sections + fields: Arthur's "Military service", adding a photo field
  const mil = page.locator('.panel details.custom:has(> summary:has-text("Military service"))');
  await mil.locator('button:has-text("+ Add field")').click();
  await mil.locator('.add-field input').fill('Medal');
  await mil.locator('.add-field select').selectOption('photo');
  await mil.locator('.add-field').scrollIntoViewIfNeeded();
  await hl('.panel details.custom:has(> summary:has-text("Military service"))');
  await shot('sections.jpg');
  await mil.locator('.add-field button:has-text("Cancel")').click();

  // templates: rename a field in Arthur's section and click "Update template"
  const reg = mil.locator('.custom-field').filter({ has: page.locator('.custom-field-label:text-is("Regiment")') });
  await reg.locator('button[aria-label="Edit field"]').click();
  await mil.locator('.custom-field.editing input[aria-label="Field label"]').fill('Regiment or ship');
  await mil.locator('.custom-field.editing button:has-text("Done")').click();
  await mil.locator('.section-menu .adv-menu > button').click();
  await mil.locator('.adv-menu-list button:has-text("Update template")').click();
  await page.waitForSelector('.tpl-apply');
  await hl('.tpl-apply .radio-list');
  await shot('templates.jpg');
  await page.click('.tpl-apply button:has-text("Cancel")');

  // documents
  await open("Edith");
  await expand('Documents');
  const img = path.join(ROOT, 'node_modules', '.tutorial-photo.png');
  await makePhoto(browser, img);
  await page.setInputFiles('.panel details.attachments input.docs-upload', img);
  await page.waitForTimeout(600);
  const fresh = page.locator('.panel .doc.editing');
  await fresh.locator('input[placeholder^="Name"]').fill('Wedding photograph');
  await fresh.locator('.add-chip').click();
  await page.locator('.section-chip-menu .adv-menu-list button', { hasText: 'Marriage' }).click();
  await fresh.locator('button:has-text("Done")').click();
  await page.locator('.panel button:has-text("Use as profile picture")').first().click();
  // show a document being edited (Cancel / Done)
  const certId = await page.locator('.panel .doc').filter({ hasText: 'Death certificate' }).getAttribute('data-doc');
  const cert = page.locator(`.panel .doc[data-doc="${certId}"]`);
  await cert.locator('button:has-text("Edit")').click();
  await cert.locator('input[placeholder^="Name"]').fill('Death certificate (original with Aunt June)');
  await cert.locator('.icon-picker button[aria-label^="Certificate"]').click();
  await page.locator('.panel details.attachments > summary').scrollIntoViewIfNeeded();
  await hl('.panel details.attachments');
  await shot('attachments.jpg');
  await page.locator('.panel .doc.editing button:has-text("Cancel")').click();
  await closePanel();

  // together: a second person opens Mary and edits a field
  const other = await newUser(ctx, 'Jordan Lee', '#2f9e44', 'JL');
  await other.goto(URL);
  await other.waitForSelector('.card');
  await other.locator('.react-flow__node', { hasText: 'Mary Elizabeth' }).first().dispatchEvent('click');
  await other.click('[data-field="birth"] input[aria-label="Day"]');
  await other.mouse.move(640, 420);
  await page.waitForTimeout(800);
  await page.locator('.react-flow__node', { hasText: 'Mary Elizabeth' }).first().dispatchEvent('click');
  await page.waitForTimeout(500);
  await other.mouse.move(520, 300, { steps: 4 });
  await page.waitForTimeout(500);
  await hl('.people-online');
  await shot('together.jpg');

  // chat: Jordan writes in the chat and comments on Edith's card; we get a red count, open the chat and reply
  if (await other.locator('.panel').count()) await other.click('.panel .close-btn'); // a phone shows the card full-screen
  await other.click('.chat-btn');
  const ob = other.locator('.chat-panel .chat-composer textarea');
  await ob.pressSequentially('I found the discharge papers for @arth');
  await ob.press('Tab');
  await ob.pressSequentially("in Gran's box of letters. I'll scan them this weekend.");
  await other.click('.chat-panel .chat-composer button:has-text("Send")');
  await other.click('.chat-panel .close-btn');
  await other.locator('.card:has-text("Edith")').first().dispatchEvent('click');
  const oc = other.locator('.panel .card-comments');
  if (!(await oc.evaluate((d) => d.open))) await oc.locator('summary').click();
  await oc.locator('.chat-composer textarea').fill('Does anyone know where Edith is buried?');
  await oc.locator('button:has-text("Send")').click();
  await page.waitForTimeout(800);
  await closePanel();
  await page.click('.chat-btn');
  await page.fill('.chat-panel .chat-composer textarea', 'Brilliant, thank you!');
  await page.click('.chat-panel .chat-composer button:has-text("Send")');
  await page.waitForTimeout(300);
  // starting an @mention: the list of people and cards
  await page.locator('.chat-panel .chat-composer textarea').pressSequentially('@jo');
  await page.waitForTimeout(200);
  await hl('.chat-panel');
  await shot('chat.jpg');
  await page.locator('.chat-panel .chat-composer textarea').fill('');
  await page.click('.chat-panel .close-btn');
  await other.close();
  await closePanel();

  // preferences
  await page.click('.me-btn');
  await page.fill('.initials-input', 'AM');
  await hl('.modal .swatches');
  await shot('preferences.jpg');
  await page.click('.modal button:has-text("Cancel")');

  // signing in (the sign-in screen, shown via #preview-login since the screenshot build has no Supabase)
  const login = await newUser(ctx, 'Alex Morgan', '#1c7ed6', 'AM');
  await login.goto(URL + '#preview-login');
  await login.waitForSelector('.auth-card');
  await login.fill('#login-name', 'Sam Taylor');
  await login.fill('#login-password', 'xxxxxxxxxxxxxxxx');
  await login.click('text=Forgot password?');
  await login.waitForTimeout(250);
  await login.screenshot({ path: path.join(dir, 'signin.jpg'), type: 'jpeg', quality });
  console.log('  ✓ signin.jpg');
  await login.close();

  // saving: the Advanced menu (templates & backups, export, import)
  await page.click('.adv-menu > button');
  await hl('.adv-menu-list');
  await shot('saving.jpg');
  await page.keyboard.press('Escape');

  // recycle bin: remove a section from a card, then open Advanced → Recycle bin
  await page.locator('.react-flow__node', { hasText: 'Arthur' }).first().dispatchEvent('click');
  await page.waitForSelector('.panel details.section.custom');
  await page.locator('.panel details.section.custom').first().locator('.adv-menu > button').click();
  await page.click('.adv-menu-list button:has-text("Remove section")');
  await page.locator('.confirm-dialog .modal-actions button').last().click();
  await page.click('.panel button[aria-label="Close"], .panel .close');
  await page.waitForTimeout(250);
  await page.click('.toolbar .adv-menu > button');
  await page.click('.adv-menu-list button:has-text("Recycle bin")');
  await page.waitForSelector('.recycle-bin');
  await hl('.bin-list li button.primary');
  await shot('bin.jpg');

  await browser.close();
}

/** A sample record card written with labels, for the photo screenshot. */
async function makeCard(browser, file) {
  const p = await browser.newPage({ viewport: { width: 900, height: 600 } });
  const rows = ['<b>Name:</b> MARGARET ELLEN DOYLE', "<b>Née:</b> O'BRIEN", '<b>Gender:</b> F', '<b>Born:</b> 12 MARCH 1891', '<b>Died:</b> ABT 1962', '<b>Place of birth:</b> CORK'];
  await p.setContent(`<div style="font:30px 'Courier New';padding:36px;background:#fffdf6;width:760px;line-height:56px">${rows.map((r) => `<div>${r}</div>`).join('')}</div>`);
  await p.locator('div').first().screenshot({ path: file });
  await p.close();
}

/** A stand-in "old photo" for the documents screenshot. */
async function makePhoto(browser, file) {
  const p = await browser.newPage({ viewport: { width: 400, height: 300 } });
  await p.setContent(`<body style="margin:0"><div style="width:400px;height:300px;background:radial-gradient(circle at 50% 40%,#d8c7a4,#7a6448);display:grid;place-items:center;font:20px Georgia;color:#3b2f25">Wedding, 1903</div></body>`);
  await p.screenshot({ path: file });
  await p.close();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
