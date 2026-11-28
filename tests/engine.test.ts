import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
	compareTypedValues,
	evaluateTableQueryCase,
	executeTableQuery,
	exportResultToCsv,
	exportResultToJson,
	extractMarkdownTables,
	normalizeQueryTemplates,
	parseTableQuery,
	parseTypedValue,
	stripInlineMarkdown,
	type QueryNoteSource,
	type VectorCaseInput,
} from '../src/engine';

describe('markdown-table-query golden vectors', () => {
	it('passes all golden spec vectors when present', () => {
		const vectorPath = resolve(__dirname, '../../../packages/spec/vectors/markdown-table-query.json');
		if (!existsSync(vectorPath)) return;
		const vectors = JSON.parse(readFileSync(vectorPath, 'utf8')) as {
			cases: Array<{ name: string; args: unknown[]; expected: unknown }>;
		};
		for (const c of vectors.cases) {
			const [input] = c.args as [VectorCaseInput];
			const actual = evaluateTableQueryCase(input);
			expect(actual, c.name).toEqual(c.expected);
		}
	});
});

describe('GFM table extraction and inline markdown stripping', () => {
	it('handles escaped pipes, wikilinks, bold text, and duplicate headers', () => {
		const md = [
			'## Tasks',
			'',
			'| Task | Owner | Owner | Cost |',
			'| --- | --- | --- | ---: |',
			'| **Ship v1** | [[People/Ada\\|Ada]] | Backup | $1,250.50 |',
			'| Fix A\\|B | [Ben](https://example.invalid) | | 42% |',
		].join('\n');

		const tables = extractMarkdownTables(md, 'Work/Sprint.md');
		expect(tables).toHaveLength(1);
		expect(tables[0]!.headers).toEqual(['Task', 'Owner', 'Owner (2)', 'Cost']);
		expect(tables[0]!.rows[1]![0]).toBe('Fix A|B');
		expect(stripInlineMarkdown('**Ship v1**')).toBe('Ship v1');
		expect(stripInlineMarkdown('[[People/Ada|Ada]]')).toBe('Ada');
	});

	it('compares numbers, dates, booleans, and strings with type awareness', () => {
		expect(parseTypedValue('$1,250.50')).toMatchObject({ type: 'number', numValue: 1250.5 });
		expect(parseTypedValue('2026-11-26')).toMatchObject({ type: 'date' });
		expect(parseTypedValue('true')).toMatchObject({ type: 'boolean', boolValue: true });
		expect(compareTypedValues('$20', '$100')).toBeLessThan(0);
		expect(compareTypedValues('2026-09-02', '2026-10-01')).toBeLessThan(0);
		expect(compareTypedValues('', 'Alpha')).toBeGreaterThan(0);
	});
});

