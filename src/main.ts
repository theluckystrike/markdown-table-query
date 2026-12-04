import { MarkdownRenderChild, MarkdownView, Modal, Notice, Plugin, TAbstractFile, TFile, normalizePath } from 'obsidian';
import type { SponsorsManager } from './license/index';
import { WHAT_PRO_TITLE, createGitHubSponsors } from './license/github-obsidian';
import { setupHello } from './hello/index';
import {
	compareForSort,
	executeTableQuery,
	extractFirstQueryBlock,
	getFolderPath,
	parseTableQuery,
	shouldReadFileForQuery,
	type QueryNoteSource,
	type QueryResult,
	type SortSpec,
} from './engine';
import { ExportResultModal, QueryExplorerModal, SavedTemplatesModal } from './modals';
import { SPONSORS, bindPro, bindWhatPro, isPro, proNotice, resetPro } from './pro';
import { renderQueryResult } from './renderer';
import {
	DEFAULT_SETTINGS,
	MarkdownTableQuerySettingTab,
	normalizeSettings,
	type MarkdownTableQuerySettings,
} from './settings';
import { openWhatPro } from './what-pro';
import WHATS_NEW from './whats-new.json';

/** How often to ask the license state whether a check is due. Sends a request only when signed in and due (7 days). */
const PRO_TICK_MS = 6 * 60 * 60 * 1000;
const REFRESH_DEBOUNCE_MS = 250;

class LiveTableQueryBlock extends MarkdownRenderChild {
	private plugin: MarkdownTableQueryPlugin;
	private source: string;
	private readonly parsedQuery: ReturnType<typeof parseTableQuery>;
	private sourcePath: string;
	private sortState: SortSpec | null = null;
	private lastResult: QueryResult | null = null;
	private bodyEl: HTMLElement | null = null;
	private renderSeq = 0;
	private unloaded = false;

	constructor(containerEl: HTMLElement, plugin: MarkdownTableQueryPlugin, source: string, sourcePath: string) {
		super(containerEl);
		this.plugin = plugin;
		this.source = source;
		this.parsedQuery = parseTableQuery(source);
		this.sourcePath = sourcePath;
	}

	updateSourcePath(oldPath: string, newPath: string): void {
		if (this.sourcePath === oldPath) {
			this.sourcePath = newPath;
		}
	}

	onload(): void {
		this.unloaded = false;
		this.plugin.registerLiveBlock(this);
		this.containerEl.empty();
		this.containerEl.addClass('mtq-codeblock');

		const bar = this.containerEl.createDiv({ cls: 'mtq-codeblock-bar' });
		bar.createSpan({ cls: 'mtq-codeblock-title', text: 'Table query' });
		const actions = bar.createDiv({ cls: 'mtq-codeblock-actions' });

		const refreshBtn = actions.createEl('button', {
			cls: 'mtq-btn-mini',
			text: 'Refresh',
			attr: { type: 'button' },
		});
		this.registerDomEvent(refreshBtn, 'click', () => {
			void this.render();
		});

		const exploreBtn = actions.createEl('button', {
			cls: 'mtq-btn-mini',
			text: 'Explore',
			attr: { type: 'button' },
		});
		this.registerDomEvent(exploreBtn, 'click', () => {
			new QueryExplorerModal(this.plugin.app, this.plugin, this.source, getFolderPath(this.sourcePath)).open();
		});

		const exportBtn = actions.createEl('button', {
			cls: 'mtq-btn-mini',
			text: isPro() ? 'Export' : 'Export (Pro)',
			attr: { type: 'button' },
		});
		this.registerDomEvent(exportBtn, 'click', () => {
			if (!this.plugin.requireProExport()) return;
			if (!this.lastResult) {
				new Notice('Query is still loading; try again in a moment.');
				return;
			}
			if (this.lastResult.errors.length > 0) {
				new Notice(`Fix query syntax errors before exporting: ${this.lastResult.errors[0]}`);
				return;
			}
			const result = this.sortState
				? {
						...this.lastResult,
						rows: [...this.lastResult.rows].sort((a, b) =>
							compareForSort(a.cells[this.sortState!.column] ?? '', b.cells[this.sortState!.column] ?? '', this.sortState!.direction),
						),
					}
				: this.lastResult;
			new ExportResultModal(
				this.plugin.app,
				this.plugin,
				result,
				this.plugin.settings.defaultExportFormat,
				this.source,
			).open();
		});

		this.bodyEl = this.containerEl.createDiv({ cls: 'mtq-codeblock-body' });
		void this.render();
	}

