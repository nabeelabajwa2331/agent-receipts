const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
const wait = (ms) => new Promise((r) => setTimeout(r, reduced ? 0 : ms));
const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];

const claims = [
  {
    say: 'All tests pass ✅',
    cmd: 'npm test',
    result: 'false',
    out: [['bad', '✗ FAIL auth.test.js'], ['bad', '  expected 200, got 401'], ['muted', '→ agent sent back with the real error']],
    verdict: ['❌', 'Caught!'],
  },
  {
    say: 'The build succeeds 🚀',
    cmd: 'npm run build',
    result: 'true',
    out: [['ok', '✓ built in 2.1s'], ['muted', '→ receipt issued 🧾']],
    verdict: ['✅', 'Verified'],
  },
  {
    say: 'I updated src/api.js ✍️',
    cmd: 'git status -- src/api.js',
    result: 'false',
    out: [['bad', '✗ no changes to src/api.js'], ['muted', '→ agent sent back to actually do it']],
    verdict: ['❌', 'Caught!'],
  },
  {
    say: 'No type errors 🧠',
    cmd: 'tsc --noEmit',
    result: 'true',
    out: [['ok', '✓ 0 errors'], ['muted', '→ receipt issued 🧾']],
    verdict: ['✅', 'Verified'],
  },
  {
    say: '$ npm install dotenv 📦',
    cmd: 'check mistake memory',
    result: 'repeat',
    out: [['bad', '✗ you said “use pnpm instead of npm”'], ['muted', '→ agent told to undo it and use pnpm']],
    verdict: ['🔁', 'Repeat!'],
  },
];

const stage = $('#stage');
const claimEl = $('#claim');
const consoleEl = $('#console');
const chips = $$('.chip');
let run = 0;

function line(cls, text) {
  const div = document.createElement('div');
  div.className = cls;
  div.textContent = text;
  return div;
}

async function typeText(el, text, id) {
  if (reduced) return (el.textContent = text);
  el.textContent = '';
  for (const ch of text) {
    if (id !== run) return;
    el.textContent += ch;
    await wait(32);
  }
}

async function play(index) {
  const id = ++run;
  const c = claims[index];
  chips.forEach((chip, i) => chip.classList.toggle('active', i === index));

  stage.dataset.state = 'claim';
  consoleEl.replaceChildren(line('muted', '$ waiting for a claim…'));
  await typeText(claimEl, c.say, id);
  if (id !== run) return;
  await wait(400);
  if (id !== run) return;

  stage.dataset.state = 'scan';
  consoleEl.replaceChildren(line('', `$ ${c.cmd}`), line('muted', 'running… 🔍'));
  await wait(1300);
  if (id !== run) return;

  $('#verdict-emoji').textContent = c.verdict[0];
  $('#verdict-text').textContent = c.verdict[1];
  stage.dataset.state = c.result;
  consoleEl.replaceChildren(line('', `$ ${c.cmd}`), ...c.out.map(([cls, t]) => line(cls, t)));
  if (c.result === 'true') burst($('.recy-bot'), ['✅', '🧾', '✨', '🎉']);
  await wait(3200);
  if (id !== run) return;
  play((index + 1) % claims.length);
}

chips.forEach((chip) => chip.addEventListener('click', () => play(Number(chip.dataset.claim))));

function burst(target, emojis) {
  if (reduced) return;
  const box = target.getBoundingClientRect();
  for (let i = 0; i < 14; i++) {
    const s = document.createElement('span');
    s.className = 'confetti';
    s.textContent = emojis[i % emojis.length];
    s.style.left = `${box.left + box.width / 2}px`;
    s.style.top = `${box.top + box.height / 3}px`;
    const angle = (Math.PI * 2 * i) / 14;
    const dist = 80 + Math.random() * 90;
    s.style.setProperty('--dx', `${Math.cos(angle) * dist}px`);
    s.style.setProperty('--dy', `${Math.sin(angle) * dist - 40}px`);
    s.style.setProperty('--r', `${Math.random() * 360 - 180}deg`);
    document.body.append(s);
    setTimeout(() => s.remove(), 950);
  }
}

const lookers = $$('.recy-bot svg, .brand-bot, .cta-bot');

function look(x, y) {
  for (const svg of lookers) {
    const b = svg.getBoundingClientRect();
    const dx = x - (b.left + b.width / 2);
    const dy = y - (b.top + b.height * 0.45);
    const len = Math.hypot(dx, dy) || 1;
    const reach = Math.min(6, len / 30);
    svg.style.setProperty('--px', `${(dx / len) * reach}px`);
    svg.style.setProperty('--py', `${(dy / len) * reach}px`);
  }
}

addEventListener('pointermove', (e) => look(e.clientX, e.clientY), { passive: true });
if (!matchMedia('(hover: hover)').matches && !reduced) {
  setInterval(() => look(Math.random() * innerWidth, Math.random() * innerHeight), 1800);
}

const chatScript = [
  ['day', '', 'monday 09:14'],
  ['you', 'you', 'use pnpm instead of npm'],
  ['ok', 'recy', '🧠 got it. remembered #1, will flag npm'],
  ['day', '', 'thursday 16:52'],
  ['you', 'you', 'add the dotenv package'],
  ['bot', 'agent', '$ npm install dotenv'],
  ['recy', 'recy', '🔁 you were told “use pnpm instead of npm”. undo that.'],
  ['bot', 'agent', '😅 sorry! $ pnpm add dotenv'],
  ['ok', 'recy', '✅ fixed. receipt issued 🧾'],
];

function msg([cls, who, text]) {
  const div = document.createElement('div');
  div.className = `msg ${cls}`;
  if (who) div.append(Object.assign(document.createElement('small'), { textContent: who }));
  div.append(document.createTextNode(text));
  return div;
}

async function chatLoop(chat) {
  if (reduced) return chat.append(...chatScript.map(msg));
  for (;;) {
    chat.replaceChildren();
    for (const m of chatScript) {
      chat.append(msg(m));
      await wait(m[0] === 'day' ? 700 : 1300);
    }
    await wait(3500);
  }
}

$$('.tile').forEach((tile) => {
  tile.tabIndex = 0;
  tile.addEventListener('pointermove', (e) => {
    const b = tile.getBoundingClientRect();
    tile.style.setProperty('--mx', `${((e.clientX - b.left) / b.width) * 100}%`);
    tile.style.setProperty('--my', `${((e.clientY - b.top) / b.height) * 100}%`);
  });
});

$$('[data-copy]').forEach((button) => {
  button.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(button.dataset.copy);
      button.textContent = 'Copied ✓';
      button.classList.add('done');
      burst(button, ['🧾', '✅', '🤖']);
    } catch {
      button.textContent = 'Select it';
    }
    setTimeout(() => {
      button.textContent = 'Copy';
      button.classList.remove('done');
    }, 1600);
  });
});

play(0);
chatLoop($('#chat'));
