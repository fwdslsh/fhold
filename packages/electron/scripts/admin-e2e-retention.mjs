export function retainAdminE2eHome(environment) {
	return Boolean(
		environment.FH_ADMIN_E2E_HOME ||
			environment.FH_ADMIN_E2E_PROVIDER ||
			environment.FH_ADMIN_E2E_PROVIDER_KEY ||
			environment.FH_ADMIN_E2E_PROVIDER_KEY_FILE ||
			environment.FH_ADMIN_E2E_KEEP_HOME === 'true' ||
			environment.FH_ADMIN_E2E_KEEP_RUNNING === 'true'
	);
}
