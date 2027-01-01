export const SEMVER_RE: RegExp;

export interface ReleaseVersion {
	ma: number;
	mi: number;
	pa: number;
	pre: 'alpha' | 'beta' | 'rc' | null;
	serial: number | null;
	month: number | null;
	build: number | null;
}

export function parseSemver(version: string): ReleaseVersion | null;
export function compareVersions(left: string, right: string): number;
export function assertReleaseAdvance(version: string, previous: string): void;
