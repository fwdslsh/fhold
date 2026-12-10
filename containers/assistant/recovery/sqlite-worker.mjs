import { Database } from 'bun:sqlite';
import * as fs from 'node:fs';

// This process never initializes a missing source or marks a live WAL database
// immutable. VACUUM INTO is a SQLite-native standalone transaction snapshot.
// Unlike lib history.ts, it needs no cold-copy SHM guard: it reads the live
// native database in place, as the same user as its writer. A read-only open
// may create the -shm coordination file beside a WAL database without sidecars;
// that is what any native reader does, and capture never stores -wal/-shm
// sidecars as members. history.ts reads offline files that must stay unchanged.
const [operation, source, destination, maxBytesText] = process.argv.slice(2);
const maxBytes = Number(maxBytesText);
if (
	!['capture', 'verify'].includes(operation) ||
	!source ||
	!Number.isSafeInteger(maxBytes) ||
	maxBytes < 1
)
	throw new Error('invalid SQLite worker arguments');
const sourceStat = fs.lstatSync(source);
if (!sourceStat.isFile() || sourceStat.isSymbolicLink() || sourceStat.size > maxBytes)
	throw new Error('SQLite source rejected');
const database = new Database(source, { readonly: true, strict: true });
try {
	database.exec('PRAGMA busy_timeout = 1000');
	if (operation === 'capture') {
		if (!destination || fs.existsSync(destination)) throw new Error('SQLite output must be new');
		database.exec(`VACUUM INTO '${destination.replaceAll("'", "''")}'`);
	}
	const check = operation === 'capture' ? new Database(destination, { readonly: true }) : database;
	try {
		if (
			check
				.query('PRAGMA integrity_check')
				.all()
				.some((row) => Object.values(row)[0] !== 'ok')
		)
			throw new Error('SQLite integrity failed');
		if (fs.statSync(operation === 'capture' ? destination : source).size > maxBytes)
			throw new Error('SQLite output exceeds limit');
	} finally {
		if (check !== database) check.close();
	}
} finally {
	database.close();
}
