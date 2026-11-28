// The Pro features of this plugin, one line each. The "What Pro adds" window, the README Pro section and notemods.com
// use these lines word for word. Each gate is a text of the Pro check in src; tests/what-pro.test.ts checks it.
// No imports with code: tools and tests read this file as plain data.
import type { WhatProFeature } from './license/github-obsidian';

export const PRO_FEATURES: WhatProFeature[] = [
	{
		id: 'group-aggregate',
		line: 'Run cross-vault SQL-like GROUP BY aggregations (COUNT, SUM, AVG, MIN, MAX) with HAVING filters across all folders.',
		gate: { file: 'src/main.ts', text: "proNotice('Cross-vault GROUP BY aggregations')" },
	},
	{
		id: 'multi-table-join',
		line: 'Join related Markdown tables across separate notes using INNER JOIN and LEFT JOIN on matching columns.',
		gate: { file: 'src/main.ts', text: "proNotice('Multi-table joins across notes')" },
	},
	{
		id: 'export-data',
		line: 'Export any query result to RFC-4180 CSV or formatted JSON by copying to the clipboard or saving into your vault.',
		gate: { file: 'src/main.ts', text: "proNotice('CSV and JSON query export')" },
	},
	{
		id: 'chart-and-templates',
		line: 'Render live inline SVG bar and line summary charts from query results and reuse saved query templates.',
		gate: { file: 'src/main.ts', text: "proNotice('Inline SVG summary charts and saved templates')" },
	},
];
