import fs from 'node:fs';
import { z } from 'zod';
import { Config, Report } from './types.js';

const base = 'https://json-schema.org/draft/2020-12/schema';
export const schemas = () => ({
  'report.schema.json': { $schema: base, title: 'Open Mayday 0.1 report', ...z.toJSONSchema(Report, { io: 'input' }) },
  'config.schema.json': { $schema: base, title: 'Open Mayday 0.1 relay settings', ...z.toJSONSchema(Config, { io: 'input' }) },
});
if (process.argv[1]?.endsWith('write-schema.js'))
  for (const [name, s] of Object.entries(schemas())) fs.writeFileSync(`schema/${name}`, JSON.stringify(s, null, 2) + '\n');
