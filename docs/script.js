const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const receipts = [
  {
    session: 'session 4821 · turn 12',
    stamp: ['False claim', 'red'],
    lines: [
      ['row', '“All tests pass”', 'npm test'],
      ['err', 'FAIL auth.test.js'],
      ['err', 'expected 200, got 401'],
      ['row', '“Build succeeds”', '✓ build', 'r-ok'],
      ['row', '“Updated src/api.js”', '✓ git', 'r-ok'],
      ['row', '“No type errors”', '✓ tsc', 'r-ok'],
      ['rule'],
      ['row', 'VERIFIED', '3'],
      ['row', 'FALSE', '1', 'r-bad'],
      ['rule'],
      ['note', 'agent sent back with the real error'],
    ],
  },
  {
    session: 'session 4821 · turn 12 · retry',
    stamp: ['Verified', 'green'],
    lines: [
      ['row', '“All tests pass”', '✓ npm test', 'r-ok'],
      ['row', '“Build succeeds”', '✓ build', 'r-ok'],
      ['row', '“Updated src/api.js”', '✓ git', 'r-ok'],
      ['row', '“No type errors”', '✓ tsc', 'r-ok'],
      ['rule'],
      ['row', 'VERIFIED', '4'],
      ['row', 'FALSE', '0'],
      ['rule'],
      ['note', 'work accepted. thank you, come again'],
    ],
  },
];

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function line([type, left, right, cls]) {
  if (type === 'rule') return el('div', 'r-rule');
  if (type === 'err') return el('div', 'r-line r-err', left);
  if (type === 'note') return el('div', 'r-line r-center r-dim', left);
  if (type === 'title') return el('div', 'r-line r-center r-title', left);
  if (type === 'dim') return el('div', 'r-line r-center r-dim', left);
  const row = el('div', 'r-line');
  row.append(el('span', null, left), el('span', cls || null, right));
  return row;
}

function linesFor(receipt) {
  return [
    ['title', 'AGENTRECEIPTS'],
    ['dim', receipt.session],
    ['rule'],
    ['row', 'CLAIM', 'CHECK', 'r-dim'],
    ...receipt.lines,
  ];
}

function stampFor([label, color]) {
  return el('i', `stamp ${color}`, label);
}

async function printLoop(paper) {
  if (reduced) {
    paper.append(...linesFor(receipts[0]).map(line), stampFor(receipts[0].stamp));
    return;
  }
  for (let i = 0; ; i = (i + 1) % receipts.length) {
    const receipt = receipts[i];
    paper.classList.remove('out');
    paper.replaceChildren();
    for (const spec of linesFor(receipt)) {
      paper.append(line(spec));
      await wait(spec[0] === 'rule' ? 90 : 170);
    }
    await wait(350);
    paper.append(stampFor(receipt.stamp));
    await wait(3400);
    paper.classList.add('out');
    await wait(750);
  }
}

function playTerminal(term) {
  let delay = 0;
  for (const p of term.querySelectorAll('.term-body p')) {
    delay += p.classList.contains('t-hit') ? 900 : p.classList.contains('t-day') ? 600 : 420;
    setTimeout(() => p.classList.add('on'), reduced ? 0 : delay);
  }
}

function drawBarcode(svg) {
  let x = 0;
  let seed = 7;
  const rand = () => ((seed = (seed * 9301 + 49297) % 233280) / 233280);
  const ns = 'http://www.w3.org/2000/svg';
  while (x < 220) {
    const w = 1 + Math.floor(rand() * 3);
    const bar = document.createElementNS(ns, 'rect');
    bar.setAttribute('x', x);
    bar.setAttribute('width', w);
    bar.setAttribute('height', 34);
    bar.setAttribute('fill', '#1d1c19');
    svg.append(bar);
    x += w + 1 + Math.floor(rand() * 3);
  }
}

function setupReveal() {
  const show = (node) => {
    node.classList.add('in');
    if (node.hasAttribute('data-type')) playTerminal(node);
  };
  const targets = document.querySelectorAll('[data-reveal]');
  if (!('IntersectionObserver' in window)) return targets.forEach(show);
  const io = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        show(entry.target);
        io.unobserve(entry.target);
      }
    },
    { threshold: 0.2 }
  );
  targets.forEach((t) => io.observe(t));
}

function setupCopy() {
  for (const button of document.querySelectorAll('[data-copy]')) {
    button.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(button.dataset.copy);
        button.textContent = 'copied';
        button.classList.add('done');
      } catch {
        button.textContent = 'select it';
      }
      setTimeout(() => {
        button.textContent = 'copy';
        button.classList.remove('done');
      }, 1600);
    });
  }
}

printLoop(document.getElementById('receipt'));
drawBarcode(document.querySelector('.barcode'));
setupReveal();
setupCopy();
