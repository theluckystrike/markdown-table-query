// "What Pro adds" for this plugin: the Pro lines of pro-features.ts, each with a demo that runs the real engine
// on sample notes in memory. Never reads or writes a vault file.
import type { App } from 'obsidian';
import type { SponsorsManager } from './license/index';
import { demoText, showWhatProAdds, type WhatProDemoFeature, type WhatProModal } from './license/github-obsidian';
import {
	executeTableQuery,
	exportResultToCsv,
	parseTableQuery,
	type QueryNoteSource,
} from './engine';
import { renderSvgChart } from './renderer';
import { PRO_FEATURES } from './pro-features';
import { PRO_UI, SPONSORS } from './pro';

/** Sample notes kept in memory for the Pro demos. Never touches the vault. */
export const SAMPLE_SOURCES: readonly QueryNoteSource[] = [
	{
		path: 'Finance/Q3 Expenses.md',
		content: [
			'# Q3 Expenses',
			'',
			'| Item | Category | Owner | Amount | Date |',
			'| --- | --- | --- | ---: | --- |',
			'| Cloud cluster | Infrastructure | Ada | $420 | 2026-09-02 |',
			'| Design seats | Software | Ben | $180 | 2026-09-05 |',
			'| Build runners | Infrastructure | Ada | $260 | 2026-09-14 |',
		].join('\n'),
	},
	{
		path: 'Finance/Q4 Expenses.md',
		content: [
			'# Q4 Expenses',
			'',
			'| Item | Category | Owner | Amount | Date |',
			'| --- | --- | --- | ---: | --- |',
			'| Analytics DB | Infrastructure | Cara | $310 | 2026-10-03 |',
			'| Domain renewal | Operations | Ben | $45 | 2026-10-12 |',
			'| Monitoring | Software | Ada | $120 | 2026-10-18 |',
		].join('\n'),
	},
	{
		path: 'Directory/Team.md',
		content: [
			'# Team',
			'',
			'| Name | Department | Location |',
			'| --- | --- | --- |',
			'| Ada | Platform | Berlin |',
			'| Ben | Product | Lisbon |',
			'| Cara | Data | Tokyo |',
		].join('\n'),
	},
];

const DEMOS: Record<string, (el: HTMLElement) => void> = {
	'group-aggregate': (el) => {
		const q = parseTableQuery(
			'FROM *\nGROUP BY Category\nSELECT Category, COUNT(*) AS Items, SUM(Amount) AS Total, AVG(Amount) AS Avg\nSORT Total DESC',
		);
		const res = executeTableQuery(q, [...SAMPLE_SOURCES], { activeFolder: 'Finance', isPro: true });
		const lines = res.rows.map(
			(r) => `${r.cells.Category}: ${r.cells.Items} items, sum ${r.cells.Total}, avg ${r.cells.Avg}`,
		);
		demoText(el, 'Cross-vault GROUP BY Category across Finance notes:', lines.join('\n'));
	},
	'multi-table-join': (el) => {
		const q = parseTableQuery(
			'FROM Finance\nJOIN "Directory/Team.md" ON Owner = Name\nSELECT Item, Owner, Department, Amount\nSORT Amount DESC\nLIMIT 3',
		);
		const res = executeTableQuery(q, [...SAMPLE_SOURCES], { activeFolder: 'Finance', isPro: true });
		const lines = res.rows.map(
			(r) => `${r.cells.Item} · ${r.cells.Owner} (${r.cells.Department}) · ${r.cells.Amount}`,
		);
		demoText(el, 'Joined Q3/Q4 Expenses with Directory/Team:', lines.join('\n'));
	},
	'export-data': (el) => {
		const q = parseTableQuery(
			'FROM *\nGROUP BY Category\nSELECT Category, COUNT(*) AS Items, SUM(Amount) AS Total\nSORT Total DESC',
		);
		const res = executeTableQuery(q, [...SAMPLE_SOURCES], { activeFolder: 'Finance', isPro: true });
		demoText(el, 'RFC-4180 CSV export preview:', exportResultToCsv(res));
	},
	'chart-and-templates': (el) => {
		const q = parseTableQuery(
			'FROM *\nGROUP BY Category\nSELECT Category, SUM(Amount) AS Total\nSORT Total DESC\nVIEW CHART BAR Category, Total',
		);
		const res = executeTableQuery(q, [...SAMPLE_SOURCES], { activeFolder: 'Finance', isPro: true });
		if (res.chart) {
			renderSvgChart(el, res.chart);
		} else {
			demoText(el, 'Chart preview', 'No numeric series found.');
		}
	},
};

export function whatProFeatures(): WhatProDemoFeature[] {
	return PRO_FEATURES.map((f) => ({
		...f,
		demo: DEMOS[f.id] ?? ((el: HTMLElement) => void el.createEl('p', { text: f.line })),
	}));
}

export function openWhatPro(app: App, pro: SponsorsManager | null, pluginId: string, pluginName: string): WhatProModal {
	return showWhatProAdds(app, pro, { pluginId, pluginName, features: whatProFeatures(), priceText: PRO_UI.priceText }, SPONSORS);
}