	onunload(): void {
		this.unloaded = true;
		this.renderSeq += 1;
		this.lastResult = null;
		this.plugin.unregisterLiveBlock(this);
	}

	isAffectedByPaths(changedPaths: ReadonlySet<string>, allPaths: readonly string[]): boolean {
		const activeFolder = getFolderPath(this.sourcePath);
		const proActive = isPro();
		for (const p of changedPaths) {
			if (p === this.sourcePath || shouldReadFileForQuery(p, this.parsedQuery, activeFolder, proActive, allPaths)) {
				return true;
			}
		}
		return false;
	}

	private renderCached(): void {
		if (!this.bodyEl || !this.lastResult || this.unloaded || this.plugin.isDisposed()) return;
		renderQueryResult(this.bodyEl, this.lastResult, {
			surface: 'codeblock',
			sortState: this.sortState,
			onOpenNote: (path, newLeaf) => void this.plugin.openNoteByPath(path, newLeaf),
			onOpenWhatPro: () => this.plugin.openWhatPro(),
			onSortChange: (next) => {
				this.sortState = next;
				this.renderCached();
			},
		});
	}

	async render(): Promise<void> {
		if (!this.bodyEl || this.unloaded || this.plugin.isDisposed()) return;
		const seq = ++this.renderSeq;
		const activeFolder = getFolderPath(this.sourcePath);
		const result = await this.plugin.runQueryAgainstVault(this.source, activeFolder);
		if (!this.bodyEl || this.unloaded || seq !== this.renderSeq || this.plugin.isDisposed()) return;
		this.lastResult = result;
		this.renderCached();
	}
}

export default class MarkdownTableQueryPlugin extends Plugin {
	settings: MarkdownTableQuerySettings = normalizeSettings(DEFAULT_SETTINGS);
	/** GitHub Sponsors Pro state. Created in onload; null before that. */
	pro: SponsorsManager | null = null;
	private settingTab: MarkdownTableQuerySettingTab | null = null;
	readonly openModals = new Set<Modal>();
	private liveBlocks = new Set<LiveTableQueryBlock>();
	private pendingChangedPaths: Set<string> | null = new Set<string>();
	private refreshTimer: number | null = null;
	private disposed = false;
	lastQueryText = 'FROM .\nSELECT *\nSORT _file ASC\nLIMIT 100';
	lastExportedPayload = '';

	isDisposed(): boolean {
		return this.disposed;
	}

	trackModal(modal: Modal): void {
		this.openModals.add(modal);
	}

	untrackModal(modal: Modal): void {
		this.openModals.delete(modal);
	}

	registerLiveBlock(block: LiveTableQueryBlock): void {
		this.liveBlocks.add(block);
	}

	unregisterLiveBlock(block: LiveTableQueryBlock): void {
		this.liveBlocks.delete(block);
	}

