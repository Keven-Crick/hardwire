// The printed case in Node.js, without a page: node enclosure_cli.mjs JOB.json. wiring.py writes that file and starts this.
//
// JOB: { plan, bench, files: { base, lid, more: { name: path, ... } }, out: where the .3mf or .stl file goes, report: where the answer goes }. What they are is in enclosure_job.js
import { readFileSync, writeFileSync } from 'node:fs';
import { caseFor } from './enclosure_job.js';

const { plan, bench, files, out, report } = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const read = (path) => path && new Uint8Array(readFileSync(path)).buffer;
const { file, about } = caseFor({ plan, bench, base: read(files.base), lid: read(files.lid), more: Object.fromEntries(Object.entries(files.more ?? {}).map(([name, path]) => [name, read(path)])), format: out.endsWith('.stl') ? 'stl' : '3mf' });
writeFileSync(out, file);
writeFileSync(report, JSON.stringify(about));
