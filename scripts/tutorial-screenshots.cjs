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
      localStorage.setItem('ft-tutorial-seen:v1', '1');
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
  await page.click('.danger-zone button.danger-solid');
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

  // connect and arrange: animations (see `animate` below), each recorded in a tab of its own
  await animate(browser, mode, 'connect.gif', connectScene);
  await animate(browser, mode, 'move.gif', arrangeScene);
  await animate(browser, mode, 'snap.gif', snapScene);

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

// ---------- animations ----------

/** A pointer drawn on the page (videos don't show the real one): an arrow on a computer, a fingertip on a phone. */
function addPointer(phone) {
  addEventListener('DOMContentLoaded', () => {
    const c = document.createElement('div');
    c.style.cssText = 'position:fixed;left:0;top:0;z-index:2147483647;pointer-events:none;transform:translate(-200px,-200px)';
    c.innerHTML = phone
      ? '<div style="width:36px;height:36px;margin:-18px 0 0 -18px;border-radius:50%;background:rgba(60,45,30,.3);border:2px solid rgba(255,255,255,.95);box-shadow:0 1px 5px rgba(0,0,0,.35);transition:transform .12s"></div>'
      : '<svg width="26" height="26" viewBox="0 0 24 24" style="display:block;filter:drop-shadow(0 1px 2px rgba(0,0,0,.4));transition:transform .12s"><path d="M3 2l7 19 2.6-7.4L20 11z" fill="#111" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>';
    document.body.appendChild(c);
    const dot = c.firstElementChild;
    const at = (e) => (c.style.transform = `translate(${e.clientX}px,${e.clientY}px)`);
    addEventListener('mousemove', at, true);
    addEventListener('pointermove', at, true);
    addEventListener('mousedown', () => (dot.style.transform = 'scale(0.8)'), true);
    addEventListener('mouseup', () => (dot.style.transform = ''), true);
  });
}

/** Records a scene in a fresh tab and saves it as a looping GIF. */
async function animate(browser, mode, file, scene) {
  const { out: dir, ctx: ctxOpts } = MODES[mode];
  const phone = mode === 'phone';
  const vdir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'tut-video-'));
  const { width, height } = ctxOpts.viewport;
  const ctx = await browser.newContext({ ...ctxOpts, recordVideo: { dir: vdir, size: { width, height } } }); // videos are recorded at 1×
  const t0 = Date.now();
  const page = await newUser(ctx, 'Alex Morgan', '#1c7ed6');
  await page.addInitScript(addPointer, phone);
  await page.goto(URL);
  await page.waitForSelector('.card');
  if (phone) {
    await page.click('.react-flow__controls-fitview');
  }
  await page.waitForTimeout(900);
  const start = (Date.now() - t0) / 1000;
  // the pointer, moved smoothly from wherever it is
  let pos = { x: width / 2, y: height * 0.75 };
  await page.mouse.move(pos.x, pos.y);
  const go = async (x, y, steps = 18) => {
    await page.mouse.move(x, y, { steps });
    pos = { x, y };
  };
  const centre = async (loc, dx = 0, dy = 0) => {
    const b = await loc.boundingBox();
    return { x: b.x + b.width / 2 + dx, y: b.y + b.height / 2 + dy };
  };
  const tap = async (loc) => {
    // below the fold (a phone): scroll it into view first, as a person would
    if (!(await loc.evaluate((e) => { const r = e.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; }))) {
      await loc.evaluate((e) => e.scrollIntoView({ behavior: 'smooth', block: 'center' }));
      await page.waitForTimeout(900);
    }
    const c = await centre(loc);
    await go(c.x, c.y);
    await page.waitForTimeout(250);
    await page.mouse.down();
    await page.waitForTimeout(120);
    await page.mouse.up();
  };
  await scene({ page, phone, go, centre, tap, pos: () => pos });
  await page.waitForTimeout(1800);
  const video = page.video();
  await ctx.close();
  const src = await video.path();
  const w = phone ? width : 960;
  execSync(
    `ffmpeg -loglevel error -y -ss ${start.toFixed(2)} -i "${src}" -vf "fps=12,scale=${w}:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle" -loop 0 "${path.join(dir, file)}"`,
  );
  fs.rmSync(vdir, { recursive: true, force: true });
  console.log('  ✓', file);
}

