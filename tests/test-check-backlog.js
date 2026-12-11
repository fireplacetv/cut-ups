import { checkBacklog } from './check-backlog.js';

const item = (id, fields) => `### ${id} · Title\n${fields}\n`;
const OPEN = '- **Status:** open\n- **Where:** `src/cutup.js`\n- **Acceptance check:** It works.';
const backlog = (nextId, ...items) => `# Backlog\n\n**Next id: ${nextId}.** Bump it.\n\n## Open\n\n${items.join('\n')}`;

const testCases = [
  {
    name: 'well-formed backlog has no problems',
    text: backlog('B-003', item('B-001', OPEN), item('B-002', OPEN)),
    expect: [],
  },
  {
    name: 'missing Next id line',
    text: '# Backlog\n\n## Open\n\n' + item('B-001', OPEN),
    expect: ['exactly one "**Next id'],
  },
  {
    name: 'duplicate id',
    text: backlog('B-003', item('B-001', OPEN), item('B-001', OPEN)),
    expect: ['B-001 is used twice'],
  },
  {
    name: 'id at or above Next id',
    text: backlog('B-002', item('B-001', OPEN), item('B-002', OPEN)),
    expect: ['B-002 is not below the Next id'],
  },
  {
    name: 'unknown status',
    text: backlog('B-002', item('B-001', OPEN.replace('open', 'done (verify)'))),
    expect: ['has status "done (verify)"'],
  },
  {
    name: 'missing acceptance check and where',
    text: backlog('B-002', item('B-001', '- **Status:** open')),
    expect: ['no "- **Where:**"', 'no "- **Acceptance check:**"'],
  },
  {
    name: 'blocked item needs a reason',
    text: backlog('B-002', item('B-001', OPEN.replace('open', 'blocked'))),
    expect: ['blocked but has no "- **Blocked:**"'],
  },
  {
    name: 'blocked item with a reason is fine',
    text: backlog('B-002', item('B-001', OPEN.replace('open', 'blocked') + '\n- **Blocked:** waiting on B-000.')),
    expect: [],
  },
  {
    name: 'malformed heading',
    text: backlog('B-002', '### B1 - Title\n' + OPEN),
    expect: ['is not "### B-NNN · Title"'],
  },
];

let failed = 0;
for (const { name, text, expect } of testCases) {
  const problems = checkBacklog(text);
  const ok = expect.length === 0
    ? problems.length === 0
    : problems.length === expect.length && expect.every((fragment) => problems.some((p) => p.includes(fragment)));
  if (ok) {
    console.log(`✓ PASS: ${name}`);
  } else {
    failed++;
    console.log(`✗ FAIL: ${name}\n   expected: ${JSON.stringify(expect)}\n   got:      ${JSON.stringify(problems)}`);
  }
}

console.log(`\n${testCases.length - failed}/${testCases.length} backlog-check tests passed`);
if (failed > 0) process.exit(1);