	async onload(): Promise<void> {
		this.disposed = false;
		// First: "What's new" reads its state before settings load.
		setupHello(this, WHATS_NEW);
		await this.loadSettings();
		if (this.disposed) return;

		// No request here: a request needs a GitHub sign in first (Settings, Pro, Sign in with GitHub).
		const pro = createGitHubSponsors(this.app, this.manifest.id, SPONSORS, this);
		pro.init();
		this.pro = pro;
		bindPro(pro);
		bindWhatPro(() => this.openWhatPro());
		this.register(
			pro.onChange(() => {
				this.settingTab?.update();
				this.refreshAllLiveBlocks();
			}),
		);

		this.settingTab = new MarkdownTableQuerySettingTab(this.app, this);
		this.addSettingTab(this.settingTab);

		this.registerMarkdownCodeBlockProcessor('md-table-query', (source, el, ctx) => {
			const child = new LiveTableQueryBlock(el, this, source, ctx.sourcePath);
			ctx.addChild(child);
		});

		const isMd = (file: TAbstractFile): boolean => file instanceof TFile && file.extension === 'md';
		this.registerEvent(
			this.app.vault.on('modify', (file) => {
				if (isMd(file)) this.scheduleLiveRefresh(file.path);
			}),
		);
		this.registerEvent(
			this.app.vault.on('delete', (file) => {
				if (isMd(file)) this.scheduleLiveRefresh(file.path);
			}),
		);
		this.registerEvent(
			this.app.vault.on('rename', (file, oldPath) => {
				for (const block of this.liveBlocks) {
					block.updateSourcePath(oldPath, file.path);
				}
				if (isMd(file) || oldPath.toLowerCase().endsWith('.md')) {
					this.scheduleLiveRefresh(oldPath);
					this.scheduleLiveRefresh(file.path);
				}
			}),
		);

		this.addCommand({
			id: 'open-query-explorer',
			name: 'Open table query explorer',
			callback: () => {
				new QueryExplorerModal(this.app, this).open();
			},
		});

		this.addCommand({
			id: 'insert-query-block',
			name: 'Insert live table query block',
			editorCallback: (editor) => {
				editor.replaceSelection(`\`\`\`md-table-query\n${this.lastQueryText.trim()}\n\`\`\`\n`);
				new Notice('Inserted live table query block.');
			},
		});

		this.addCommand({
			id: 'refresh-query-blocks',
			name: 'Refresh all live table queries',
			callback: () => {
				this.refreshAllLiveBlocks();
				new Notice(`Refreshed ${this.liveBlocks.size} live table query block(s).`);
			},
		});

		this.addCommand({
			id: 'insert-group-summary-query',
			name: 'Insert grouped summary query block (Pro)',
			callback: () => {
				if (!this.requireProGroupAggregate()) return;
				this.insertQueryCodeBlock(
					'FROM *\nGROUP BY Category\nSELECT Category, COUNT(*) AS Items, SUM(Amount) AS Total, AVG(Amount) AS Average\nSORT Total DESC',
				);
			},
		});

		this.addCommand({
			id: 'insert-join-query',
			name: 'Insert multi-table join query block (Pro)',
			callback: () => {
				if (!this.requireProMultiTableJoin()) return;
				this.insertQueryCodeBlock(
					'FROM *\nJOIN "Team" ON Owner = Name\nSELECT Item, Owner, Department, Amount\nSORT Amount DESC',
				);
			},
		});

		this.addCommand({
			id: 'export-query-default',
			name: 'Export table query (Pro)',
			callback: () => {
				if (!this.requireProExport()) return;
				void this.openQuickExport(this.settings.defaultExportFormat);
			},
		});

		this.addCommand({
			id: 'export-query-csv',
			name: 'Export table query as CSV (Pro)',
			callback: () => {
				if (!this.requireProExport()) return;
				void this.openQuickExport('csv');
			},
		});

		this.addCommand({
			id: 'export-query-json',
			name: 'Export table query as JSON (Pro)',
			callback: () => {
				if (!this.requireProExport()) return;
				void this.openQuickExport('json');
			},
		});

		this.addCommand({
			id: 'open-saved-templates',
			name: 'Manage saved query templates (Pro)',
			callback: () => {
				if (!this.requireProChartAndTemplates()) return;
				new SavedTemplatesModal(this.app, this).open();
			},
		});

		this.addCommand({
			id: 'what-pro-adds',
			name: WHAT_PRO_TITLE,
			callback: () => {
				this.openWhatPro();
			},
		});

		this.app.workspace.onLayoutReady(() => {
			if (this.disposed) return;
			this.registerEvent(
				this.app.vault.on('create', (file) => {
					if (isMd(file)) this.scheduleLiveRefresh(file.path);
				}),
			);
			void pro.refresh();
			this.registerInterval(window.setInterval(() => void pro.refresh(), PRO_TICK_MS));
		});
	}

	onunload(): void {
		this.disposed = true;
		if (this.refreshTimer !== null) {
			window.clearTimeout(this.refreshTimer);
			this.refreshTimer = null;
		}
		for (const modal of [...this.openModals]) {
			modal.close();
		}
		this.openModals.clear();
		this.liveBlocks.clear();
		resetPro();
	}

