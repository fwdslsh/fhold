import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFholdState, customComposeFile, mergeEnvContent, stackEnvFile, writeFileAtomic } from './foundation.js';
import { withStackLock } from './lock.js';
import { applyHomeSeed, MANAGED_FILES, preflightHomeSeed, readSeedFile } from './seed.js';
import { readStackConfig, stackConfigEnv, type StackConfig } from './stack-config.js';
import { ensureRuntime, requireInstall } from './state.js';
import { buildComposeArgs, composeConfigJson, composePs, ensureDockerReady, parseComposePsRows, runComposeStreaming, runDocker } from './docker.js';
import { buildComposeOptions } from './compose.js';
import { activateComposeCommand, assertRecoveryImage } from './activation.js';
import { FH_RELEASE_VERSION, FH_IMAGE_VERSIONS } from './release.js';
import { compareVersions, parseSemver } from './release-version.mjs';
import { parseStackConfig, writeStackConfig } from './stack-config.js';
import { assertSafePortablePath, nativePreferencesFile } from './provider-files.js';
import { clearRestartRequired, requireRestart } from './restart-status.js';
import { readInstallation, writeInstallation } from './instance-backup.js';

const imageComponents = { assistant: 'assistant', guardian: 'guardian', discord: 'portal', slack: 'portal' } as const;

function managedUpdateConfig(state: ReturnType<typeof createFholdState>, current: StackConfig) {
	const managedImages = existsSync(join(state.homeDir, 'state', 'installation.json'))
		? readInstallation(state.homeDir).managedImages
		: {};
	const config = structuredClone(current);
	for (const component of ['assistant', 'guardian', 'portal'] as const)
		if (config.deployment.images[component] === managedImages[component])
			config.deployment.images[component] = FH_IMAGE_VERSIONS[component];
	return { config, managedImages };
}

function stageUpdateCompose(state: ReturnType<typeof createFholdState>, config: StackConfig, staging: string) {
	const candidateCompose = join(staging, 'stack.compose.yml');
	const candidateEnv = join(staging, 'stack.env');
	writeFileAtomic(candidateCompose, readSeedFile('system/stack/stack.compose.yml'));
	const fhone = config.assistant.fhonePort ? [join(staging, 'fhone.compose.yml')] : [];
	for (const file of fhone) writeFileAtomic(file, readSeedFile('system/stack/fhone.compose.yml'));
	writeFileAtomic(candidateEnv, mergeEnvContent(readFileSync(stackEnvFile(state.homeDir), 'utf8'), {
		...stackConfigEnv(config),
		FH_OPENCODE_PREFERENCES_FILE: nativePreferencesFile(state.homeDir)
	}));
	return {
		...buildComposeOptions(state),
		files: [candidateCompose, ...fhone, ...(existsSync(customComposeFile(state.homeDir)) ? [customComposeFile(state.homeDir)] : [])],
		envFiles: [candidateEnv]
	};
}

/** Compare active services to the same resolved Compose image plan used by updateHome. */
export async function observeManagedImageUpdates(
	state: ReturnType<typeof createFholdState>,
	current: StackConfig,
	services: ReadonlyArray<{ name: string; image?: string }>
): Promise<Map<string, { reference: string; source: string }>> {
	const candidates = new Map<string, { reference: string; source: string }>();
	const { config } = managedUpdateConfig(state, current);
	const pending = services.filter(({ name, image }) => {
		const component = imageComponents[name as keyof typeof imageComponents];
		if (!component || !image) return false;
		const tag = current.deployment.images[component];
		const target = config.deployment.images[component];
		return parseSemver(tag) && parseSemver(target) && compareVersions(target, tag) > 0;
	});
	if (!pending.length) return candidates;
	const staging = mkdtempSync(join(tmpdir(), 'fhold-update-preview-'));
	try {
		const compose = stageUpdateCompose(state, config, staging);
		const resolved = await composeConfigJson(compose);
		if (!resolved.ok) return candidates;
		const definitions = (resolved.config as { services?: Record<string, { image?: unknown; profiles?: string[] }> }).services;
		for (const service of pending) {
			const definition = definitions?.[service.name];
			if (!definition || (definition.profiles && !definition.profiles.some((profile) => compose.profiles?.includes(profile)))) continue;
			const component = imageComponents[service.name as keyof typeof imageComponents];
			const reference = definition.image;
			if (typeof reference === 'string' && reference.endsWith(`:${config.deployment.images[component]}`) && reference !== service.image)
				candidates.set(service.name, { reference, source: 'bundled release' });
		}
		return candidates;
	} finally {
		rmSync(staging, { recursive: true, force: true });
	}
}

