import { browser, expect } from '@wdio/globals';
import { obsidianPage } from 'wdio-obsidian-service';
import { pluginId, reloadPlugin } from './load';
import type MarkdownTableQueryPlugin from '../../src/main';

async function setPro(on: boolean): Promise<void> {
	await browser.executeObsidian(
		async ({ app }, id, value) => {
			const p = (
				app as unknown as { plugins: { plugins: Record<string, MarkdownTableQueryPlugin> } }
			).plugins.plugins[id]!;
			if (!value) {
				p.pro!.signOut();
				return;
			}
			const opts = (p.pro as unknown as { opts: { http: unknown } }).opts;
			opts.http = () =>
				Promise.resolve({
					status: 200,
					json: {
						data: {
							viewer: { login: 'demo-reader' },
							user: {
								sponsorshipForViewerAsSponsor: {
									isActive: true,
									isOneTimePayment: false,
									tier: { name: '$5 a month', monthlyPriceInCents: 500 },
								},
							},
						},
					},
				});
			app.secretStorage.setSecret(`${id}-github-token`, 'gho_' + '0'.repeat(36));
			await p.pro!.refreshNow();
		},
		pluginId,
		on,
	);
}

async function seedVaultNotes(): Promise<void> {
	await obsidianPage.write(
		'Finance/Q3 Expenses.md',
		[
			'# Q3 Expenses',
			'',
			'| Item | Category | Owner | Amount | Date |',
			'| --- | --- | --- | ---: | --- |',
			'| Cloud cluster | Infrastructure | Ada | $420 | 2026-09-02 |',
			'| Design seats | Software | Ben | $180 | 2026-09-05 |',
			'| Build runners | Infrastructure | Ada | $260 | 2026-09-14 |',
		].join('\n'),
	);
	await obsidianPage.write(
		'Ops/Q4 Expenses.md',
		[
			'# Q4 Expenses',
			'',
			'| Item | Category | Owner | Amount | Date |',
			'| --- | --- | --- | ---: | --- |',
			'| Analytics DB | Infrastructure | Cara | $310 | 2026-10-03 |',
			'| Domain renewal | Operations | Ben | $45 | 2026-10-12 |',
		].join('\n'),
	);
	await obsidianPage.write(
		'Directory/Team.md',
		[
			'# Team',
			'',
			'| Name | Department |',
			'| --- | --- |',
			'| Ada | Platform |',
			'| Ben | Product |',
			'| Cara | Data |',
		].join('\n'),
	);
	await obsidianPage.write(
		'Finance/Dashboard.md',
		[
			'# Finance Dashboard',
			'',
			'```md-table-query',
			'FROM .',
			'WHERE Amount >= 200',
			'SELECT Item, Category, Amount, _file',
			'SORT Amount DESC',
			'```',
		].join('\n'),
	);
}

async function closeAnyModal(): Promise<void> {
	await browser.keys('Escape');
	await browser.pause(200);
}

