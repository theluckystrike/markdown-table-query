import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { missingGates, whatProModel, whatProUrl } from '../src/license/github-obsidian';
import { PRO_FEATURES } from '../src/pro-features';
import { PRO_UI, SPONSORS, proUpgradeUrl } from '../src/pro';
import { SAMPLE_SOURCES, whatProFeatures } from '../src/what-pro';
import manifest from '../manifest.json';

const ROOT = join(import.meta.dirname, '..');
const read = (file: string): string | null => {
	try {
		return readFileSync(join(ROOT, file), 'utf8');
	} catch {
		return null;
	}
};
const demo = (id: string): HTMLElement => {
	const el = document.createElement('div');
	const f = whatProFeatures().find((x) => x.id === id);
	if (!f) throw new Error(`no feature ${id}`);
	f.demo(el);
	return el;
};

describe('What Pro adds: feature list', () => {
	it('lists the 4 Pro features of the plugin, one line each', () => {
		expect(PRO_FEATURES.map((f) => f.id)).toEqual([
			'group-aggregate',
			'multi-table-join',
			'export-data',
			'chart-and-templates',
		]);
		for (const f of PRO_FEATURES) expect(f.line).toMatch(/^[A-Z].{20,160}\.$/);
		expect(whatProFeatures().map((f) => f.line)).toEqual(PRO_FEATURES.map((f) => f.line));
	});

	it('each listed feature has its Pro gate in src', () => {
		expect(missingGates(PRO_FEATURES, read)).toEqual([]);
	});

	it('negative control: a listed feature without a gate in src fails the gate check', () => {
		const ghost = {
			id: 'ghost',
			line: 'Sync Markdown tables to a remote cloud database.',
			gate: { file: 'src/main.ts', text: "proNotice('Cloud table sync')" },
		};
		expect(missingGates([...PRO_FEATURES, ghost], read)).toEqual(['ghost']);
	});

	it('the README Pro section has the same lines and the same price text', () => {
		const readme = read('README.md') ?? '';
		const section = readme.slice(readme.indexOf('\n## Pro\n'));
		expect(section.startsWith('\n## Pro\n')).toBe(true);
		for (const f of PRO_FEATURES) expect(section).toContain(`\n- ${f.line}\n`);
		expect(section).toContain(PRO_UI.priceText);
	});
});

describe('What Pro adds: price, upgrade URL and button', () => {
	it('the Sponsor $15 once button opens the one-time tab with metadata_source=<plugin id>-whatpro', () => {
		const m = whatProModel(null, { pluginId: manifest.id, features: whatProFeatures(), priceText: PRO_UI.priceText }, SPONSORS);
		expect(m.sponsorText).toBe('Sponsor $15 once');
		expect(m.sponsorUrl).toBe(whatProUrl(SPONSORS, manifest.id));
		expect(m.priceText).toBe(PRO_UI.priceText);
	});

	it('builds contextual upgrade URLs routed via /pro/go', () => {
		expect(proUpgradeUrl('explorer-modal')).toBe('https://notemods.com/pro/go?p=markdown-table-query&s=explorer-modal');
		expect(proUpgradeUrl('codeblock')).toBe('https://notemods.com/pro/go?p=markdown-table-query&s=codeblock');
	});
});

describe('What Pro adds: demos on sample notes', () => {
	const codes = (el: HTMLElement): string[] => Array.from(el.querySelectorAll('code')).map((c) => c.textContent ?? '');

	it('group-aggregate: aggregates Category totals across Finance notes', () => {
		const out = codes(demo('group-aggregate'));
		expect(out[0]).toContain('Infrastructure: 3 items, sum 990');
		expect(out[0]).toContain('Software: 2 items, sum 300');
	});

	it('multi-table-join: joins Expenses with Directory/Team', () => {
		const out = codes(demo('multi-table-join'));
		expect(out[0]).toContain('Cloud cluster · Ada (Platform)');
	});

	it('export-data: formats RFC-4180 CSV preview', () => {
		const out = codes(demo('export-data'));
		expect(out[0]).toContain('Category,Items,Total');
		expect(out[0]).toContain('Infrastructure,3,990');
	});

	it('chart-and-templates: renders inline SVG bar chart', () => {
		const el = demo('chart-and-templates');
		expect(el.querySelectorAll('svg rect.mtq-chart-bar').length).toBeGreaterThanOrEqual(3);
	});

	it('the demos do not mutate sample sources', () => {
		const before = JSON.stringify(SAMPLE_SOURCES);
		for (const f of whatProFeatures()) f.demo(document.createElement('div'));
		expect(JSON.stringify(SAMPLE_SOURCES)).toBe(before);
	});
});

describe('What Pro adds: entry points', () => {
	const main = read('src/main.ts') ?? '';
	it('has one command and opens the window only from a user action', () => {
		expect(main).toContain("id: 'what-pro-adds'");
		const start = main.indexOf('async onload()');
		const end = main.indexOf('onunload()', start);
		const onload = main.slice(start, end);
		expect(onload.match(/openWhatPro\(\)/g)).toHaveLength(2);
		expect(onload).toContain('bindWhatPro(() => this.openWhatPro());');
	});
	it('has the settings button and the notice link', () => {
		expect(read('src/settings.ts')).toContain('sponsorsSettingItemsWithWhatPro(this.plugin.pro, PRO_UI, () => this.plugin.openWhatPro())');
		expect(read('src/pro.ts')).toContain('showProNoticeWithWhatPro(manager, lead, () => whatPro?.());');
	});
});