/** Ordinary managed-file update, not native-data rollback or a migration engine. */
export async function updateHome(options: { homeDir?: string; start: boolean; pull?: boolean }): Promise<{ receipt: string; activated: boolean }> {
	const state = createFholdState(options.homeDir);
	requireInstall(state.homeDir);
	return withStackLock(state.dataDir, async (lock) => {
		let staging: string | undefined;
		let receipt: string | undefined;
		let phase = 'preflight';
		let evidence: Record<string, unknown> = {};
		const selectedImages: { service: string; imageReference: string; imageId: string }[] = [];
		const record = () => {
			if (receipt) writeFileAtomic(receipt, `${JSON.stringify({ ...evidence, phase, recordedAt: new Date().toISOString() }, null, 2)}\n`, 0o600);
		};
		try {
			const read = readStackConfig(state.homeDir);
			if (!read.ok) throw new Error(read.error);
			const localImages = read.config.deployment.imageNamespace === 'fhold';
			if (localImages && options.pull === true) throw new Error('This installation uses locally built images. Build the reviewed images locally; --pull is unavailable for this namespace.');
			const shouldPull = options.pull ?? !localImages;
				for (const path of ['state/stack.env', 'state/installation.json', 'state/update-receipts']) assertSafePortablePath(state.homeDir, path, true);
			const { config: candidateConfig, managedImages } = managedUpdateConfig(state, read.config);
			const parsedCandidate = parseStackConfig(candidateConfig);
			if (!parsedCandidate.ok) throw new Error(parsedCandidate.error);
			preflightHomeSeed(state.homeDir);
			staging = mkdtempSync(join(tmpdir(), 'fhold-update-candidate-'));
			const candidate = stageUpdateCompose(state, candidateConfig, staging);
			// Compose config is a local CLI operation and does not contact the daemon.
			const resolved = await composeConfigJson(candidate);
			if (!resolved.ok) throw new Error(`Candidate Compose configuration failed: ${resolved.stderr}`);
			if (options.start) {
				const docker = await ensureDockerReady();
				if (!docker.ok) throw new Error(docker.message);
				if (shouldPull) await runComposeStreaming([...buildComposeArgs(candidate), 'pull'], { envFiles: candidate.envFiles });
				const services = (resolved.config as { services?: Record<string, { image?: unknown; profiles?: unknown }> }).services;
				if (!services) throw new Error('Candidate Compose services are missing');
				for (const [service, definition] of Object.entries(services)) {
					// Preflight fhold's managed images, not operator-owned add-ons that
					// Compose can build normally without a pre-existing image reference.
					if (!['assistant', 'guardian', 'discord', 'slack'].includes(service)) continue;
					if (Array.isArray(definition.profiles) && !definition.profiles.some((profile) => candidate.profiles?.includes(String(profile)))) continue;
					if (typeof definition.image !== 'string') throw new Error(`Candidate service image is missing: ${service}`);
					const image = await runDocker(['image', 'inspect', '--format', '{{.Id}}', definition.image]);
					if (!image.ok || !/^sha256:[a-f0-9]{64}$/.test(image.stdout.trim())) throw new Error(`Candidate image identity could not be verified: ${service}`);
					selectedImages.push({ service, imageReference: definition.image, imageId: image.stdout.trim() });
				}
				await assertRecoveryImage(resolved.config);
			}
			const id = `${Date.now()}-${crypto.randomUUID()}`;
			const checkpoint = join(state.homeDir, 'state', 'update-receipts', id);
			receipt = join(checkpoint, 'receipt.json');
			evidence = { product: 'fhold', homeDir: state.homeDir, projectName: candidateConfig.deployment.projectName, targetRelease: FH_RELEASE_VERSION, deployment: candidateConfig.deployment, selectedImages, scope: 'control-plane-only', runningContainersUpgraded: false, nativeDataRollbackAvailable: false };
			phase = 'checkpoint'; record();
			for (const path of [...MANAGED_FILES, 'state/stack.json', 'state/stack.env', 'state/installation.json']) {
				const source = join(state.homeDir, path);
				if (existsSync(source)) writeFileAtomic(join(checkpoint, 'before', path), readFileSync(source), 0o600);
			}
			phase = 'applying-assets'; record();
			requireRestart(state.homeDir);
			const seeded = await applyHomeSeed(state.homeDir, candidateConfig.assistant.edition);
			evidence = { ...evidence, managedAssetWarnings: seeded.warnings };
			writeStackConfig(state.homeDir, candidateConfig);
			phase = 'reconciling'; record();
			ensureRuntime(state);
			if (options.start) {
				phase = 'activating'; record();
				await activateComposeCommand(state, ['up', '-d', '--pull', 'never', '--force-recreate', '--remove-orphans', '--wait'], { lock, keepRestartRequired: true });
				phase = 'verifying-images'; record();
				const ps = await composePs(buildComposeOptions(state));
				const ids = ps.ok ? parseComposePsRows(ps.stdout).filter((row) => row.state === 'running' && row.id).map((row) => row.id) : [];
				if (!ids.length) throw new Error('Running container identities could not be verified');
				const identities = await runDocker(['inspect', '--format', '{{json .}}', ...ids]);
				if (!identities.ok) throw new Error('Running image identities could not be verified');
				const rows = identities.stdout.trim().split(/\r?\n/).map((line) => {
					const value = JSON.parse(line) as { Id?: string; Image?: string; Config?: { Image?: string; Labels?: Record<string, string> } };
					const service = value.Config?.Labels?.['com.docker.compose.service'];
					if (!value.Id || !value.Image || !service || value.Config?.Labels?.['com.docker.compose.project'] !== read.config.deployment.projectName) throw new Error('Container identity does not match the selected project');
					return { service, containerId: value.Id, imageId: value.Image, imageReference: value.Config.Image };
				});
				evidence = { ...evidence, runningImages: rows };
				if (selectedImages.some((selected) => {
					const matches = rows.filter((row) => row.service === selected.service);
					// The content ID identifies the image; tags/aliases need not match its
					// original creation reference, and Compose may have several replicas.
					return matches.length === 0 || matches.some((row) => row.imageId !== selected.imageId);
				})) throw new Error('Running containers do not match the preflight-selected image identities');
				evidence = { ...evidence, runningContainersUpgraded: true, runningImages: rows };
				clearRestartRequired(state.homeDir);
			}
			writeInstallation(state.homeDir, { product: 'fhold', homeDir: state.homeDir, release: FH_RELEASE_VERSION, managedImages: Object.fromEntries(Object.entries(candidateConfig.deployment.images).filter(([component, tag]) => tag === FH_IMAGE_VERSIONS[component as keyof typeof FH_IMAGE_VERSIONS] && Object.hasOwn(managedImages, component))) });
			phase = options.start ? 'completed' : 'files-refreshed-not-activated'; record();
			return { receipt, activated: options.start };
		} catch (error) {
			evidence = { ...evidence, failedPhase: phase, recovery: 'Checkpoint retained. Re-preview/retry explicitly; native databases were not rolled back.' };
			phase = 'failed'; record();
			throw error;
		} finally {
			if (staging) rmSync(staging, { recursive: true, force: true });
		}
	});
}
