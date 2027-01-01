// Releases and installed-home compatibility use the same precedence rules.
export const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(alpha|beta|rc)(?:\.([1-9]\d*))?)?$/;

export function parseSemver(version) {
	const match = String(version).match(SEMVER_RE);
	if (!match || match[0] !== version) return null;
	const [ma, mi, pa] = match.slice(1, 4).map(Number);
	const pre = match[4] ?? null;
	const serial = match[5] === undefined ? null : Number(match[5]);
	if (![ma, mi, pa, serial ?? 0].every(Number.isSafeInteger) || (ma === 0 && mi < 4))
		return null;
	if (ma === 0 && mi === 4) {
		// Preserve published 0.4 patch and channel rules for compatibility.
		const month = Math.floor(pa / 100);
		const build = pa % 100;
		if (month < 1 || month > 12 || build < 1 || serial !== null) return null;
		return { ma, mi, pa, pre, serial, month, build };
	}
	if (pre !== null && serial === null) return null;
	return { ma, mi, pa, pre, serial, month: null, build: null };
}

export function compareVersions(left, right) {
	const a = parseSemver(left), b = parseSemver(right);
	if (!a || !b) throw new Error('Invalid fhold release version');
	for (const key of ['ma', 'mi', 'pa']) if (a[key] !== b[key]) return Math.sign(a[key] - b[key]);
	const rank = { alpha: 0, beta: 1, rc: 2, stable: 3 };
	const channelOrder = rank[a.pre ?? 'stable'] - rank[b.pre ?? 'stable'];
	return Math.sign(channelOrder || (a.serial ?? 0) - (b.serial ?? 0));
}

export function assertReleaseAdvance(version, previous) {
	const parsed = parseSemver(version), prior = parseSemver(previous);
	if (!parsed || !prior) throw new Error('Invalid release version');
	const legacy = parsed.month !== null && prior.month !== null;
	if (legacy && parsed.month < prior.month)
		throw new Error('Release month regressed; start a new minor line at year rollover');
	if (compareVersions(version, previous) <= 0) throw new Error('Release collision or precedence regression');
	// In 0.4 only, promotions shared the monthly counter space.
	if (legacy && parsed.pa === prior.pa)
		throw new Error('Monthly release counter must advance across channels');
}
