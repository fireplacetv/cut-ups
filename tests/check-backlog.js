// Checks the format of docs/BACKLOG.md so /next-task, the implementer and the reviewer can
// rely on it. Run from anywhere: node tests/check-backlog.js [path/to/BACKLOG.md]
// Exits non-zero and lists every problem if the file is malformed.

import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const STATUSES = ['open', 'blocked'];

const NEXT_ID = /^\*\*Next id: B-(\d{3,})\.\*\*/;
const ITEM_HEADING = /^### (B-(\d{3,})) · \S/;

// Returns a list of problems; an empty list means the backlog is well formed.
export function checkBacklog(text) {
  const lines = text.split('\n');
  const problems = [];

  const nextIdLines = lines.filter((line) => NEXT_ID.test(line));
  let nextId = null;
  if (nextIdLines.length !== 1) {
    problems.push(`expected exactly one "**Next id: B-NNN.**" line, found ${nextIdLines.length}`);
  } else {
    nextId = Number(nextIdLines[0].match(NEXT_ID)[1]);
  }

  const items = [];
  let current = null;
  for (const [index, line] of lines.entries()) {
    if (line.startsWith('## ')) {
      current = null;
      continue;
    }
    if (line.startsWith('### ')) {
      const match = line.match(ITEM_HEADING);
      if (!match) {
        problems.push(`line ${index + 1}: heading is not "### B-NNN · Title": ${line}`);
        current = null;
        continue;
      }
      current = { id: match[1], number: Number(match[2]), line: index + 1, body: [] };
      items.push(current);
      continue;
    }
    if (current) current.body.push(line);
  }

  const seen = new Map();
  for (const item of items) {
    if (seen.has(item.id)) {
      problems.push(`${item.id} is used twice (lines ${seen.get(item.id)} and ${item.line})`);
    }
    seen.set(item.id, item.line);

    if (nextId !== null && item.number >= nextId) {
      problems.push(`${item.id} is not below the Next id (B-${String(nextId).padStart(3, '0')}); bump the Next id line`);
    }

    const body = item.body.join('\n');
    const status = body.match(/^- \*\*Status:\*\* (.+)$/m);
    if (!status) {
      problems.push(`${item.id} has no "- **Status:**" line`);
    } else if (!STATUSES.includes(status[1].trim())) {
      problems.push(`${item.id} has status "${status[1].trim()}"; allowed: ${STATUSES.join(', ')}`);
    }
    if (!/^- \*\*Where:\*\* \S/m.test(body)) {
      problems.push(`${item.id} has no "- **Where:**" line`);
    }
    if (!/^- \*\*Acceptance check:\*\* \S/m.test(body)) {
      problems.push(`${item.id} has no "- **Acceptance check:**" line`);
    }
    if (status && status[1].trim() === 'blocked' && !/^- \*\*Blocked:\*\* \S/m.test(body)) {
      problems.push(`${item.id} is blocked but has no "- **Blocked:**" line saying why`);
    }
  }

  return problems;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const here = dirname(fileURLToPath(import.meta.url));
  const path = process.argv[2] ?? join(here, '..', 'docs', 'BACKLOG.md');
  const problems = checkBacklog(readFileSync(path, 'utf8'));
  if (problems.length > 0) {
    console.error(`❌ ${path} has ${problems.length} problem(s):`);
    for (const problem of problems) console.error(`   - ${problem}`);
    process.exit(1);
  }
  console.log(`✅ ${path} is well formed`);
}
