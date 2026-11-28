/**
 * Interactive modals for Markdown Table Query:
 * - QueryExplorerModal (Free query/filter/sort + Pro chart/export/templates hooks)
 * - ExportResultModal (Pro CSV/JSON format switcher, copy & save to vault)
 * - SavedTemplatesModal (Pro saved query template library)
 */
import { App, Modal, Notice } from 'obsidian';
import {
	buildChartSeries,
	compareForSort,
	exportResultToCsv,
	exportResultToJson,
	type QueryResult,
	type SavedQueryTemplate,
	type SortSpec,
} from './engine';
import { isPro, onProChange, renderProUpgradeCard } from './pro';
import { renderQueryResult } from './renderer';
import type MarkdownTableQueryPlugin from './main';

export class QueryExplorerModal extends Modal {
	private plugin: MarkdownTableQueryPlugin;
	private queryText: string;
	private activeFolder: string;
	private currentResult: QueryResult | null = null;
	private sortState: SortSpec | null = null;
	private chartOverride: 'query' | 'none' | 'bar' | 'line' = 'query';
	private resultsEl: HTMLElement | null = null;
	private proSlotEl: HTMLElement | null = null;
	private textareaEl: HTMLTextAreaElement | null = null;
	private unsubPro: (() => void) | null = null;
	private runSeq = 0;
	private closed = false;

	constructor(app: App, plugin: MarkdownTableQueryPlugin, initialQuery?: string, activeFolderOverride?: string) {
		super(app);
		this.plugin = plugin;
		this.activeFolder = activeFolderOverride ?? plugin.getActiveFolder();
		this.queryText = initialQuery ?? plugin.lastQueryText;
	}

	onOpen(): void {
		this.closed = false;
		this.plugin.trackModal(this);
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass('mtq-modal');

		const header = contentEl.createDiv({ cls: 'mtq-modal-header' });
		header.createEl('h2', { text: 'Table query explorer' });
		header.createDiv({
			cls: 'mtq-modal-sub',
			text: `Active folder: ${this.activeFolder || '(vault root)'}`,
		});

		const editorWrap = contentEl.createDiv({ cls: 'mtq-editor-wrap' });
		const label = editorWrap.createEl('label', {
			cls: 'mtq-label',
			text: 'Query (FROM, WHERE, SELECT, SORT, LIMIT; Pro: GROUP BY, JOIN, VIEW CHART)',
		});
		const textarea = editorWrap.createEl('textarea', {
			cls: 'mtq-query-input',
			attr: { rows: '5', spellcheck: 'false' },
		});
		textarea.value = this.queryText;
		label.appendChild(textarea);
		this.textareaEl = textarea;

		const toolbar = contentEl.createDiv({ cls: 'mtq-toolbar' });

		const runBtn = toolbar.createEl('button', {
			cls: 'mod-cta',
			text: 'Run query',
			attr: { type: 'button' },
		});
		runBtn.addEventListener('click', () => {
			this.queryText = textarea.value;
			this.sortState = null;
			this.chartOverride = 'query';
			void this.executeAndRender();
		});

		const insertBtn = toolbar.createEl('button', {
			cls: 'mtq-btn-secondary',
			text: 'Insert code block',
			attr: { type: 'button' },
		});
		insertBtn.addEventListener('click', () => {
			this.queryText = textarea.value;
			this.plugin.lastQueryText = this.queryText;
			if (this.plugin.insertQueryCodeBlock(this.queryText)) {
				this.close();
			}
		});

		const proActive = isPro();
		const chartBtn = toolbar.createEl('button', {
			cls: 'mtq-btn-secondary',
			text: proActive ? 'Toggle chart' : 'Toggle chart (Pro)',
			attr: { type: 'button' },
		});
		chartBtn.addEventListener('click', () => {
			if (!this.plugin.requireProChartAndTemplates()) return;
			void this.toggleChartMode();
		});

		const exportBtn = toolbar.createEl('button', {
			cls: 'mtq-btn-secondary',
			text: proActive ? 'Export result' : 'Export result (Pro)',
			attr: { type: 'button' },
		});
		exportBtn.addEventListener('click', () => {
			if (!this.plugin.requireProExport()) return;
			void this.openExport(this.plugin.settings.defaultExportFormat);
		});

		const templatesBtn = toolbar.createEl('button', {
			cls: 'mtq-btn-secondary',
			text: proActive ? 'Saved templates' : 'Saved templates (Pro)',
			attr: { type: 'button' },
		});
		templatesBtn.addEventListener('click', () => {
			if (!this.plugin.requireProChartAndTemplates()) return;
			this.queryText = textarea.value;
			this.plugin.lastQueryText = this.queryText;
			new SavedTemplatesModal(this.app, this.plugin, (tpl) => {
				this.queryText = tpl.query;
				if (this.textareaEl) this.textareaEl.value = tpl.query;
				this.sortState = null;
				this.chartOverride = 'query';
				void this.executeAndRender();
			}).open();
		});

		this.proSlotEl = contentEl.createDiv({ cls: 'mtq-pro-slot' });
		this.renderProSlot();
		this.unsubPro = onProChange(() => {
			if (this.closed) return;
			this.renderProSlot();
			void this.executeAndRender();
		});

		this.resultsEl = contentEl.createDiv({ cls: 'mtq-results-pane' });
		void this.executeAndRender();
	}

