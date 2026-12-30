import { expect, test } from 'bun:test';
import { auditFailures } from './audit';

const clean = { fixes: [], blocked: [], unaudited: [], manifestUnavailable: [] };
const tar = { name: 'tar', from: '7.5.24', to: '8.0.2' };

test('the audit blocks only on fixes we can adopt or packages it could not check', () => {
	expect(auditFailures(clean)).toEqual([]);
	expect(auditFailures({ ...clean, blocked: [{ ...tar, latestFixes: false }] })).toEqual([]);
	expect(auditFailures({ ...clean, blocked: [{ ...tar, latestFixes: true }] })).toHaveLength(1);
	expect(auditFailures({ ...clean, fixes: [tar] })).toEqual(['tar 7.5.24 can be updated to 8.0.2']);
	expect(auditFailures({ ...clean, unaudited: ['tar'] })).toHaveLength(1);
	expect(auditFailures({ ...clean, manifestUnavailable: ['tar'] })).toHaveLength(1);
});
