/**
 * Puts a stand-in `copilot` on PATH. New sessions run Claude Code when only that
 * is installed, and these tests are about Copilot sessions on any computer.
 * Import it before the app's modules.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-space-copilot-bin-'));
fs.writeFileSync(path.join(bin, process.platform === 'win32' ? 'copilot.cmd' : 'copilot'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
process.env.PATH = `${bin}${path.delimiter}${process.env.PATH ?? ''}`;
process.on('exit', () => fs.rmSync(bin, { recursive: true, force: true }));