	private renderProSlot(): void {
		if (!this.proSlotEl) return;
		this.proSlotEl.empty();
		if (!isPro()) {
			renderProUpgradeCard(
				this.proSlotEl,
				'explorer-modal',
				'Unlock cross-vault GROUP BY, joins, CSV/JSON export, and charts',
				'Run SQL-like aggregations across every folder, join tables from separate notes, export CSV/JSON, and view inline SVG charts.',
				() => this.plugin.openWhatPro(),
			);
		}
	}

	private async toggleChartMode(): Promise<void> {
		const latestText = this.textareaEl?.value ?? this.queryText;
		if (!this.currentResult || latestText !== this.queryText) {
			this.queryText = latestText;
			this.sortState = null;
			this.chartOverride = 'query';
			await this.executeAndRender();
		}
		if (this.closed || !this.currentResult) return;
		if (this.currentResult.errors.length > 0) {
			new Notice(`Fix query syntax errors before plotting: ${this.currentResult.errors[0]}`);
			return;
		}

		const first = this.plugin.settings.defaultChartType;
		const second: 'bar' | 'line' = first === 'bar' ? 'line' : 'bar';
		const current = this.effectiveChartMode();
		let nextMode: 'none' | 'bar' | 'line';
		if (current === 'none') {
			nextMode = first;
		} else if (current === first) {
			nextMode = second;
		} else {
			nextMode = 'none';
		}

		if (nextMode === 'bar' || nextMode === 'line') {
			const sorted = this.getSortedResult(this.currentResult);
			const labelCol = this.currentResult.chart?.labelColumn ?? '';
			const valueCol = this.currentResult.chart?.valueColumn ?? '';
			const series = buildChartSeries(sorted.columns, sorted.rows, nextMode, labelCol, valueCol);
			if (!series) {
				this.chartOverride = 'none';
				new Notice('No numeric column found in query results to plot.');
				this.renderCurrentResult();
				return;
			}
		}
		this.chartOverride = nextMode;
		this.renderCurrentResult();
	}

	private effectiveChartMode(): 'none' | 'bar' | 'line' {
		if (this.chartOverride !== 'query') return this.chartOverride;
		if (this.currentResult?.view === 'chart-bar') return 'bar';
		if (this.currentResult?.view === 'chart-line') return 'line';
		return 'none';
	}

	private getSortedResult(result: QueryResult): QueryResult {
		if (!this.sortState) return result;
		const { column, direction } = this.sortState;
		const sortedRows = [...result.rows].sort((a, b) =>
			compareForSort(a.cells[column] ?? '', b.cells[column] ?? '', direction),
		);
		return { ...result, rows: sortedRows };
	}

