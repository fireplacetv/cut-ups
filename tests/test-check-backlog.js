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
  {
    name: 'dependency listed above is fine',
    text: backlog('B-003', item('B-001', OPEN), item('B-002', OPEN + '\n- **Depends on:** B-001')),
    expect: [],
  },
  {
    name: 'dependency no longer listed (shipped) is fine',
    text: backlog('B-003', item('B-002', OPEN + '\n- **Depends on:** B-001')),
    expect: [],
  },
  {
    name: 'dependency listed below',
    text: backlog('B-003', item('B-002', OPEN + '\n- **Depends on:** B-001'), item('B-001', OPEN)),
    expect: ['B-002 depends on B-001, which is listed below it'],
  },
  {
    name: 'dependency on itself, unassigned id, or not an id',
    text: backlog('B-002', item('B-001', OPEN + '\n- **Depends on:** B-001, B-007, export')),
    expect: ['depends on itself', 'B-007, which has not been assigned', '"export", which is not an id'],
  },
  {
    name: 'plan that exists and is referenced is fine',
    text: backlog('B-002', item('B-001', OPEN + '\n- **Plan:** `docs/plans/undo.md`')),
    options: { fileExists: () => true, planFiles: ['docs/plans/undo.md'] },
    expect: [],
  },
  {
    name: 'plan that does not exist, or has a bad path',
    text: backlog('B-003', item('B-001', OPEN + '\n- **Plan:** docs/plans/undo.md'), item('B-002', OPEN + '\n- **Plan:** notes/undo.txt')),
    options: { fileExists: () => false, planFiles: [] },
    expect: ['plan docs/plans/undo.md does not exist', 'plan "notes/undo.txt" is not a docs/plans'],
  },
  {
    name: 'plan file no item references',
    text: backlog('B-002', item('B-001', OPEN)),
    options: { fileExists: () => true, planFiles: ['docs/plans/old.md'] },
    expect: ['docs/plans/old.md is not referenced'],
  },
];

let failed = 0;
for (const { name, text, options, expect } of testCases) {
  const problems = checkBacklog(text, options);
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