describe(`${pluginId} smoke and E2E`, function () {
	before(async function () {
		await setPro(false);
		await seedVaultNotes();
		await obsidianPage.openFile('Finance/Dashboard.md');
	});

	after(async function () {
		await closeAnyModal();
		await setPro(false);
	});

	it('is enabled and reloads with no console errors', async function () {
		const state = await reloadPlugin(pluginId);
		expect(state).toEqual({ enabled: true, reloaded: true, errors: [] });
	});

	it('renders the plugin settings tab with free and Pro controls without error', async function () {
		const text = await browser.executeObsidian(async ({ app }, id) => {
			const setting = (
				app as unknown as {
					setting: { open(): void; openTabById(tabId: string): void; close(): void };
				}
			).setting;
			setting.open();
			setting.openTabById(id);
			try {
				for (let i = 0; i < 40; i += 1) {
					const el = activeDocument.querySelector('.modal.mod-settings .vertical-tab-content, .vertical-tab-content');
					const t = el?.textContent ?? '';
					if (t.includes('Default row limit') && t.includes('Pro')) return t;
					await new Promise((r) => setTimeout(r, 100));
				}
				const el = activeDocument.querySelector('.modal.mod-settings .vertical-tab-content, .vertical-tab-content');
				return el?.textContent ?? '';
			} finally {
				setting.close();
			}
		}, pluginId);
		expect(text).toContain('Default row limit');
		expect(text).toContain('Auto-refresh live code blocks');
		expect(text).toContain('Default export format');
		expect(text).toContain('Default summary chart type');
		expect(text).toContain('Pro');
	});

	it('renders the live md-table-query code block in Reading View for active folder tables', async function () {
		await setPro(false);
		await obsidianPage.openFile('Finance/Dashboard.md');
		await browser.executeObsidian(async ({ app }) => {
			const leaf = app.workspace.getMostRecentLeaf();
			if (leaf) {
				const state = leaf.getViewState();
				await leaf.setViewState({ ...state, state: { ...(state.state ?? {}), mode: 'preview' } });
			}
		});

		await browser.waitUntil(
			async () => {
				const txt = await browser.execute(() => document.querySelector('.mtq-codeblock')?.textContent ?? '');
				return txt.includes('Cloud cluster') && txt.includes('$420');
			},
			{ timeout: 5000, timeoutMsg: 'Live md-table-query code block did not render in Reading View' },
		);

		const blockText = await browser.execute(() => document.querySelector('.mtq-codeblock')?.textContent ?? '');
		expect(blockText).toContain('Cloud cluster');
		expect(blockText).toContain('Build runners');
		expect(blockText).not.toContain('Design seats');
		expect(blockText).not.toContain('Analytics DB');
	});

	it('opens Table query explorer in free mode, queries active folder, and shows /pro/go upgrade card', async function () {
		await setPro(false);
		await obsidianPage.openFile('Finance/Dashboard.md');
		await browser.executeObsidianCommand(`${pluginId}:open-query-explorer`);
		await browser.$('.modal .mtq-modal').waitForExist({ timeout: 5000 });

		await browser.waitUntil(
			async () => {
				const txt = await browser.execute(() => document.querySelector('.modal .mtq-modal')?.textContent ?? '');
				return txt.includes('Cloud cluster') && txt.includes('Upgrade to Pro');
			},
			{ timeout: 5000, timeoutMsg: 'Query explorer did not render active folder rows and Pro upgrade card' },
		);

		const upgradeHref = await browser.execute(
			() => document.querySelector<HTMLAnchorElement>('.modal .mtq-pro-upgrade-link')?.href ?? '',
		);
		expect(upgradeHref).toContain('https://notemods.com/pro/go?p=markdown-table-query&s=explorer-modal');

		const modalText = await browser.execute(() => document.querySelector('.modal .mtq-modal')?.textContent ?? '');
		expect(modalText).toContain('Cloud cluster');
		expect(modalText).not.toContain('Analytics DB');
		await closeAnyModal();
	});

	it('runs Pro cross-vault GROUP BY, inline SVG bar chart, and saved templates when Pro is active', async function () {
		await setPro(true);
		await obsidianPage.openFile('Finance/Dashboard.md');
		await browser.executeObsidianCommand(`${pluginId}:open-query-explorer`);
		await browser.$('.modal .mtq-modal').waitForExist({ timeout: 5000 });

		const proQuery =
			'FROM *\nGROUP BY Category\nSELECT Category, COUNT(*) AS Items, SUM(Amount) AS Total\nSORT Total DESC\nVIEW CHART BAR Category, Total';
		await browser.execute((q: string) => {
			const ta = document.querySelector<HTMLTextAreaElement>('.modal .mtq-query-input');
			if (ta) {
				ta.value = q;
				ta.dispatchEvent(new Event('input', { bubbles: true }));
			}
		}, proQuery);

		const runBtn = await browser.$('.modal .mtq-toolbar button.mod-cta');
		await runBtn.click();

		await browser.waitUntil(
			async () => {
				const count = await browser.execute(() => document.querySelectorAll('.modal svg rect.mtq-chart-bar').length);
				return count >= 3;
			},
			{ timeout: 5000, timeoutMsg: 'Pro inline SVG bar chart did not render' },
		);

		const modalText = await browser.execute(() => document.querySelector('.modal .mtq-modal')?.textContent ?? '');
		expect(modalText).toContain('Infrastructure');
		expect(modalText).toContain('990');
		await closeAnyModal();

		await browser.executeObsidianCommand(`${pluginId}:open-saved-templates`);
		await browser.$('.modal .mtq-template-list').waitForExist({ timeout: 5000 });
		const tplText = await browser.execute(() => document.querySelector('.modal .mtq-template-list')?.textContent ?? '');
		expect(tplText).toContain('Category spend summary');
		await closeAnyModal();
	});
});
