// Ambient types for `sloc` (devDependency, ADR-0095 D7) — the package ships no
// declaration file. Shape taken from its README/lib: sloc(source, lang) returns
// the line-class counts; the census reads the `source` key (raw-code lines).
declare module 'sloc' {
	export interface SlocCounts {
		total: number;
		source: number;
		comment: number;
		singleLineComments: number;
		blockComments: number;
		mixed: number;
		empty: number;
		todo: number;
	}
	export default function sloc(source: string, lang: string, options?: Record<string, unknown>): SlocCounts;
}
