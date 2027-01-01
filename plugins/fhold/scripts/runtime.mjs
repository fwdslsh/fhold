import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const assistantRuntime = () => process.env.FH_RUNTIME_DIR || '/tmp/fhold-runtime';

export function isManagedOpenCode(root = assistantRuntime()) {
	try {
		return readFileSync(join(root, 'assistant.pid'), 'utf8').trim() === String(process.pid);
	} catch {
		// Native CLI processes can load the same plugins outside Assistant startup.
		return false;
	}
}
