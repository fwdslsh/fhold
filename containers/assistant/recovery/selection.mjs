import path from 'node:path';

export const containsPath = (parent, child) =>
	parent === '/' || parent === child || child.startsWith(`${parent}/`);
export const overlapsPath = (a, b) => containsPath(a, b) || containsPath(b, a);
export const validPathCharacters = (value) =>
	!value.includes('\\') &&
	[...value].every((character) => character.charCodeAt(0) >= 32 && character.charCodeAt(0) !== 127);

export function canonicalPath(value) {
	return (
		typeof value === 'string' &&
		path.isAbsolute(value) &&
		value !== '/' &&
		path.resolve(value) === value &&
		validPathCharacters(value)
	);
}

/** Shared host/image validation; filesystem and checkpoint authority stay in the engine. */
export function normalizeSelection(value = { version: 1 }) {
	const keys = [
		'version',
		'paths',
		'sqlite',
		'excludePaths',
		'externalMounts',
		'autoExcludeNetworkMounts',
		'recoverMounts'
	];
	if (
		!value ||
		typeof value !== 'object' ||
		Array.isArray(value) ||
		value.version !== 1 ||
		Object.keys(value).some((key) => !keys.includes(key))
	)
		throw new Error('recovery include file requires paths and sqlite arrays');
	const result = { version: 1 };
	for (const key of ['paths', 'sqlite', 'excludePaths', 'externalMounts', 'recoverMounts'])
		result[key] = canonicalList(value[key]);
	if (
		value.autoExcludeNetworkMounts !== undefined &&
		typeof value.autoExcludeNetworkMounts !== 'boolean'
	)
		throw new Error('recovery network mount discovery must be boolean');
	result.autoExcludeNetworkMounts = value.autoExcludeNetworkMounts ?? false;
	result.excludePaths = result.excludePaths.filter(
		(item, index, all) =>
			!all.some((parent, other) => other !== index && containsPath(parent, item))
	);
	if (
		result.recoverMounts.some((item) =>
			[...result.excludePaths, ...result.externalMounts].some((excluded) =>
				overlapsPath(item, excluded)
			)
		)
	)
		throw new Error('recovery mount policies conflict');
	return result;
}

/** A sorted, deduplicated list of canonical absolute paths; absent is empty. */
export function canonicalList(value = []) {
	if (!Array.isArray(value) || value.some((item) => !canonicalPath(item)))
		throw new Error('recovery include paths must be canonical absolute paths');
	return [...new Set(value)].sort();
}

export function boundaryPolicy(selection) {
	return {
		excludePaths: selection.excludePaths,
		externalMounts: selection.externalMounts,
		autoExcludeNetworkMounts: selection.autoExcludeNetworkMounts,
		recoverMounts: selection.recoverMounts
	};
}
