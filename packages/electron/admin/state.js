// Renderer-only state. Secrets remain transient and are never persisted here.
export function createAdminState() {
	return {
		api: null,
		currentConfig: null,
		currentSnapshot: null,
		currentView: 'overview',
		adminSettingsOpen: false,
		appSettingsSnapshot: undefined,
		instancesDirectory: '',
		recentInstances: [],
		snapshotPromise: undefined,
		installationReadiness: undefined,
		setupCheckPromise: undefined,
		providerSummaries: [],
		providersLoaded: false,
		providerInventoryUnavailable: false,
		providerLoadError: undefined,
		providerWriteUnconfirmed: false,
		providerLoadPromise: undefined,
		providerCatalogExpanded: false,
		providerHome: undefined,
		providerEpoch: 0,
		providerCatalogEpoch: 0,
		providerEditor: null,
		providerCurrentModel: undefined,
		providerConfigurationIssue: undefined,
		providerTestTarget: null,
		activeOAuth: null,
		operationInFlight: false,
		knowledgeOpening: false,
		installConnection: null,
		importContentAfterInstall: false,
		installOptions: null,
		installPreview: null,
		installContinuation: null,
		deploymentSettings: null,
		disabledButtons: [],
		noticeTimer: undefined,
		restorePreviewSignature: null,
		restorePreviewDigest: null,
		instanceRestorePreview: null,
		checkpointPackageTarget: null,
		checkpointPackagePreview: null,
		lastReadiness: null,
		lastReadinessProvider: null,
		lastReadinessModel: null,
		lastReadinessAuthSaved: false,
		awaitingSetupFinish: false,
		renderingSnapshot: false,
		dirtyForms: new Set()
	};
}

export const state = createAdminState();

export const managedFormIds = [
	'custody-task-form',
	'assistant-edition-form',
	'keepalive-edit-form',
	'deployment-edit-form',
	'scheduling-edit-form',
	'workers-edit-form',
	'mcp-connections-form',
	'discord-connections-form',
	'slack-connections-form',
	'discord-permissions-form',
	'slack-permissions-form',
	'discord-token-form',
	'slack-token-form',
	'claude-permissions-form',
	'mcp-permissions-form',
	'permissions-form',
	'opencode-network-form',
	'mcp-network-form',
	'runtime-recovery-form'
];

export const policyLabels = {
	chat: 'Chat only',
	read: 'Read files',
	full: 'Full access'
};

export const viewMeta = {
	overview: {
		kicker: 'PERSONAL AGENT',
		title: 'Overview',
		description: 'Your agent and its connections, at a glance.'
	},
	provider: {
		kicker: 'AI CONNECTION',
		title: 'AI model',
		description: ''
	},
	connections: {
		kicker: 'YOUR APPS',
		title: 'Apps',
		description: 'Connect your assistant to the apps you use.'
	},
	knowledge: {
		kicker: 'KNOWLEDGE',
		title: 'Knowledge',
		description: 'Browse and manage your assistant’s knowledge with AKM.'
	},
	system: {
		kicker: 'SYSTEM',
		title: 'System',
		description: 'Backups, hosting and maintenance.'
	}
};