	private async openExport(format: 'csv' | 'json'): Promise<void> {
		const latestText = this.textareaEl?.value ?? this.queryText;
		if (!this.currentResult || latestText !== this.queryText) {
			this.queryText = latestText;
			this.sortState = null;
			await this.executeAndRender();
		}
		if (this.closed || !this.currentResult) return;
		if (this.currentResult.errors.length > 0) {
			new Notice(`Fix query syntax errors before exporting: ${this.currentResult.errors[0]}`);
			return;
		}
		new ExportResultModal(this.app, this.plugin, this.getSortedResult(this.currentResult), format, this.queryText).open();
	}

	private async executeAndRender(): Promise<void> {
		if (!this.resultsEl || this.closed) return;
		const seq = ++this.runSeq;
		this.plugin.lastQueryText = this.queryText;
		const result = await this.plugin.runQueryAgainstVault(this.queryText, this.activeFolder);
		if (this.closed || seq !== this.runSeq || !this.resultsEl) return;
		this.currentResult = result;
		this.renderCurrentResult();
	}

	private renderCurrentResult(): void {
		if (!this.resultsEl || !this.currentResult || this.closed) return;
		let displayResult = this.currentResult;
		if (isPro() && this.chartOverride !== 'query') {
			if (this.chartOverride === 'none') {
				displayResult = { ...displayResult, view: 'table', chart: null };
			} else {
				const sorted = this.getSortedResult(displayResult);
				const labelCol = this.currentResult.chart?.labelColumn ?? '';
				const valueCol = this.currentResult.chart?.valueColumn ?? '';
				const chart = buildChartSeries(
					sorted.columns,
					sorted.rows,
					this.chartOverride,
					labelCol,
					valueCol,
				);
				displayResult = {
					...displayResult,
					view: this.chartOverride === 'line' ? 'chart-line' : 'chart-bar',
					chart,
				};
			}
		}

		renderQueryResult(this.resultsEl, displayResult, {
			surface: 'explorer-modal',
			sortState: this.sortState,
			suppressUpgradeCard: true,
			onOpenNote: (path, newLeaf) => {
				void this.plugin.openNoteByPath(path, newLeaf);
				this.close();
			},
			onOpenWhatPro: () => this.plugin.openWhatPro(),
			onSortChange: (next) => {
				this.sortState = next;
				this.renderCurrentResult();
			},
		});
	}

	onClose(): void {
		this.closed = true;
		this.runSeq += 1;
		this.unsubPro?.();
		this.unsubPro = null;
		this.plugin.untrackModal(this);
		this.contentEl.empty();
	}
}

export class ExportResultModal extends Modal {
	private plugin: MarkdownTableQueryPlugin;
	private result: QueryResult;
	private format: 'csv' | 'json';
	private querySource: string;
	private saving = false;

	constructor(
		app: App,
		plugin: MarkdownTableQueryPlugin,
		result: QueryResult,
		format?: 'csv' | 'json',
		querySource?: string,
	) {
		super(app);
		this.plugin = plugin;
		this.result = result;
		this.format = format ?? plugin.settings.defaultExportFormat;
		this.querySource = (querySource ?? '').trim();
	}

