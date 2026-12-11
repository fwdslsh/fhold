import { defineCommand } from 'citty';
import { mutateStack, requireRestart, writeStackConfig } from '@fhold/lib';
import { guardianConfig } from './config.js';
import { runRestartAction } from './lifecycle.js';

function toggle(homeDir: string, enabled: boolean) {
	return defineCommand({
		meta: { name: enabled ? 'enable' : 'disable', description: 'Configure Guardian MCP availability' },
		args: { apply: { type: 'boolean', default: true } },
		async run({ args }) {
			mutateStack(homeDir, (config) => {
				if (!enabled && (config.portals.discord.enabled || config.portals.slack.enabled)) throw new Error('Disable portals before disabling Guardian.');
				config.gateway.enabled = enabled;
				writeStackConfig(homeDir, config);
				requireRestart(homeDir);
			});
			if (args.apply !== false) await runRestartAction(homeDir);
		}
	});
}
export default (homeDir: string) => defineCommand({ meta: { name: 'guardian', description: 'Configure the Guardian MCP connection' }, subCommands: { enable: toggle(homeDir, true), disable: toggle(homeDir, false), configure: guardianConfig(homeDir) } });
