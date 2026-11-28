import { afterEach, describe, expect, it, vi } from 'vitest';
import { App, Modal, type TFile } from 'obsidian';
import MarkdownTableQueryPlugin from '../src/main';
import { DEFAULT_SETTINGS, normalizeSettings } from '../src/settings';
import { renderSvgChart } from '../src/renderer';
import manifest from '../manifest.json';

function makePlugin(): MarkdownTableQueryPlugin {
	const app = new App();
	const plugin = new MarkdownTableQueryPlugin(app, manifest);
	return plugin;
}

describe('settings normalization', () => {
	it('clamps invalid values and fills missing keys with defaults', () => {
		const norm = normalizeSettings({
			defaultLimit: 999999,
			autoRefresh: false,
			exportFolder: '/Exports/../Bad/',
			defaultExportFormat: 'json',
			defaultChartType: 'line',
		});
		expect(norm.defaultLimit).toBe(2000);
		expect(norm.autoRefresh).toBe(false);
		expect(norm.exportFolder).toBe('Exports/Bad');
		expect(norm.defaultExportFormat).toBe('json');
		expect(norm.defaultChartType).toBe('line');
		expect(norm.showSourceColumn).toBe(DEFAULT_SETTINGS.showSourceColumn);
	});
});

describe('plugin lifecycle, commands, and modal UI', () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('loads, registers commands and code block processor, and unloads cleanly', async () => {
		const plugin = makePlugin();
		const addCommandSpy = vi.spyOn(plugin, 'addCommand');
		const procSpy = vi.spyOn(plugin, 'registerMarkdownCodeBlockProcessor');

		await plugin.onload();
		expect(procSpy).toHaveBeenCalledWith('md-table-query', expect.any(Function));
		const commandIds = addCommandSpy.mock.calls.map((c) => c[0].id);
		expect(commandIds).toContain('open-query-explorer');
		expect(commandIds).toContain('insert-query-block');
		expect(commandIds).toContain('refresh-query-blocks');
		expect(commandIds).toContain('export-query-csv');
		expect(commandIds).toContain('export-query-json');
		expect(commandIds).toContain('open-saved-templates');
		expect(commandIds).toContain('what-pro-adds');

		// Free mode blocks Pro helpers cleanly
		expect(plugin.requireProGroupAggregate()).toBe(false);
		expect(plugin.requireProMultiTableJoin()).toBe(false);
		expect(plugin.requireProExport()).toBe(false);
		expect(plugin.requireProChartAndTemplates()).toBe(false);

		plugin.onunload();
		expect(plugin.isDisposed()).toBe(true);
	});

	it('renders QueryExplorerModal with contextual /pro/go upgrade card in free mode', async () => {
		const plugin = makePlugin();
		await plugin.onload();

		const mockFile = { path: 'Finance/Q3.md' } as unknown as TFile;
		vi.spyOn(plugin.app.vault, 'getMarkdownFiles').mockReturnValue([mockFile]);
		vi.spyOn(plugin.app.vault, 'cachedRead').mockResolvedValue(
			'| Item | Amount |\n| --- | ---: |\n| Cloud | $420 |\n',
		);

		let openedModal: Modal | null = null;
		const origOpen = Modal.prototype.open;
		vi.spyOn(Modal.prototype, 'open').mockImplementation(function (this: Modal) {
			openedModal = this;
			return origOpen.call(this);
		});

		// Trigger via QueryExplorerModal directly
		const { QueryExplorerModal } = await import('../src/modals');
		const modal = new QueryExplorerModal(plugin.app, plugin, 'FROM .\nSELECT Item, Amount');
		modal.open();

		expect(openedModal).toBe(modal);
		const link = modal.contentEl.querySelector<HTMLAnchorElement>('.mtq-pro-upgrade-link');
		expect(link?.getAttribute('href')).toBe('https://notemods.com/pro/go?p=markdown-table-query&s=explorer-modal');

		modal.close();
		plugin.onunload();
	});

	it('honors showSourceColumn=false for SELECT * queries and pre-filters vault reads', async () => {
		const plugin = makePlugin();
		await plugin.onload();
		plugin.settings.showSourceColumn = false;

		const inFolder = { path: 'Finance/Q3.md' } as unknown as TFile;
		const outFolder = { path: 'Other/Notes.md' } as unknown as TFile;
		vi.spyOn(plugin.app.vault, 'getMarkdownFiles').mockReturnValue([inFolder, outFolder]);
		const readSpy = vi.spyOn(plugin.app.vault, 'cachedRead').mockResolvedValue(
			'| Item | Amount |\n| --- | ---: |\n| Cloud | $420 |\n',
		);

		const res = await plugin.runQueryAgainstVault('FROM .\nSELECT *', 'Finance');
		expect(readSpy).toHaveBeenCalledTimes(1);
		expect(res.columns).toEqual(['Item', 'Amount']);
		expect(res.columns).not.toContain('_file');

		plugin.onunload();
	});

	it('renders safe inline SVG bar and line charts without innerHTML', () => {
		const el = document.createElement('div');
		renderSvgChart(el, {
			kind: 'bar',
			labelColumn: 'Category',
			valueColumn: 'Total',
			points: [
				{ label: 'Infra', value: 680 },
				{ label: 'Software', value: 300 },
			],
			minValue: 300,
			maxValue: 680,
		});
		expect(el.querySelectorAll('svg rect.mtq-chart-bar')).toHaveLength(2);

		const lineEl = document.createElement('div');
		renderSvgChart(lineEl, {
			kind: 'line',
			labelColumn: 'Month',
			valueColumn: 'Total',
			points: [
				{ label: 'Sep', value: 120 },
				{ label: 'Oct', value: 240 },
			],
			minValue: 120,
			maxValue: 240,
		});
		expect(lineEl.querySelectorAll('svg polyline.mtq-chart-line')).toHaveLength(1);
		expect(lineEl.querySelectorAll('svg circle.mtq-chart-dot')).toHaveLength(2);
	});
});