	onOpen(): void {
		this.plugin.trackModal(this);
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass('mtq-modal');

		const heading = contentEl.createEl('h2', { text: `Export query result (${this.format.toUpperCase()})` });
		if (this.querySource) {
			const compact = this.querySource.replace(/\s+/g, ' ');
			contentEl.createDiv({
				cls: 'mtq-modal-sub',
				text: `Source query: ${compact.length > 140 ? `${compact.slice(0, 139)}…` : compact}`,
			});
		}

		const formatWrap = contentEl.createDiv({ cls: 'mtq-field-row' });
		const formatLabel = formatWrap.createEl('label', { cls: 'mtq-label', text: 'Export format' });
		const formatSelect = formatWrap.createEl('select', { cls: 'dropdown' });
		formatSelect.createEl('option', { value: 'csv', text: 'CSV (RFC 4180)' });
		formatSelect.createEl('option', { value: 'json', text: 'JSON (formatted)' });
		formatSelect.value = this.format;
		formatLabel.appendChild(formatSelect);

		const now = new Date();
		const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
		const nameWrap = contentEl.createDiv({ cls: 'mtq-field-row' });
		const nameLabel = nameWrap.createEl('label', { cls: 'mtq-label', text: 'File name (saved inside your export folder)' });
		const nameInput = nameWrap.createEl('input', {
			cls: 'mtq-text-input',
			attr: { type: 'text', value: `table-query-export-${today}.${this.format}` },
		});
		nameLabel.appendChild(nameInput);

		const preview = contentEl.createEl('textarea', {
			cls: 'mtq-export-preview',
			attr: { rows: '10', readonly: 'true' },
		});

		const actions = contentEl.createDiv({ cls: 'mtq-toolbar' });
		const copyBtn = actions.createEl('button', {
			cls: 'mod-cta',
			text: `Copy ${this.format.toUpperCase()}`,
			attr: { type: 'button' },
		});

		const getPayload = (): string =>
			this.format === 'json' ? exportResultToJson(this.result) : exportResultToCsv(this.result);

		const syncFormatUI = (): void => {
			heading.setText(`Export query result (${this.format.toUpperCase()})`);
			copyBtn.setText(`Copy ${this.format.toUpperCase()}`);
			preview.value = getPayload();
			const curName = nameInput.value.trim();
			const lowerName = curName.toLowerCase();
			if (lowerName.endsWith('.csv') || lowerName.endsWith('.json')) {
				nameInput.value = `${curName.slice(0, curName.lastIndexOf('.'))}.${this.format}`;
			}
		};

		syncFormatUI();

		formatSelect.addEventListener('change', () => {
			this.format = formatSelect.value === 'json' ? 'json' : 'csv';
			syncFormatUI();
		});

		copyBtn.addEventListener('click', () => {
			void this.plugin.copyExportPayload(getPayload(), this.format);
		});

		const saveBtn = actions.createEl('button', {
			cls: 'mtq-btn-secondary',
			text: 'Save to vault',
			attr: { type: 'button' },
		});
		saveBtn.addEventListener('click', () => {
			if (this.saving) return;
			this.saving = true;
			void this.plugin
				.saveExportToVault(nameInput.value.trim(), getPayload(), this.format)
				.then((ok) => {
					this.saving = false;
					if (ok) this.close();
				})
				.catch(() => {
					this.saving = false;
				});
		});

		const closeBtn = actions.createEl('button', {
			cls: 'mtq-btn-secondary',
			text: 'Close',
			attr: { type: 'button' },
		});
		closeBtn.addEventListener('click', () => this.close());
	}

	onClose(): void {
		this.plugin.untrackModal(this);
		this.contentEl.empty();
	}
}

export class SavedTemplatesModal extends Modal {
	private plugin: MarkdownTableQueryPlugin;
	private onSelect: ((template: SavedQueryTemplate) => void) | null;
	private listEl: HTMLElement | null = null;
	private closed = false;
	private saving = false;

	constructor(app: App, plugin: MarkdownTableQueryPlugin, onSelect?: (template: SavedQueryTemplate) => void) {
		super(app);
		this.plugin = plugin;
		this.onSelect = onSelect ?? null;
	}