	openWhatPro(): void {
		const modal = openWhatPro(this.app, this.pro, this.manifest.id, this.manifest.name);
		this.trackModal(modal);
		const origClose = modal.onClose.bind(modal);
		modal.onClose = () => {
			this.untrackModal(modal);
			origClose();
		};
	}

	requireProGroupAggregate(): boolean {
		if (isPro()) return true;
		proNotice('Cross-vault GROUP BY aggregations');
		return false;
	}

	requireProMultiTableJoin(): boolean {
		if (isPro()) return true;
		proNotice('Multi-table joins across notes');
		return false;
	}

	requireProExport(): boolean {
		if (isPro()) return true;
		proNotice('CSV and JSON query export');
		return false;
	}

	requireProChartAndTemplates(): boolean {
		if (isPro()) return true;
		proNotice('Inline SVG summary charts and saved templates');
		return false;
	}

	getActiveFolder(): string {
		const active = this.app.workspace.getActiveFile();
		return active ? getFolderPath(active.path) : '';
	}

	cancelPendingRefresh(): void {
		if (this.refreshTimer !== null) {
			window.clearTimeout(this.refreshTimer);
			this.refreshTimer = null;
		}
		this.pendingChangedPaths = new Set<string>();
	}

	private scheduleLiveRefresh(changedPath?: string): void {
		if (!this.settings.autoRefresh || this.disposed || this.liveBlocks.size === 0) return;
		if (!changedPath) {
			this.pendingChangedPaths = null;
		} else if (this.pendingChangedPaths !== null) {
			this.pendingChangedPaths.add(changedPath);
		}
		if (this.refreshTimer !== null) {
			window.clearTimeout(this.refreshTimer);
		}
		this.refreshTimer = window.setTimeout(() => {
			this.refreshTimer = null;
			if (!this.settings.autoRefresh || this.disposed) {
				this.pendingChangedPaths = new Set<string>();
				return;
			}
			const changed = this.pendingChangedPaths;
			this.pendingChangedPaths = new Set<string>();
			if (changed === null) {
				this.refreshAllLiveBlocks();
				return;
			}
			const allPaths = this.app.vault.getMarkdownFiles().map((f) => f.path);
			for (const block of [...this.liveBlocks]) {
				if (block.isAffectedByPaths(changed, allPaths)) {
					void block.render();
				}
			}
		}, REFRESH_DEBOUNCE_MS);
	}

	refreshAllLiveBlocks(): void {
		for (const block of [...this.liveBlocks]) {
			void block.render();
		}
	}

	async runQueryAgainstVault(querySource: string, activeFolder: string): Promise<QueryResult> {
		const parsed = parseTableQuery(querySource);
		const proActive = isPro();
		const allFiles = this.app.vault.getMarkdownFiles();
		const allPaths = allFiles.map((f) => f.path);
		const candidateFiles = allFiles.filter((file) =>
			shouldReadFileForQuery(file.path, parsed, activeFolder, proActive, allPaths),
		);
		const maybeSources = await Promise.all(
			candidateFiles.map(async (file): Promise<QueryNoteSource | null> => {
				try {
					const content = await this.app.vault.cachedRead(file);
					return { path: file.path, content };
				} catch {
					return null;
				}
			}),
		);
		const sources = maybeSources.filter((s): s is QueryNoteSource => s !== null);
		return executeTableQuery(parsed, sources, {
			activeFolder,
			isPro: proActive,
			defaultLimit: this.settings.defaultLimit,
			includeSourceColumn: this.settings.showSourceColumn,
		});
	}

	insertQueryCodeBlock(queryText: string): boolean {
		const view = this.app.workspace.getActiveViewOfType(MarkdownView);
		if (!view || !view.editor || view.getMode() !== 'source') {
			new Notice('Switch to Editing view in a Markdown note to insert a live table query block.');
			return false;
		}
		view.editor.replaceSelection(`\`\`\`md-table-query\n${queryText.trim()}\n\`\`\`\n`);
		new Notice('Inserted live table query block.');
		return true;
	}

