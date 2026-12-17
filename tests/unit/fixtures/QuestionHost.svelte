<script lang="ts">
	/**
	 * QuestionHost — test fixture feeding QuestionCard a REACTIVE
	 * `questions` prop (runes props flow parent → child; a mount instance
	 * cannot write them). The host-rule-mirror gap tests swap the question
	 * set under an already-drafted card — the drafts are an init-time
	 * capture, so a later prop change is exactly how a stale selection
	 * can face a changed option list.
	 */
	import QuestionCard from '$lib/components/card/QuestionCard.svelte';
	import type { QItem } from '$lib/utils/questions';

	let {
		questions,
		phase = 'waiting',
		onanswer
	}: {
		questions: QItem[];
		phase?: 'waiting' | 'in-flight' | 'settled' | 'answered-elsewhere' | 'withdrawn';
		onanswer?: (answer: { answers: Array<{ id: string; selected: string[]; custom?: string }> }) => void;
	} = $props();

	// Intentional initial capture: the seed is an init-time fact (the
	// host's setQuestions handle drives every later change).
	// svelte-ignore state_referenced_locally
	let live = $state<QItem[]>(questions);

	/** Test handle: swap the question set like a re-delivered ask would. */
	export function setQuestions(next: QItem[]): void {
		live = next;
	}
</script>

<QuestionCard rpcId="rpc-host" questions={live} {phase} {onanswer} />
