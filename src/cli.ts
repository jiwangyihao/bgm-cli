#!/usr/bin/env bun
// SPDX-License-Identifier: MPL-2.0
import { version } from '../package.json';
import { HELP, parseArgs } from './args.ts';
import { createApi, loadConfig, runAuth } from './auth.ts';
import { runCatalog } from './catalog.ts';
import { runCollections } from './collections.ts';
import { terminalText } from './core.ts';
import { runProgress } from './progress.ts';

const argv = Bun.argv.slice(2);
let exitCode = 2;
try {
  const args = parseArgs(argv);
  if (args.command === 'help') console.log(HELP);
  else if (args.command === 'version') console.log(version);
  else {
    exitCode = 1;
    const config = await loadConfig();
    const context = { config, api: createApi(config) };
    const run = args.command === 'watching' || args.command === 'list' ? runCollections
      : args.command === 'episodes' || args.command === 'mark' ? runProgress
      : args.command === 'me' || args.command.startsWith('auth ') ? runAuth : runCatalog;
    const result = await run(args, context);
    console.log(args.json ? JSON.stringify(result.data) : terminalText(result.text()));
  }
} catch (error) {
  const message = terminalText(error instanceof Error ? error.message : '命令执行失败');
  console.error(argv.includes('--json') ? JSON.stringify({ error: message }) : `bgm: ${message}`);
  process.exitCode = exitCode;
}