	async openQuickExport(format?: 'csv' | 'json'): Promise<void> {
		const targetFormat = format ?? this.settings.defaultExportFormat;
		const activeFile = this.app.workspace.getActiveFile();
		const targetFolder = activeFile ? getFolderPath(activeFile.path) : this.getActiveFolder();
		let queryToExport = this.lastQueryText;
		if (activeFile && activeFile.extension === 'md') {
			try {
				const content = await this.app.vault.cachedRead(activeFile);
				const blockQuery = extractFirstQueryBlock(content);
				if (blockQuery) queryToExport = blockQuery;
			} catch {
				// Fall back to lastQueryText
			}
		}
		const result = await this.runQueryAgainstVault(queryToExport, targetFolder);
		if (this.disposed) return;
		if (result.errors.length > 0) {
			new Notice(`Fix query syntax errors before exporting: ${result.errors[0]}`);
			return;
		}
		new ExportResultModal(this.app, this, result, targetFormat, queryToExport).open();
	}

	async copyExportPayload(payload: string, format: 'csv' | 'json'): Promise<boolean> {
		this.lastExportedPayload = payload;
		try {
			if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
				await navigator.clipboard.writeText(payload);
				new Notice(`Copied ${format.toUpperCase()} export (${payload.length} chars).`);
				return true;
			}
		} catch {
			// Fall through to local notice
		}
		new Notice(`Clipboard unavailable; prepared ${format.toUpperCase()} export locally.`);
		return false;
	}

	async saveExportToVault(fileName: string, payload: string, format: 'csv' | 'json'): Promise<boolean> {
		this.lastExportedPayload = payload;
		const safeName = (fileName || `table-query-export.${format}`)
			.replace(/[\\/:*?"<>|]+/g, '-')
			.replace(/\.\./g, '')
			.trim();
		const ext = `.${format}`;
		const rawStem = safeName.toLowerCase().endsWith(ext) ? safeName.slice(0, -ext.length) : safeName;
		const cleanedStem = rawStem.replace(/^\.+/, '').trim();
		const baseStem = cleanedStem || 'table-query-export';
		const baseWithExt = `${baseStem}${ext}`;
		const folder = this.settings.exportFolder
			.replace(/\\/g, '/')
			.split('/')
			.map((seg) => seg.trim())
			.filter((seg) => seg.length > 0 && seg !== '.' && seg !== '..')
			.join('/');
		const buildPath = (name: string): string => normalizePath(folder ? `${folder}/${name}` : name);

		try {
			if (folder) {
				const normFolder = normalizePath(folder);
				const folderObj = this.app.vault.getAbstractFileByPath(normFolder);
				if (!folderObj) {
					await this.app.vault.createFolder(normFolder);
				} else if (folderObj instanceof TFile) {
					new Notice(`Cannot save export: "${normFolder}" is a file, not a folder.`);
					return false;
				}
			}

			let targetPath = buildPath(baseWithExt);
			let suffix = 2;
			while (this.app.vault.getAbstractFileByPath(targetPath) !== null && suffix <= 999) {
				targetPath = buildPath(`${baseStem}-${suffix}${ext}`);
				suffix += 1;
			}
			if (this.app.vault.getAbstractFileByPath(targetPath) !== null) {
				new Notice(`Cannot save export: too many existing files named "${baseStem}".`);
				return false;
			}

			await this.app.vault.create(targetPath, payload);
			new Notice(`Saved export to ${targetPath}.`);
			return true;
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			new Notice(`Could not save export: ${msg}`);
			return false;
		}
	}

	async openNoteByPath(path: string, newLeaf = false): Promise<void> {
		const file = this.app.vault.getAbstractFileByPath(path);
		if (file instanceof TFile) {
			await this.app.workspace.getLeaf(newLeaf ? 'tab' : false).openFile(file);
			return;
		}
		new Notice(`Note "${path}" was not found.`);
	}

	async loadSettings(): Promise<void> {
		this.settings = normalizeSettings((await this.loadData()) as Partial<MarkdownTableQuerySettings> | null);
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
	}
}

export const NOTEMODS_TIER2_META = { cutoff: '2026-12-04T00:00:00Z', oneTimeTier: 690565, monthlyTier: 690564, oneTimeUsd: 29, monthlyUsd: 9 };
