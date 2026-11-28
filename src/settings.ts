import { PluginSettingTab, type SettingDefinitionItem } from 'obsidian';
import { sponsorsSettingItemsWithWhatPro } from './license/github-obsidian';
import { helloSettingItems } from './hello/settings';
import {
	DEFAULT_QUERY_TEMPLATES,
	normalizeQueryTemplates,
	type SavedQueryTemplate,
} from './engine';
import { PRO_UI, isPro } from './pro';
import type MarkdownTableQueryPlugin from './main';

export interface MarkdownTableQuerySettings {
	/** Default row limit when a query omits the LIMIT clause. */
	defaultLimit: number;
	/** Automatically refresh live md-table-query code blocks when vault notes change. */
	autoRefresh: boolean;
	/** Include the source note column when SELECT * is used. */
	showSourceColumn: boolean;
	/** Default export format when exporting query results (Pro). */
	defaultExportFormat: 'csv' | 'json';
	/** Default vault folder where exported CSV/JSON files are saved (Pro). */
	exportFolder: string;
	/** Default chart type when toggling chart view (Pro). */
	defaultChartType: 'bar' | 'line';
	/** Saved reusable query templates (Pro). */
	savedTemplates: SavedQueryTemplate[];
}

export const DEFAULT_SETTINGS: MarkdownTableQuerySettings = {
	defaultLimit: 250,
	autoRefresh: true,
	showSourceColumn: true,
	defaultExportFormat: 'csv',
	exportFolder: 'Exports',
	defaultChartType: 'bar',
	savedTemplates: [...DEFAULT_QUERY_TEMPLATES],
};

/** Fills gaps and clamps invalid values so hand-edited data.json never breaks the plugin. */
export function normalizeSettings(
	saved: Partial<MarkdownTableQuerySettings> | null | undefined,
): MarkdownTableQuerySettings {
	const s = saved ?? {};
	const rawLimit =
		typeof s.defaultLimit === 'number' && Number.isFinite(s.defaultLimit)
			? Math.floor(s.defaultLimit)
			: DEFAULT_SETTINGS.defaultLimit;
	const defaultLimit = Math.max(10, Math.min(2000, rawLimit));
	const autoRefresh = typeof s.autoRefresh === 'boolean' ? s.autoRefresh : DEFAULT_SETTINGS.autoRefresh;
	const showSourceColumn =
		typeof s.showSourceColumn === 'boolean' ? s.showSourceColumn : DEFAULT_SETTINGS.showSourceColumn;
	const defaultExportFormat: 'csv' | 'json' = s.defaultExportFormat === 'json' ? 'json' : 'csv';
	const exportFolder =
		typeof s.exportFolder === 'string'
			? s.exportFolder
					.replace(/\\/g, '/')
					.split('/')
					.map((seg) => seg.trim())
					.filter((seg) => seg.length > 0 && seg !== '.' && seg !== '..')
					.join('/')
			: DEFAULT_SETTINGS.exportFolder;
	const defaultChartType: 'bar' | 'line' = s.defaultChartType === 'line' ? 'line' : 'bar';
	const savedTemplates = normalizeQueryTemplates(s.savedTemplates);

	return {
		defaultLimit,
		autoRefresh,
		showSourceColumn,
		defaultExportFormat,
		exportFolder,
		defaultChartType,
		savedTemplates,
	};
}

export class MarkdownTableQuerySettingTab extends PluginSettingTab {
	plugin: MarkdownTableQueryPlugin;

	constructor(app: ConstructorParameters<typeof PluginSettingTab>[0], plugin: MarkdownTableQueryPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	getSettingDefinitions(): SettingDefinitionItem[] {
		return [...this.productSettingDefinitions(), ...helloSettingItems()];
	}

	productSettingDefinitions(): SettingDefinitionItem[] {
		const proActive = isPro();
		return [
			{
				name: 'Default row limit',
				desc: 'Maximum rows returned when a query does not include a LIMIT clause.',
				control: {
					type: 'slider',
					key: 'defaultLimit',
					defaultValue: DEFAULT_SETTINGS.defaultLimit,
					min: 10,
					max: 2000,
					step: 10,
				},
			},
			{
				name: 'Auto-refresh live code blocks',
				desc: 'Automatically re-run md-table-query blocks when Markdown notes change in your vault.',
				control: {
					type: 'toggle',
					key: 'autoRefresh',
					defaultValue: DEFAULT_SETTINGS.autoRefresh,
				},
			},
			{
				name: 'Show source note column',
				desc: 'Append a clickable source note column when queries use SELECT *.',
				control: {
					type: 'toggle',
					key: 'showSourceColumn',
					defaultValue: DEFAULT_SETTINGS.showSourceColumn,
				},
			},
			{
				name: 'Default export format',
				desc: proActive
					? 'File format pre-selected when exporting query results.'
					: 'File format pre-selected when exporting query results (Pro feature).',
				control: {
					type: 'dropdown',
					key: 'defaultExportFormat',
					defaultValue: DEFAULT_SETTINGS.defaultExportFormat,
					options: {
						csv: 'CSV (RFC 4180)',
						json: 'JSON (formatted)',
					},
				},
			},
			{
				name: 'Default export folder',
				desc: proActive
					? 'Vault folder where exported CSV and JSON files are saved.'
					: 'Vault folder where exported CSV and JSON files are saved (Pro feature).',
				control: {
					type: 'text',
					key: 'exportFolder',
					defaultValue: DEFAULT_SETTINGS.exportFolder,
					placeholder: 'Exports',
				},
			},
			{
				name: 'Default summary chart type',
				desc: proActive
					? 'Inline SVG chart style used when toggling chart view in the table query explorer modal.'
					: 'Inline SVG chart style used when toggling chart view in the table query explorer modal (Pro feature).',
				control: {
					type: 'dropdown',
					key: 'defaultChartType',
					defaultValue: DEFAULT_SETTINGS.defaultChartType,
					options: {
						bar: 'Bar chart',
						line: 'Line chart',
					},
				},
			},
			...(this.plugin.pro ? sponsorsSettingItemsWithWhatPro(this.plugin.pro, PRO_UI, () => this.plugin.openWhatPro()) : []),
		];
	}

	getControlValue(key: string): unknown {
		return (this.plugin.settings as unknown as Record<string, unknown>)[key];
	}

	async setControlValue(key: string, value: unknown): Promise<void> {
		if (key === 'defaultLimit' && typeof value === 'number') {
			this.plugin.settings.defaultLimit = value;
		} else if (key === 'autoRefresh' && typeof value === 'boolean') {
			this.plugin.settings.autoRefresh = value;
		} else if (key === 'showSourceColumn' && typeof value === 'boolean') {
			this.plugin.settings.showSourceColumn = value;
		} else if (key === 'defaultExportFormat' && (value === 'csv' || value === 'json')) {
			this.plugin.settings.defaultExportFormat = value;
		} else if (key === 'exportFolder' && typeof value === 'string') {
			this.plugin.settings.exportFolder = value;
			await this.plugin.saveSettings();
			return;
		} else if (key === 'defaultChartType' && (value === 'bar' || value === 'line')) {
			this.plugin.settings.defaultChartType = value;
		}
		this.plugin.settings = normalizeSettings(this.plugin.settings);
		await this.plugin.saveSettings();
		if (key === 'autoRefresh' && !this.plugin.settings.autoRefresh) {
			this.plugin.cancelPendingRefresh();
		}
		if (key === 'defaultLimit' || key === 'autoRefresh' || key === 'showSourceColumn') {
			this.plugin.refreshAllLiveBlocks();
		}
	}
}
