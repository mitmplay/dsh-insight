<script lang="ts">
	/**
	 * SettingsSkillsRefreshHost — test fixture (settings-skills-panel-arms):
	 * Svelte 5 mount() takes prop values at mount only, so a refreshToken
	 * CHANGE (the --reload-on-open-shelf contract) needs a $state bridge.
	 */
	import SettingsSkillsPanel from '$lib/components/settings-skills/SettingsSkillsPanel.svelte';

	let { refreshToken = 0 }: { refreshToken?: number } = $props();
	// svelte-ignore state_referenced_locally
	let token = $state(refreshToken);

	export function set(next: { refreshToken?: number }): void {
		if (next.refreshToken !== undefined) token = next.refreshToken;
	}
</script>

<SettingsSkillsPanel refreshToken={token} />