	onOpen(): void {
		this.closed = false;
		this.plugin.trackModal(this);
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass('mtq-modal');

		contentEl.createEl('h2', { text: 'Saved query templates' });

		this.listEl = contentEl.createDiv({ cls: 'mtq-template-list' });
		this.renderList();

		const addSection = contentEl.createDiv({ cls: 'mtq-template-add' });
		addSection.createEl('h3', { text: 'Save new template' });

		const nameField = addSection.createDiv({ cls: 'mtq-field-row' });
		const nameLabel = nameField.createEl('label', { cls: 'mtq-label', text: 'Template name' });
		const nameInput = nameField.createEl('input', {
			cls: 'mtq-text-input',
			attr: { type: 'text', placeholder: 'Template name' },
		});
		nameLabel.appendChild(nameInput);

		const descField = addSection.createDiv({ cls: 'mtq-field-row' });
		const descLabel = descField.createEl('label', { cls: 'mtq-label', text: 'Description' });
		const descInput = descField.createEl('input', {
			cls: 'mtq-text-input',
			attr: { type: 'text', placeholder: 'Short description' },
		});
		descLabel.appendChild(descInput);

		const queryField = addSection.createDiv({ cls: 'mtq-field-row' });
		const queryLabel = queryField.createEl('label', { cls: 'mtq-label', text: 'Query text' });
		const queryInput = queryField.createEl('textarea', {
			cls: 'mtq-query-input',
			attr: { rows: '4', spellcheck: 'false', placeholder: 'FROM *\nGROUP BY Category\nSELECT Category, COUNT(*) AS Count' },
		});
		queryInput.value = this.plugin.lastQueryText;
		queryLabel.appendChild(queryInput);

		const addBtn = addSection.createEl('button', {
			cls: 'mod-cta',
			text: 'Save template',
			attr: { type: 'button' },
		});
		addBtn.addEventListener('click', () => {
			if (this.saving) return;
			const name = nameInput.value.trim();
			const query = queryInput.value.trim();
			if (!name || !query) {
				new Notice('Enter both a template name and query text.');
				return;
			}
			const id = `${name.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 32)}-${Date.now()}`;
			const previous = [...this.plugin.settings.savedTemplates];
			this.saving = true;
			this.plugin.settings.savedTemplates = [
				...previous,
				{
					id,
					name,
					description: descInput.value.trim(),
					query,
				},
			];
			void this.plugin
				.saveSettings()
				.then(() => {
					this.saving = false;
					if (this.closed) return;
					nameInput.value = '';
					descInput.value = '';
					this.renderList();
					new Notice(`Saved template "${name}".`);
				})
				.catch((err) => {
					this.saving = false;
					this.plugin.settings.savedTemplates = previous;
					if (!this.closed) this.renderList();
					new Notice(`Could not save template: ${err instanceof Error ? err.message : String(err)}`);
				});
		});
	}

	private renderList(): void {
		if (!this.listEl) return;
		this.listEl.empty();

		const templates = this.plugin.settings.savedTemplates;
		if (templates.length === 0) {
			this.listEl.createDiv({ cls: 'mtq-empty', text: 'No saved query templates yet.' });
			return;
		}

		for (const tpl of templates) {
			const row = this.listEl.createDiv({ cls: 'mtq-template-card' });
			row.createDiv({ cls: 'mtq-template-name', text: tpl.name });
			if (tpl.description) {
				row.createDiv({ cls: 'mtq-template-desc', text: tpl.description });
			}
			row.createEl('pre', { cls: 'mtq-template-code', text: tpl.query });

			const actions = row.createDiv({ cls: 'mtq-toolbar' });
			if (this.onSelect) {
				const useBtn = actions.createEl('button', {
					cls: 'mod-cta',
					text: 'Load in explorer',
					attr: { type: 'button' },
				});
				useBtn.addEventListener('click', () => {
					this.onSelect?.(tpl);
					this.close();
				});
			}
			const insertBtn = actions.createEl('button', {
				cls: 'mtq-btn-secondary',
				text: 'Insert block',
				attr: { type: 'button' },
			});
			insertBtn.addEventListener('click', () => {
				if (this.plugin.insertQueryCodeBlock(tpl.query)) {
					this.close();
				}
			});
			const delBtn = actions.createEl('button', {
				cls: 'mtq-btn-secondary',
				text: 'Delete',
				attr: { type: 'button' },
			});
			delBtn.addEventListener('click', () => {
				if (this.saving) return;
				const previous = [...this.plugin.settings.savedTemplates];
				this.saving = true;
				this.plugin.settings.savedTemplates = previous.filter((t) => t.id !== tpl.id);
				void this.plugin
					.saveSettings()
					.then(() => {
						this.saving = false;
						if (!this.closed) this.renderList();
					})
					.catch((err) => {
						this.saving = false;
						this.plugin.settings.savedTemplates = previous;
						if (!this.closed) this.renderList();
						new Notice(`Could not delete template: ${err instanceof Error ? err.message : String(err)}`);
					});
			});
		}
	}

	onClose(): void {
		this.closed = true;
		this.plugin.untrackModal(this);
		this.contentEl.empty();
	}
}
