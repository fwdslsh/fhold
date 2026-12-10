import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// The compiled-CLI tests share one shipping build per test run, in either order.
// Outputs are reused only while Bun, every non-ignored repository file and the
// outputs themselves are unchanged since the build this helper recorded.
const repo = join(import.meta.dir, '..');
const cli = join(repo, 'packages/cli');
const record = join(cli, 'dist/.test-build-inputs');
const outputs = [
	'dist/fhold-cli',
	...['x64', 'arm64'].flatMap((arch) => [
		`embedded/fhold-linux-${arch}`,
		`embedded/fhold-linux-${arch}.gz`
	])
].map((path) => join(cli, path));

function inputs(): string {
	const listed = spawnSync(
		'git',
		['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
		{
			cwd: repo,
			encoding: 'utf8'
		}
	);
	if (listed.status !== 0) throw new Error(listed.stderr);
	const hash = createHash('sha256').update(process.execPath).update(Bun.version);
	for (const file of listed.stdout.split('\0').filter(Boolean).sort()) {
		hash.update(`${file}\0`);
		const path = join(repo, file);
		if (statSync(path, { throwIfNoEntry: false })?.isFile()) hash.update(readFileSync(path));
	}
	return hash.digest('hex');
}
const built = () =>
	outputs.map((path) => statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? null).join(',');

export function buildCli(): void {
	const source = inputs();
	const previous = statSync(record, { throwIfNoEntry: false }) ? readFileSync(record, 'utf8') : '';
	if (previous === `${source}\n${built()}`) return;
	const result = spawnSync(process.execPath, ['run', '--cwd', cli, 'build'], { encoding: 'utf8' });
	if (result.error) throw result.error;
	if (result.status !== 0) throw new Error(result.stderr || result.stdout);
	writeFileSync(record, `${source}\n${built()}`);
}
