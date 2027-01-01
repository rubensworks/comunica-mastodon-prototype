#!/usr/bin/env node
import { Cli } from '../lib/Cli';

Cli.run(process.argv.slice(2), {
  stdout: text => process.stdout.write(text),
  stderr: text => process.stderr.write(text),
}).then((code) => {
  process.exitCode = code;
}).catch((error: unknown) => {
  process.stderr.write(`${(<Error> error).stack}\n`);
  process.exitCode = 1;
});