describe('query DSL operators, LEFT JOIN, and exports', () => {
	const sources: QueryNoteSource[] = [
		{
			path: 'Projects/Tasks.md',
			content: [
				'| Task | Status | Owner | Hours | Due |',
				'| --- | --- | --- | ---: | --- |',
				'| Build parser | Done | Ada | 8 | 2026-11-01 |',
				'| Write docs | Open | Ben | 4 | 2026-11-10 |',
				'| Audit lint | Open | Ghost | 2 | 2026-11-05 |',
				'| Backlog item | | Ada | 1 | |',
			].join('\n'),
		},
		{
			path: 'People/Team.md',
			content: [
				'| Name | Team |',
				'| --- | --- |',
				'| Ada | Core |',
				'| Ben | Docs |',
			].join('\n'),
		},
	];

	it('supports IN, CONTAINS, STARTS WITH, IS EMPTY, and OR precedence', () => {
		const q = parseTableQuery(
			'FROM .\nWHERE Status IN ("Done", "Open") AND Task CONTAINS "docs" OR Status IS EMPTY\nSELECT Task, Status\nSORT Task ASC',
		);
		const res = executeTableQuery(q, sources, { activeFolder: 'Projects', isPro: false });
		expect(res.errors).toEqual([]);
		expect(res.rows.map((r) => r.cells.Task)).toEqual(['Backlog item', 'Write docs']);
	});

	it('supports LEFT JOIN in Pro mode preserving unmatched left rows', () => {
		const q = parseTableQuery(
			'FROM Projects\nLEFT JOIN "People/Team.md" ON Owner = Name\nSELECT Task, Owner, Team\nSORT Task ASC',
		);
		const res = executeTableQuery(q, sources, { activeFolder: 'Projects', isPro: true });
		expect(res.errors).toEqual([]);
		const ghost = res.rows.find((r) => r.cells.Owner === 'Ghost');
		expect(ghost?.cells.Team).toBe('');
		expect(res.rows).toHaveLength(4);
	});

	it('supports MIN and MAX aggregates and JSON/CSV export', () => {
		const q = parseTableQuery(
			'FROM *\nWHERE Hours IS NOT EMPTY\nGROUP BY Owner\nSELECT Owner, MIN(Hours) AS MinH, MAX(Hours) AS MaxH\nSORT Owner ASC',
		);
		const res = executeTableQuery(q, sources, { activeFolder: 'Projects', isPro: true });
		expect(res.rows.map((r) => [r.cells.Owner, r.cells.MinH, r.cells.MaxH])).toEqual([
			['Ada', '1', '8'],
			['Ben', '4', '4'],
			['Ghost', '2', '2'],
		]);

		const json = JSON.parse(exportResultToJson(res)) as Array<Record<string, string>>;
		expect(json[0]).toEqual({ Owner: 'Ada', MinH: '1', MaxH: '8' });
		expect(exportResultToCsv(res)).toContain('Owner,MinH,MaxH\nAda,1,8');
	});

	it('reports syntax errors cleanly and normalizes saved templates', () => {
		const bad = parseTableQuery('BOGUS CLAUSE HERE\nLIMIT 0');
		expect(bad.errors.length).toBeGreaterThanOrEqual(2);
		expect(normalizeQueryTemplates(undefined).length).toBeGreaterThanOrEqual(3);
		expect(normalizeQueryTemplates([{ id: 'x', name: 'T', query: 'FROM .' }])).toHaveLength(1);
	});

	it('supports 1-hyphen GFM separators, ANDs multiple WHERE clauses, scopes active-folder single-note FROM, and excludes non-numeric text from numeric range filters', () => {
		const md = '| A | Amount |\n| - | -: |\n| Valid | $200 |\n| Unknown | TBD |\n| Small | $50 |\n';
		const tables = extractMarkdownTables(md, 'Finance/Q3.md');
		expect(tables).toHaveLength(1);
		expect(tables[0]!.rows).toHaveLength(3);

		const q = parseTableQuery(
			'FROM "Finance/Q3.md"\nWHERE Amount > 100\nWHERE A != "Small"\nSELECT A, Amount',
		);
		const res = executeTableQuery(
			q,
			[
				{ path: 'Finance/Q3.md', content: md },
				{ path: 'Finance/Other.md', content: '| A | Amount |\n| - | -: |\n| Other | $500 |\n' },
			],
			{ activeFolder: 'Finance', isPro: false },
		);
		expect(res.blockedProFeatures).toEqual([]);
		expect(res.rows.map((r) => r.cells.A)).toEqual(['Valid']);
	});

	it('classifies top-level other folders as cross-vault in free mode, handles quoted keywords, and evaluates parenthesized WHERE groups', () => {
		const crossQ = parseTableQuery('FROM Ops\nSELECT Item');
		const crossRes = executeTableQuery(
			crossQ,
			[
				{ path: 'Finance/Q3.md', content: '| Item |\n| --- |\n| Local |\n' },
				{ path: 'Ops/Q4.md', content: '| Item |\n| --- |\n| Remote |\n' },
			],
			{ activeFolder: 'Finance', isPro: false },
		);
		expect(crossRes.blockedProFeatures).toEqual(['cross-vault']);
		expect(crossRes.rows.map((r) => r.cells.Item)).toEqual(['Local']);

		const parenQ = parseTableQuery(
			'FROM .\nWHERE (Note = "Contains sugar" OR Title = "Work in (Q3)") AND Active = true\nSELECT Title',
		);
		const parenRes = executeTableQuery(
			parenQ,
			[
				{
					path: 'Finance/Items.md',
					content:
						'| Title | Note | Active |\n| --- | --- | --- |\n| Tea | Contains sugar | true |\n| Work in (Q3) | Plain | true |\n| Coffee | Contains sugar | false |\n',
				},
			],
			{ activeFolder: 'Finance', isPro: false },
		);
		expect(parenRes.errors).toEqual([]);
		expect(parenRes.rows.map((r) => r.cells.Title)).toEqual(['Tea', 'Work in (Q3)']);

		const badParen = parseTableQuery('WHERE (A = 1 AND B = 2');
		expect(badParen.errors.length).toBeGreaterThanOrEqual(1);
	});

	it('handles horizontal rule on line 1, quoted JOIN/AS keywords, and aliased _file link columns', () => {
		const hrNote = '---\n\n| Item | Value |\n| --- | ---: |\n| Widget | 10 |\n';
		expect(extractMarkdownTables(hrNote, 'HR.md')).toHaveLength(1);

		const q = parseTableQuery(
			'FROM *\nJOIN "Notes on Team.md" ON Owner = Name\nSELECT "Revenue as USD" AS Rev, _file AS Note',
		);
		expect(q.errors).toEqual([]);
		expect(q.joins[0]?.target).toBe('Notes on Team.md');
		const res = executeTableQuery(
			q,
			[
				{
					path: 'Finance/Sales.md',
					content: '| Owner | Revenue as USD |\n| --- | ---: |\n| Ada | $500 |\n',
				},
				{
					path: 'Notes on Team.md',
					content: '| Name | Role |\n| --- | --- |\n| Ada | Lead |\n',
				},
			],
			{ activeFolder: 'Finance', isPro: true },
		);
		expect(res.columns).toEqual(['Rev', 'Note']);
		expect(res.fileLinkColumns).toEqual(['Note']);
		expect(res.rows[0]?.cells.Rev).toBe('$500');

		// Two horizontal rules with a table between them must not be skipped as frontmatter
		const twoHr = '---\n\n| K | V |\n| --- | ---: |\n| A | 1 |\n\n---\n';
		expect(extractMarkdownTables(twoHr, 'TwoHR.md')).toHaveLength(1);

		// Dangling OR reports error; compact (A=1)AND(B=2) and SUM("Cost (USD)") parse cleanly
		expect(parseTableQuery('WHERE A = 1 OR').errors.length).toBeGreaterThanOrEqual(1);
		const compact = parseTableQuery('WHERE (A = 1)AND(B = 2)\nSELECT SUM("Cost (USD)") AS Total');
		expect(compact.errors).toEqual([]);
		expect(compact.select[0]).toMatchObject({ aggregate: 'SUM', column: 'Cost (USD)', alias: 'Total' });
	});
});