/** Connect people: hover a card to see its dots, drag one to another card, say how they're related. */
async function connectScene({ page, phone, go, centre, tap }) {
  if (phone) {
    // on a phone: open the card, "+ Add relationship", choose the person and how they're related
    await tap(page.locator('.react-flow__node', { hasText: 'Lily' }).first());
    await page.waitForSelector('.panel');
    await page.waitForTimeout(700);
    const add = page.locator('.panel button.add:has-text("Add relationship")');
    await add.evaluate((e) => e.scrollIntoView({ behavior: 'smooth', block: 'center' }));
    await page.waitForTimeout(1200);
    await tap(add);
  } else {
    const ruth = page.locator('.react-flow__node', { hasText: 'Ruth' }).first();
    const c = await centre(ruth);
    await go(c.x, c.y, 30); // hovering shows the card's dots
    await page.waitForTimeout(1100);
    const from = await centre(ruth.locator('.react-flow__handle[data-handleid="right"]'));
    await go(from.x, from.y, 12);
    await page.waitForTimeout(500);
    await page.mouse.down();
    await page.waitForTimeout(200);
    const to = await centre(page.locator('.react-flow__node', { hasText: 'Lily' }).first().locator('.react-flow__handle[data-handleid="left"]'));
    await go(to.x, to.y, 45);
    await page.waitForTimeout(300);
    await page.mouse.up();
  }
  await page.waitForSelector('.modal');
  await page.waitForTimeout(900);
  if (phone) {
    await page.locator('.modal select').first().selectOption({ label: 'Ruth Carter' });
    await page.waitForTimeout(700);
  }
  await tap(page.locator('.modal .radio-list label', { hasText: 'Unmarried couple' }).first());
  await page.waitForTimeout(900);
  await tap(page.locator('.modal .modal-actions button.primary'));
  await page.waitForTimeout(phone ? 1500 : 1200);
}

/** Arrange the tree: drag a card somewhere else (its lines follow), then drag a part of a line. */
async function arrangeScene({ page, phone, go, centre }) {
  const card = page.locator('.react-flow__node', { hasText: 'Lily' }).first();
  const c = await centre(card.locator('.card-body'));
  await go(c.x, c.y, 30);
  await page.waitForTimeout(500);
  await page.mouse.down();
  // (away from the screen's edge, which would scroll the board along)
  await go(phone ? c.x - 70 : c.x + 90, c.y - 40, 40);
  await page.waitForTimeout(150);
  await page.mouse.up();
  await page.waitForTimeout(1000);
  // a horizontal part of a line: drag it down
  const seg = await page.evaluate(() => {
    const r = [...document.querySelectorAll('.seg-handle.seg-y')]
      .map((e) => e.getBoundingClientRect())
      .filter((r) => r.left >= 0 && r.right <= innerWidth && r.top > 140 && r.bottom < innerHeight - 60)
      .sort((a, b) => b.width - a.width)[0];
    return r && { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  if (!seg) return;
  await go(seg.x, seg.y, 30);
  await page.waitForTimeout(600);
  await page.mouse.down();
  await go(seg.x, seg.y + 45, 30);
  await page.waitForTimeout(150);
  await page.mouse.up();
  await page.waitForTimeout(900);
}

/** Snap into line: show the button, pull a card out of its row, then bring it back near: it lines up again. */
async function snapScene({ page, phone, go, centre, tap }) {
  // snapping is on unless turned off: point at its button first
  const btn = await centre(page.locator('.snap-toggle'));
  await go(btn.x, btn.y, 30);
  await page.waitForTimeout(1000);
  const card = page.locator('.react-flow__node', { hasText: 'Thomas' }).first();
  const c = await centre(card.locator('.card-body'));
  await go(c.x, c.y, 30);
  await page.waitForTimeout(400);
  await page.mouse.down();
  const far = phone ? 45 : 90;
  await go(c.x + 10, c.y + far, 30); // out of line
  await page.waitForTimeout(500);
  await go(c.x + 20, c.y + (phone ? 8 : 16), 30); // close to the row again: it snaps, with a guide line
  await page.waitForTimeout(1300);
  await page.mouse.up();
  await page.waitForTimeout(900);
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
