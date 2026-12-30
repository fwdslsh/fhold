// Print every advisory, then fail only on high or critical ones in shipped
// packages that we can fix now. Bun decides what a dependent's range allows.
type FixReport = {
	fixes: { name: string; from: string; to: string }[];
	blocked: { name: string; from: string; to: string; latestFixes: boolean }[];
	unaudited: unknown[];
	manifestUnavailable: unknown[];
};

export function auditFailures(report: FixReport): string[] {
	// latestFixes: raising a range in our own package.json is enough.
	const failures = [...report.fixes, ...report.blocked.filter((fix) => fix.latestFixes)].map(
		(fix) => `${fix.name} ${fix.from} can be updated to ${fix.to}`
	);
	if (report.unaudited.length || report.manifestUnavailable.length)
		failures.push('some packages could not be checked');
	return failures;
}

if (import.meta.main) {
	Bun.spawnSync(['bun', 'audit'], { stdout: 'inherit', stderr: 'inherit' });
	const fix = Bun.spawnSync(
		['bun', 'audit', 'fix', '--dry-run', '--prod', '--audit-level=high', '--json'],
		{ stderr: 'inherit' }
	);
	// Its exit status is also nonzero for advisories that have no usable fix.
	// A failed audit prints no JSON, so parsing throws and the check fails.
	const failures = auditFailures(JSON.parse(fix.stdout.toString()));
	for (const failure of failures) console.error(`audit: ${failure}`);
	if (failures.length) process.exit(1);
	console.log('audit: no high or critical advisory in shipped packages has a fix we can adopt yet');
}
