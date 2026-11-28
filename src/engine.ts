/**
 * Pure Markdown Table Query engine: GFM table extraction, query DSL parsing,
 * type-aware filtering/sorting, cross-vault GROUP BY aggregations, multi-table joins,
 * CSV/JSON export, and chart data preparation. Zero Obsidian or DOM dependencies.
 */

export type CellType = 'number' | 'date' | 'boolean' | 'string' | 'empty';

export interface ParsedTable {
	/** Vault-relative path of the source note. */
	filePath: string;
	/** Basename of the note without .md extension. */
	fileName: string;
	/** Vault-relative folder path ("" for vault root). */
	folder: string;
	/** Nearest preceding Markdown heading, if any. */
	heading: string;
	/** 1-based index of this table inside the note. */
	tableIndex: number;
	/** Normalized header column names. */
	headers: string[];
	/** Raw cell rows aligned to headers. */
	rows: string[][];
}

export interface TableRowRecord {
	/** Original cell values keyed by header name (plus virtual _file, _path, _folder, _heading, _table). */
	cells: Record<string, string>;
	/** Vault-relative source path for clickable note links. */
	sourcePath: string;
	/** Display name of the source note. */
	sourceFile: string;
}

export type CompareOperator =
	| '='
	| '!='
	| '>'
	| '>='
	| '<'
	| '<='
	| 'CONTAINS'
	| 'NOT CONTAINS'
	| 'STARTS WITH'
	| 'ENDS WITH'
	| 'IN'
	| 'IS EMPTY'
	| 'IS NOT EMPTY';

export interface WhereCondition {
	column: string;
	operator: CompareOperator;
	value: string;
	listValues?: string[];
}

export interface JoinClause {
	type: 'INNER' | 'LEFT';
	target: string;
	leftColumn: string;
	rightColumn: string;
}

export type AggregateFunc = 'COUNT' | 'SUM' | 'AVG' | 'MIN' | 'MAX';

export interface SelectItem {
	raw: string;
	column: string;
	aggregate?: AggregateFunc;
	alias: string;
}

export interface SortSpec {
	column: string;
	direction: 'ASC' | 'DESC';
}

export type ViewMode = 'table' | 'chart-bar' | 'chart-line';

export type ProClauseKind = 'cross-vault' | 'group-by' | 'join' | 'chart';

export type WhereExpr =
	| { kind: 'cond'; cond: WhereCondition }
	| { kind: 'and'; items: WhereExpr[] }
	| { kind: 'or'; items: WhereExpr[] };

export interface ParsedQuery {
	/** Raw source query text. */
	raw: string;
	/** Source folders/paths from FROM clause. Empty means active folder ("."). */
	fromTargets: string[];
	/** True when FROM explicitly requests "*" (entire vault). */
	fromAllVault: boolean;
	/** Optional JOIN clauses (Pro). */
	joins: JoinClause[];
	/** Conjunction (AND) of WHERE clauses, each supporting parentheses, AND, and OR. */
	whereClauses: WhereExpr[];
	/** Optional GROUP BY columns (Pro). */
	groupBy: string[];
	/** Conjunction (AND) of HAVING clauses, each supporting parentheses, AND, and OR (Pro). */
	havingClauses: WhereExpr[];
	/** SELECT projection items. Empty means "*". */
	select: SelectItem[];
	/** Multi-column sort specification. */
	sort: SortSpec[];
	/** Optional maximum row count. */
	limit: number | null;
	/** Display mode: table (Free), chart-bar or chart-line (Pro). */
	view: ViewMode;
	/** Optional explicit X-axis column for chart view. */
	chartLabelColumn: string;
	/** Optional explicit Y-axis column for chart view. */
	chartValueColumn: string;
	/** Parse errors, if any. */
	errors: string[];
}

export interface QueryNoteSource {
	path: string;
	content: string;
}

export interface QueryExecutionOptions {
	/** Active note's folder path ("" for vault root). */
	activeFolder: string;
	/** Whether Pro features are unlocked. */
	isPro: boolean;
	/** Default row cap when LIMIT is omitted. */
	defaultLimit?: number;
	/** Whether SELECT * appends the virtual _file column (default true). */
	includeSourceColumn?: boolean;
}

export interface ChartPoint {
	label: string;
	value: number;
}

export interface ChartSeries {
	kind: 'bar' | 'line';
	labelColumn: string;
	valueColumn: string;
	points: ChartPoint[];
	minValue: number;
	maxValue: number;
}

export interface QueryResult {
	columns: string[];
	/** Output column names that correspond to the source note (_file) and should render as clickable note links. */
	fileLinkColumns: string[];
	rows: TableRowRecord[];
	totalMatched: number;
	scannedNotes: number;
	scannedTables: number;
	view: ViewMode;
	chart: ChartSeries | null;
	errors: string[];
	/** Pro clauses encountered while running in free mode. */
	blockedProFeatures: ProClauseKind[];
	/** Non-fatal informational notes. */
	notices: string[];
}

export interface SavedQueryTemplate {
	id: string;
	name: string;
	description: string;
	query: string;
}

export const DEFAULT_QUERY_TEMPLATES: SavedQueryTemplate[] = [
	{
		id: 'active-folder-overview',
		name: 'Active folder table overview',
		description: 'List all rows from Markdown tables in the current folder sorted by source note.',
		query: 'FROM .\nSELECT *\nSORT _file ASC\nLIMIT 100',
	},
	{
		id: 'group-sum-by-category',
		name: 'Category spend summary (Pro)',
		description: 'Aggregate Amount by Category across the entire vault with a bar chart.',
		query: 'FROM *\nGROUP BY Category\nSELECT Category, COUNT(*) AS Items, SUM(Amount) AS Total, AVG(Amount) AS Average\nSORT Total DESC\nVIEW CHART BAR Category, Total',
	},
	{
		id: 'join-projects-owners',
		name: 'Join tasks with owners (Pro)',
		description: 'Combine project tables with a People table on Owner across notes.',
		query: 'FROM *\nJOIN "Team" ON Owner = Name\nSELECT Task, Owner, Role, Status, Hours\nSORT Hours DESC',
	},
];

const MAX_SAFE_LIMIT = 5000;

/** Extracts the folder portion of a vault-relative path ("" for root files). */
export function getFolderPath(filePath: string): string {
	const norm = filePath.replace(/\\/g, '/').replace(/^\/+/, '');
	const idx = norm.lastIndexOf('/');
	return idx === -1 ? '' : norm.slice(0, idx);
}

/** Extracts the basename without .md extension. */
export function getFileBaseName(filePath: string): string {
	const norm = filePath.replace(/\\/g, '/');
	const slash = norm.lastIndexOf('/');
	const base = slash === -1 ? norm : norm.slice(slash + 1);
	return base.toLowerCase().endsWith('.md') ? base.slice(0, -3) : base;
}

/** Strips basic inline Markdown wrappers so numeric/date/text comparisons work on formatted cells. */
export function stripInlineMarkdown(raw: string): string {
	let s = raw.trim();
	// Wikilinks: [[Target|Alias]] -> Alias, [[Target]] -> Target
	s = s.replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2');
	s = s.replace(/\[\[([^\]]+)\]\]/g, '$1');
	// Markdown links: [Label](url) -> Label
	s = s.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
	// Inline code, bold, italic, strikethrough
	s = s.replace(/`([^`]+)`/g, '$1');
	s = s.replace(/\*\*([^*]+)\*\*/g, '$1');
	s = s.replace(/__([^_]+)__/g, '$1');
	s = s.replace(/\*([^*]+)\*/g, '$1');
	s = s.replace(/~~([^~]+)~~/g, '$1');
	return s.trim();
}

export interface TypedValue {
	type: CellType;
	numValue?: number;
	dateMs?: number;
	boolValue?: boolean;
	strValue: string;
}

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?$/;
const NUMERIC_RE = /^(?:[$€£¥]\s*)?[+-]?(?:[$€£¥]\s*)?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?:\s*[$€£¥%])?$/;

/** Parses a cell string into a typed comparable value (number, ISO date, boolean, string, or empty). */
export function parseTypedValue(raw: string): TypedValue {
	const clean = stripInlineMarkdown(raw);
	if (clean === '') {
		return { type: 'empty', strValue: '' };
	}

	const lower = clean.toLowerCase();
	if (lower === 'true' || lower === 'false') {
		return { type: 'boolean', boolValue: lower === 'true', strValue: lower };
	}

	const dateMatch = ISO_DATE_RE.exec(clean);
	if (dateMatch) {
		const year = Number(dateMatch[1]);
		const month = Number(dateMatch[2]);
		const day = Number(dateMatch[3]);
		const hour = dateMatch[4] ? Number(dateMatch[4]) : 0;
		const min = dateMatch[5] ? Number(dateMatch[5]) : 0;
		const sec = dateMatch[6] ? Number(dateMatch[6]) : 0;
		if (
			month >= 1 &&
			month <= 12 &&
			day >= 1 &&
			day <= 31 &&
			hour <= 23 &&
			min <= 59 &&
			sec <= 59
		) {
			const ms = Date.UTC(year, month - 1, day, hour, min, sec);
			const check = new Date(ms);
			if (
				Number.isFinite(ms) &&
				check.getUTCFullYear() === year &&
				check.getUTCMonth() === month - 1 &&
				check.getUTCDate() === day
			) {
				return { type: 'date', dateMs: ms, strValue: clean };
			}
		}
	}

	if (NUMERIC_RE.test(clean)) {
		const stripped = clean.replace(/[$€£¥,\s%]/g, '');
		const num = Number(stripped);
		if (Number.isFinite(num)) {
			return { type: 'number', numValue: num, strValue: clean };
		}
	}

	return { type: 'string', strValue: clean };
}

/** Compares two raw cell values with type awareness (numbers, ISO dates, booleans, then natural string order). */
export function compareTypedValues(aRaw: string, bRaw: string): number {
	const a = parseTypedValue(aRaw);
	const b = parseTypedValue(bRaw);

	if (a.type === 'empty' && b.type === 'empty') return 0;
	if (a.type === 'empty') return 1;
	if (b.type === 'empty') return -1;

	if (a.type === 'number' && b.type === 'number') {
		return (a.numValue ?? 0) - (b.numValue ?? 0);
	}
	if (a.type === 'date' && b.type === 'date') {
		return (a.dateMs ?? 0) - (b.dateMs ?? 0);
	}
	if (a.type === 'boolean' && b.type === 'boolean') {
		return Number(a.boolValue) - Number(b.boolValue);
	}

	return a.strValue.localeCompare(b.strValue, undefined, { numeric: true, sensitivity: 'base' });
}

/** Compares two raw cell values for sorting, always keeping empty cells at the bottom for both ASC and DESC. */
export function compareForSort(aRaw: string, bRaw: string, direction: 'ASC' | 'DESC'): number {
	const a = parseTypedValue(aRaw);
	const b = parseTypedValue(bRaw);
	if (a.type === 'empty' && b.type === 'empty') return 0;
	if (a.type === 'empty') return 1;
	if (b.type === 'empty') return -1;
	const cmp = compareTypedValues(aRaw, bRaw);
	return direction === 'DESC' ? -cmp : cmp;
}

/** Returns true when character at idx is preceded by an odd number of backslashes. */
function isEscaped(str: string, idx: number): boolean {
	let backslashes = 0;
	for (let k = idx - 1; k >= 0 && str[k] === '\\'; k -= 1) {
		backslashes += 1;
	}
	return backslashes % 2 === 1;
}

/** Extracts the first non-empty md-table-query fenced code block body from a Markdown note, skipping nested fences. */
export function extractFirstQueryBlock(content: string): string | null {
	const lines = content.replace(/\r\n/g, '\n').split('\n');
	let inOtherFence = false;
	let otherChar = '';
	let otherLen = 0;

	for (let i = 0; i < lines.length; i += 1) {
		const trimmed = lines[i]!.trim();
		if (inOtherFence) {
			const closeOther = /^(`{3,}|~{3,})\s*$/.exec(trimmed);
			if (closeOther && closeOther[1]![0] === otherChar && closeOther[1]!.length >= otherLen) {
				inOtherFence = false;
			}
			continue;
		}

		const openQuery = /^(`{3,}|~{3,})\s*md-table-query\s*$/i.exec(trimmed);
		if (openQuery) {
			const marker = openQuery[1]!;
			const fChar = marker[0]!;
			const fLen = marker.length;
			const body: string[] = [];
			let j = i + 1;
			for (; j < lines.length; j += 1) {
				const close = /^(`{3,}|~{3,})\s*$/.exec(lines[j]!.trim());
				if (close && close[1]![0] === fChar && close[1]!.length >= fLen) {
					break;
				}
				body.push(lines[j]!);
			}
			const text = body.join('\n').trim();
			if (text) return text;
			i = j;
			continue;
		}

		const openAny = /^(`{3,}|~{3,})/.exec(trimmed);
		if (openAny) {
			const marker = openAny[1]!;
			const info = trimmed.slice(marker.length);
			if (!(marker[0] === '`' && info.includes('`'))) {
				inOtherFence = true;
				otherChar = marker[0]!;
				otherLen = marker.length;
			}
		}
	}
	return null;
}

/** Splits a single GFM table line into trimmed cells, preserving escaped pipes (\|). */
export function splitTableRow(line: string): string[] {
	const trimmed = line.trim();
	const cells: string[] = [];
	let current = '';
	let i = 0;

	if (trimmed.startsWith('|')) i = 1;
	const end =
		trimmed.endsWith('|') && !isEscaped(trimmed, trimmed.length - 1) ? trimmed.length - 1 : trimmed.length;

	while (i < end) {
		const ch = trimmed[i]!;
		if (ch === '\\' && i + 1 < end && trimmed[i + 1] === '|') {
			current += '|';
			i += 2;
			continue;
		}
		if (ch === '|') {
			cells.push(current.trim());
			current = '';
			i += 1;
			continue;
		}
		current += ch;
		i += 1;
	}
	cells.push(current.trim());
	return cells;
}

const SEPARATOR_CELL_RE = /^:?-{1,}:?$/;

/** Returns true when a line is a valid GFM table delimiter row (e.g. | --- | :---: | ---: |). */
export function isTableSeparatorLine(line: string): boolean {
	const trimmed = line.trim();
	if (!trimmed.includes('|') || !trimmed.includes('-')) return false;
	const cells = splitTableRow(trimmed);
	if (cells.length === 0) return false;
	return cells.every((c) => SEPARATOR_CELL_RE.test(c.trim()));
}

/** Deduplicates and normalizes header names so every column has a unique non-empty key. */
function normalizeHeaders(rawHeaders: string[]): string[] {
	const seen = new Map<string, number>();
	return rawHeaders.map((h, idx) => {
		const base = stripInlineMarkdown(h) || `Column ${idx + 1}`;
		const key = base.toLowerCase();
		const count = seen.get(key) ?? 0;
		seen.set(key, count + 1);
		return count === 0 ? base : `${base} (${count + 1})`;
	});
}

/** Extracts all GFM Markdown tables from a note, skipping YAML frontmatter and fenced code blocks. */
export function extractMarkdownTables(content: string, filePath: string): ParsedTable[] {
	const lines = content.replace(/\r\n/g, '\n').split('\n');
	const tables: ParsedTable[] = [];
	const fileName = getFileBaseName(filePath);
	const folder = getFolderPath(filePath);

	let i = 0;
	// Skip leading YAML frontmatter only when a closing delimiter exists and inner lines look like YAML
	if (lines[0]?.trim() === '---') {
		let closeIdx = -1;
		for (let j = 1; j < lines.length; j += 1) {
			const t = lines[j]?.trim();
			if (t === '---' || t === '...') {
				closeIdx = j;
				break;
			}
		}
		if (closeIdx > 1) {
			const bodyLines = lines.slice(1, closeIdx);
			const looksLikeYaml = bodyLines.every((l) => {
				const trimmedLine = l.trim();
				if (trimmedLine === '' || trimmedLine.startsWith('#')) return true;
				if (trimmedLine.startsWith('|')) return false;
				if (/^(?:["'][^"']+["']|[^|:#\s][^|:#]*?)\s*:/.test(trimmedLine)) return true;
				if (/^\s+/.test(l) || trimmedLine.startsWith('- ')) return true;
				return false;
			});
			if (looksLikeYaml) {
				i = closeIdx + 1;
			}
		}
	}

	let inFence = false;
	let fenceChar = '';
	let fenceLen = 0;
	let currentHeading = '';
	let tableCount = 0;

	while (i < lines.length) {
		const line = lines[i] ?? '';
		const trimmed = line.trim();

		// Track fenced code blocks (``` or ~~~); CommonMark forbids backticks in backtick fence info strings
		if (!inFence) {
			const openFence = /^(`{3,}|~{3,})/.exec(trimmed);
			if (openFence) {
				const marker = openFence[1]!;
				const info = trimmed.slice(marker.length);
				if (!(marker[0] === '`' && info.includes('`'))) {
					inFence = true;
					fenceChar = marker[0]!;
					fenceLen = marker.length;
					i += 1;
					continue;
				}
			}
		} else {
			const closeFence = /^(`{3,}|~{3,})\s*$/.exec(trimmed);
			if (closeFence && closeFence[1]![0] === fenceChar && closeFence[1]!.length >= fenceLen) {
				inFence = false;
			}
			i += 1;
			continue;
		}

		// Track nearest Markdown heading
		const headingMatch = /^#{1,6}\s+(.+)$/.exec(trimmed);
		if (headingMatch) {
			currentHeading = stripInlineMarkdown(headingMatch[1]!.replace(/\s+#+\s*$/, ''));
			i += 1;
			continue;
		}

		// Detect GFM table: header row with pipe followed by valid separator row
		if (
			trimmed.includes('|') &&
			i + 1 < lines.length &&
			isTableSeparatorLine(lines[i + 1]!)
		) {
			const rawHeaders = splitTableRow(trimmed);
			const sepCells = splitTableRow(lines[i + 1]!);
			if (rawHeaders.length >= 1 && rawHeaders.length === sepCells.length) {
				const headers = normalizeHeaders(rawHeaders);
				const rows: string[][] = [];
				i += 2;

				while (i < lines.length) {
					const rowLine = lines[i] ?? '';
					const rowTrim = rowLine.trim();
					if (rowTrim === '' || !rowTrim.includes('|')) break;
					if (/^(`{3,}|~{3,})/.test(rowTrim) || /^#{1,6}\s/.test(rowTrim)) break;
					const cells = splitTableRow(rowTrim);
					const padded = headers.map((_, colIdx) => cells[colIdx] ?? '');
					rows.push(padded);
					i += 1;
				}

				tableCount += 1;
				tables.push({
					filePath,
					fileName,
					folder,
					heading: currentHeading,
					tableIndex: tableCount,
					headers,
					rows,
				});
				continue;
			}
		}

		i += 1;
	}

	return tables;
}

/** Unquotes a single- or double-quoted literal or single-bracketed identifier (preserving [[Wikilinks]]). */
function unquote(raw: string): string {
	const s = raw.trim();
	if (s.length >= 2) {
		if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
			return s.slice(1, -1).replace(/\\(["'\\])/g, '$1');
		}
		if (s.startsWith('[') && s.endsWith(']') && !(s.startsWith('[[') && s.endsWith(']]'))) {
			return s.slice(1, -1).trim();
		}
	}
	return s;
}

/** Splits a comma-separated list while respecting quotes and parentheses. */
function splitTopLevelCommas(raw: string): string[] {
	const out: string[] = [];
	let cur = '';
	let quote = '';
	let depth = 0;

	for (let i = 0; i < raw.length; i += 1) {
		const ch = raw[i]!;
		if (quote) {
			cur += ch;
			if (ch === quote && !isEscaped(raw, i)) quote = '';
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
			cur += ch;
			continue;
		}
		if (ch === '(' || ch === '[') {
			depth += 1;
			cur += ch;
			continue;
		}
		if (ch === ')' || ch === ']') {
			depth = Math.max(0, depth - 1);
			cur += ch;
			continue;
		}
		if (ch === ',' && depth === 0) {
			if (cur.trim()) out.push(cur.trim());
			cur = '';
			continue;
		}
		cur += ch;
	}
	if (cur.trim()) out.push(cur.trim());
	return out;
}

/** Splits an expression by a top-level keyword (AND / OR) outside quotes and parentheses. */
function splitByKeyword(raw: string, keyword: 'AND' | 'OR'): string[] {
	const out: string[] = [];
	let cur = '';
	let quote = '';
	let depth = 0;
	const upper = raw.toUpperCase();
	const kwLen = keyword.length;
	let splitFound = false;

	for (let i = 0; i < raw.length; i += 1) {
		const ch = raw[i]!;
		if (quote) {
			cur += ch;
			if (ch === quote && !isEscaped(raw, i)) quote = '';
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
			cur += ch;
			continue;
		}
		if (ch === '(' || ch === '[') {
			depth += 1;
			cur += ch;
			continue;
		}
		if (ch === ')' || ch === ']') {
			depth = Math.max(0, depth - 1);
			cur += ch;
			continue;
		}

		if (depth === 0 && upper.slice(i, i + kwLen) === keyword) {
			const before = i === 0 ? ' ' : raw[i - 1]!;
			const after = i + kwLen >= raw.length ? ' ' : raw[i + kwLen]!;
			if ((/\s/.test(before) || before === ')') && (/\s/.test(after) || after === '(')) {
				splitFound = true;
				out.push(cur.trim());
				cur = '';
				i += kwLen - 1;
				continue;
			}
		}
		cur += ch;
	}
	if (splitFound) {
		out.push(cur.trim());
		return out;
	}
	return cur.trim() ? [cur.trim()] : [];
}

/** Finds the index of a top-level comparison operator outside quotes and brackets. */
function findComparisonOperator(raw: string): { index: number; op: string } | null {
	let quote = '';
	let depth = 0;
	for (let i = 0; i < raw.length; i += 1) {
		const ch = raw[i]!;
		if (quote) {
			if (ch === quote && !isEscaped(raw, i)) quote = '';
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
			continue;
		}
		if (ch === '(' || ch === '[') {
			depth += 1;
			continue;
		}
		if (ch === ')' || ch === ']') {
			depth = Math.max(0, depth - 1);
			continue;
		}
		if (depth !== 0) continue;
		const two = raw.slice(i, i + 2);
		if (two === '>=' || two === '<=' || two === '!=' || two === '<>') {
			return { index: i, op: two };
		}
		if (ch === '=' || ch === '>' || ch === '<') {
			return { index: i, op: ch };
		}
	}
	return null;
}

/** Finds a top-level keyword operator outside quotes and brackets. */
function findKeywordOperator(
	raw: string,
	keywords: readonly string[],
): { index: number; len: number; op: string } | null {
	let quote = '';
	let depth = 0;
	const upper = raw.toUpperCase();
	for (let i = 0; i < raw.length; i += 1) {
		const ch = raw[i]!;
		if (quote) {
			if (ch === quote && !isEscaped(raw, i)) quote = '';
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
			continue;
		}
		if (ch === '(' || ch === '[') {
			depth += 1;
			continue;
		}
		if (ch === ')' || ch === ']') {
			depth = Math.max(0, depth - 1);
			continue;
		}
		if (depth !== 0) continue;
		for (const kw of keywords) {
			if (upper.slice(i, i + kw.length) === kw) {
				const before = i === 0 ? ' ' : raw[i - 1]!;
				const after = i + kw.length >= raw.length ? ' ' : raw[i + kw.length]!;
				if (/\s/.test(before) && (/\s/.test(after) || after === '(')) {
					return { index: i, len: kw.length, op: kw };
				}
			}
		}
	}
	return null;
}

/** Returns true when raw is wrapped by a single matching pair of outer parentheses. */
function isWrappedInParens(raw: string): boolean {
	if (!raw.startsWith('(') || !raw.endsWith(')')) return false;
	let quote = '';
	let depth = 0;
	for (let i = 0; i < raw.length; i += 1) {
		const ch = raw[i]!;
		if (quote) {
			if (ch === quote && !isEscaped(raw, i)) quote = '';
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
			continue;
		}
		if (ch === '(') depth += 1;
		else if (ch === ')') {
			depth -= 1;
			if (depth === 0 && i < raw.length - 1) return false;
		}
	}
	return depth === 0;
}

/** Checks that parentheses are balanced outside quoted strings. */
function hasBalancedParens(raw: string): boolean {
	let quote = '';
	let depth = 0;
	for (let i = 0; i < raw.length; i += 1) {
		const ch = raw[i]!;
		if (quote) {
			if (ch === quote && !isEscaped(raw, i)) quote = '';
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
			continue;
		}
		if (ch === '(') depth += 1;
		else if (ch === ')') {
			depth -= 1;
			if (depth < 0) return false;
		}
	}
	return depth === 0;
}

/** Parses one WHERE or HAVING predicate into a WhereCondition (quote-aware, earliest top-level operator wins). */
function parseSingleCondition(raw: string, errors: string[]): WhereCondition | null {
	const s = raw.trim();
	if (!s) return null;

	const cmp = findComparisonOperator(s);
	const rawKw = findKeywordOperator(s, ['NOT CONTAINS', 'CONTAINS', 'STARTS WITH', 'ENDS WITH', 'IN']);
	const kw =
		rawKw && rawKw.op === 'IN' && !isWrappedInParens(s.slice(rawKw.index + rawKw.len).trim()) ? null : rawKw;

	if (!cmp && !kw) {
		const isNotEmpty = /^(.+?)\s+IS\s+NOT\s+EMPTY$/i.exec(s);
		if (isNotEmpty) {
			return { column: unquote(isNotEmpty[1]!), operator: 'IS NOT EMPTY', value: '' };
		}
		const isEmpty = /^(.+?)\s+IS\s+EMPTY$/i.exec(s);
		if (isEmpty) {
			return { column: unquote(isEmpty[1]!), operator: 'IS EMPTY', value: '' };
		}
	}

	const useKwFirst = kw !== null && (cmp === null || kw.index < cmp.index);
	if (useKwFirst) {
		const left = s.slice(0, kw.index).trim();
		const right = s.slice(kw.index + kw.len).trim();
		if (kw.op === 'IN') {
			if (left && isWrappedInParens(right)) {
				const inner = right.slice(1, -1);
				const items = splitTopLevelCommas(inner).map(unquote);
				return { column: unquote(left), operator: 'IN', value: inner.trim(), listValues: items };
			}
		} else if (left && right) {
			return { column: unquote(left), operator: kw.op as CompareOperator, value: unquote(right) };
		}
	} else if (cmp) {
		const left = s.slice(0, cmp.index).trim();
		const right = s.slice(cmp.index + cmp.op.length).trim();
		if (left && right) {
			const operator: CompareOperator = cmp.op === '<>' ? '!=' : (cmp.op as CompareOperator);
			return { column: unquote(left), operator, value: unquote(right) };
		}
	}

	errors.push(`Invalid filter condition: "${s}".`);
	return null;
}

/** Parses a WHERE or HAVING boolean expression supporting parentheses, AND, and OR. */
function parseConditionExpression(raw: string, errors: string[]): WhereExpr | null {
	let s = raw.trim();
	if (!s) return null;
	if (!hasBalancedParens(s)) {
		errors.push(`Unbalanced parentheses in filter expression: "${s}".`);
		return null;
	}
	while (isWrappedInParens(s)) {
		s = s.slice(1, -1).trim();
	}
	if (!s) return null;

	const orParts = splitByKeyword(s, 'OR');
	if (orParts.length > 1) {
		if (orParts.some((p) => p === '')) {
			errors.push(`Dangling OR operator in filter expression: "${s}".`);
			return null;
		}
		const children: WhereExpr[] = [];
		for (const part of orParts) {
			const child = parseConditionExpression(part, errors);
			if (child) children.push(child);
		}
		return children.length === 1 ? children[0]! : children.length > 1 ? { kind: 'or', items: children } : null;
	}

	const andParts = splitByKeyword(s, 'AND');
	if (andParts.length > 1) {
		if (andParts.some((p) => p === '')) {
			errors.push(`Dangling AND operator in filter expression: "${s}".`);
			return null;
		}
		const children: WhereExpr[] = [];
		for (const part of andParts) {
			const child = parseConditionExpression(part, errors);
			if (child) children.push(child);
		}
		return children.length === 1 ? children[0]! : children.length > 1 ? { kind: 'and', items: children } : null;
	}

	const cond = parseSingleCondition(s, errors);
	return cond ? { kind: 'cond', cond } : null;
}

/** Parses a SELECT item such as "SUM(Amount) AS Total" or "Status" (quote-aware). */
function parseSelectItem(raw: string, errors: string[]): SelectItem | null {
	const trimmed = raw.trim();
	if (!trimmed) return null;
	if (trimmed === '*') {
		return { raw: '*', column: '*', alias: '*' };
	}

	const aggPrefix = /^(COUNT|SUM|AVG|MIN|MAX)\s*\(/i.exec(trimmed);
	if (aggPrefix) {
		const openIdx = trimmed.indexOf('(');
		let quote = '';
		let depth = 0;
		let closeIdx = -1;
		for (let i = openIdx; i < trimmed.length; i += 1) {
			const ch = trimmed[i]!;
			if (quote) {
				if (ch === quote && !isEscaped(trimmed, i)) quote = '';
				continue;
			}
			if (ch === '"' || ch === "'") {
				quote = ch;
				continue;
			}
			if (ch === '(') depth += 1;
			else if (ch === ')') {
				depth -= 1;
				if (depth === 0) {
					closeIdx = i;
					break;
				}
			}
		}
		if (closeIdx !== -1) {
			const func = aggPrefix[1]!.toUpperCase() as AggregateFunc;
			const col = unquote(trimmed.slice(openIdx + 1, closeIdx));
			const tail = trimmed.slice(closeIdx + 1).trim();
			let alias = `${func}(${col})`;
			if (tail) {
				const tailAs = /^AS\s+(.+)$/i.exec(tail);
				if (tailAs) {
					alias = unquote(tailAs[1]!);
				} else {
					errors.push(`Invalid aggregate alias in SELECT: "${trimmed}".`);
					return null;
				}
			}
			return { raw: trimmed, column: col, aggregate: func, alias };
		}
	}

	const asKw = findKeywordOperator(trimmed, ['AS']);
	if (asKw) {
		const left = trimmed.slice(0, asKw.index).trim();
		const right = trimmed.slice(asKw.index + asKw.len).trim();
		if (left && right) {
			return { raw: trimmed, column: unquote(left), alias: unquote(right) };
		}
	}

	if (/^[A-Z]+\(/.test(trimmed.toUpperCase())) {
		errors.push(`Unsupported aggregate function in SELECT: "${trimmed}".`);
		return null;
	}

	const col = unquote(trimmed);
	return { raw: trimmed, column: col, alias: col };
}

/** Parses a Markdown Table Query DSL string into a structured ParsedQuery. */
export function parseTableQuery(source: string): ParsedQuery {
	const errors: string[] = [];
	const fromTargets: string[] = [];
	let fromAllVault = false;
	const joins: JoinClause[] = [];
	const whereClauses: WhereExpr[] = [];
	const groupBy: string[] = [];
	const havingClauses: WhereExpr[] = [];
	const select: SelectItem[] = [];
	const sort: SortSpec[] = [];
	let limit: number | null = null;
	let view: ViewMode = 'table';
	let chartLabelColumn = '';
	let chartValueColumn = '';

	const lines = source
		.replace(/\r\n/g, '\n')
		.split('\n')
		.map((l) => l.trim())
		.filter((l) => l.length > 0 && !l.startsWith('--') && !l.startsWith('//') && !l.startsWith('#'));

	// Merge continuation lines into clause lines
	const CLAUSE_START_RE = /^(FROM|LEFT\s+JOIN|INNER\s+JOIN|JOIN|WHERE|GROUP\s+BY|HAVING|SELECT|SORT|ORDER\s+BY|LIMIT|VIEW)\b/i;
	const clauses: string[] = [];
	for (const line of lines) {
		if (CLAUSE_START_RE.test(line) || clauses.length === 0) {
			clauses.push(line);
		} else {
			clauses[clauses.length - 1] = `${clauses[clauses.length - 1]} ${line}`;
		}
	}

	for (const clause of clauses) {
		const fromMatch = /^FROM\s+(.+)$/i.exec(clause);
		if (fromMatch) {
			const targets = splitTopLevelCommas(fromMatch[1]!).map(unquote);
			for (const t of targets) {
				if (t === '*' || t.toLowerCase() === 'vault') {
					fromAllVault = true;
				} else if (t) {
					fromTargets.push(t);
				}
			}
			continue;
		}

		const joinPrefix = /^(LEFT\s+JOIN|INNER\s+JOIN|JOIN)\s+(.+)$/i.exec(clause);
		if (joinPrefix) {
			const joinType = joinPrefix[1]!.toUpperCase().startsWith('LEFT') ? 'LEFT' : 'INNER';
			const rest = joinPrefix[2]!.trim();
			const onKw = findKeywordOperator(rest, ['ON']);
			if (onKw) {
				const targetRaw = rest.slice(0, onKw.index).trim();
				const condRaw = rest.slice(onKw.index + onKw.len).trim();
				const eq = findComparisonOperator(condRaw);
				if (targetRaw && eq && eq.op === '=') {
					const leftCol = condRaw.slice(0, eq.index).trim();
					const rightCol = condRaw.slice(eq.index + 1).trim();
					if (leftCol && rightCol) {
						joins.push({
							type: joinType,
							target: unquote(targetRaw),
							leftColumn: unquote(leftCol),
							rightColumn: unquote(rightCol),
						});
						continue;
					}
				}
			}
			errors.push(`Invalid JOIN clause: "${clause}".`);
			continue;
		}

		const whereMatch = /^WHERE\s+(.+)$/i.exec(clause);
		if (whereMatch) {
			const expr = parseConditionExpression(whereMatch[1]!, errors);
			if (expr) whereClauses.push(expr);
			continue;
		}

		const groupMatch = /^GROUP\s+BY\s+(.+)$/i.exec(clause);
		if (groupMatch) {
			for (const col of splitTopLevelCommas(groupMatch[1]!)) {
				const clean = unquote(col);
				if (clean) groupBy.push(clean);
			}
			continue;
		}

		const havingMatch = /^HAVING\s+(.+)$/i.exec(clause);
		if (havingMatch) {
			const expr = parseConditionExpression(havingMatch[1]!, errors);
			if (expr) havingClauses.push(expr);
			continue;
		}

		const selectMatch = /^SELECT\s+(.+)$/i.exec(clause);
		if (selectMatch) {
			for (const itemRaw of splitTopLevelCommas(selectMatch[1]!)) {
				const item = parseSelectItem(itemRaw, errors);
				if (item) select.push(item);
			}
			continue;
		}

		const sortMatch = /^(?:SORT|ORDER\s+BY)\s+(.+)$/i.exec(clause);
		if (sortMatch) {
			for (const part of splitTopLevelCommas(sortMatch[1]!)) {
				const dirMatch = /^(.+?)\s+(ASC|DESC)$/i.exec(part.trim());
				if (dirMatch) {
					sort.push({ column: unquote(dirMatch[1]!), direction: dirMatch[2]!.toUpperCase() as 'ASC' | 'DESC' });
				} else {
					sort.push({ column: unquote(part), direction: 'ASC' });
				}
			}
			continue;
		}

		const limitMatch = /^LIMIT\s+(\d+)$/i.exec(clause);
		if (limitMatch) {
			const parsed = Number(limitMatch[1]);
			if (Number.isInteger(parsed) && parsed > 0) {
				limit = Math.min(MAX_SAFE_LIMIT, parsed);
			} else {
				errors.push(`LIMIT must be a positive integer: "${clause}".`);
			}
			continue;
		}

		const viewMatch = /^VIEW\s+(TABLE|CHART\s+BAR|CHART\s+LINE)(?:\s+(.+))?$/i.exec(clause);
		if (viewMatch) {
			const kind = viewMatch[1]!.toUpperCase().replace(/\s+/g, ' ');
			if (kind === 'TABLE') {
				view = 'table';
			} else if (kind === 'CHART BAR') {
				view = 'chart-bar';
			} else if (kind === 'CHART LINE') {
				view = 'chart-line';
			}
			if (viewMatch[2]) {
				const cols = splitTopLevelCommas(viewMatch[2]).map(unquote);
				chartLabelColumn = cols[0] ?? '';
				chartValueColumn = cols[1] ?? '';
			}
			continue;
		}

		errors.push(`Unrecognized query clause: "${clause}".`);
	}

	return {
		raw: source,
		fromTargets,
		fromAllVault,
		joins,
		whereClauses,
		groupBy,
		havingClauses,
		select,
		sort,
		limit,
		view,
		chartLabelColumn,
		chartValueColumn,
		errors,
	};
}

/** Case-insensitive lookup for a column value in a row record. */
function getCellCaseInsensitive(cells: Record<string, string>, column: string): string {
	if (column in cells) return cells[column] ?? '';
	const lower = column.toLowerCase();
	for (const [k, v] of Object.entries(cells)) {
		if (k.toLowerCase() === lower) return v;
	}
	return '';
}

/** Evaluates a single WhereCondition against a row's cells. */
function evaluateCondition(cells: Record<string, string>, cond: WhereCondition): boolean {
	const actualRaw = getCellCaseInsensitive(cells, cond.column);
	const actualClean = stripInlineMarkdown(actualRaw);

	switch (cond.operator) {
		case 'IS EMPTY':
			return actualClean === '';
		case 'IS NOT EMPTY':
			return actualClean !== '';
		case 'CONTAINS':
			return actualClean.toLowerCase().includes(cond.value.toLowerCase());
		case 'NOT CONTAINS':
			return !actualClean.toLowerCase().includes(cond.value.toLowerCase());
		case 'STARTS WITH':
			return actualClean.toLowerCase().startsWith(cond.value.toLowerCase());
		case 'ENDS WITH':
			return actualClean.toLowerCase().endsWith(cond.value.toLowerCase());
		case 'IN': {
			const candidates = cond.listValues ?? [];
			return candidates.some((item) => compareTypedValues(actualRaw, item) === 0);
		}
		case '=':
			return compareTypedValues(actualRaw, cond.value) === 0;
		case '!=':
			return compareTypedValues(actualRaw, cond.value) !== 0;
		case '>':
		case '>=':
		case '<':
		case '<=': {
			if (actualClean === '') return false;
			const actualTyped = parseTypedValue(actualRaw);
			const targetTyped = parseTypedValue(cond.value);
			if ((targetTyped.type === 'number' || targetTyped.type === 'date') && actualTyped.type !== targetTyped.type) {
				return false;
			}
			const cmp = compareTypedValues(actualRaw, cond.value);
			if (cond.operator === '>') return cmp > 0;
			if (cond.operator === '>=') return cmp >= 0;
			if (cond.operator === '<') return cmp < 0;
			return cmp <= 0;
		}
		default:
			return false;
	}
}

/** Evaluates a recursive WhereExpr AST against a row's cells. */
function evaluateWhereExpr(cells: Record<string, string>, expr: WhereExpr): boolean {
	if (expr.kind === 'cond') return evaluateCondition(cells, expr.cond);
	if (expr.kind === 'and') return expr.items.every((item) => evaluateWhereExpr(cells, item));
	return expr.items.some((item) => evaluateWhereExpr(cells, item));
}

/** Evaluates a conjunction of WHERE/HAVING clauses (all clauses must match). */
function matchesConditionClauses(cells: Record<string, string>, clauses: WhereExpr[]): boolean {
	if (clauses.length === 0) return true;
	return clauses.every((expr) => evaluateWhereExpr(cells, expr));
}

/** Normalizes a folder/path token for matching. */
function normalizeScopeToken(raw: string): string {
	return raw.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
}

/** Checks whether a file path matches a single FROM target (folder prefix, exact path, or note basename). */
function matchesFromTarget(filePath: string, target: string, activeFolder: string): boolean {
	const normPath = normalizeScopeToken(filePath);
	const normFolder = normalizeScopeToken(getFolderPath(normPath));
	const baseName = getFileBaseName(normPath);
	const normActive = normalizeScopeToken(activeFolder);

	if (target === '.' || target.toLowerCase() === 'folder') {
		return normFolder === normActive;
	}

	const normTarget = normalizeScopeToken(target);
	if (normTarget === '') return normFolder === '';

	// Exact file path match
	if (normPath.toLowerCase() === normTarget.toLowerCase()) return true;
	if (normPath.toLowerCase() === `${normTarget.toLowerCase()}.md`) return true;
	// Basename match
	if (baseName.toLowerCase() === normTarget.toLowerCase()) return true;
	// Folder match (exact or descendant)
	if (normFolder.toLowerCase() === normTarget.toLowerCase()) return true;
	if (normFolder.toLowerCase().startsWith(`${normTarget.toLowerCase()}/`)) return true;

	return false;
}

/** Returns true when a single FROM target refers to a note inside activeFolder (not another folder). */
function isLocalActiveFolderTarget(target: string, activeFolder: string, availablePaths?: readonly string[]): boolean {
	if (target === '.' || target.toLowerCase() === 'folder') return true;
	const normActive = normalizeScopeToken(activeFolder).toLowerCase();
	const normT = normalizeScopeToken(target).toLowerCase();
	if (normT === normActive) return true;

	// If target has a slash, check whether its parent folder equals activeFolder and it refers to a file (with or without .md)
	if (normT.includes('/')) {
		const targetParent = normalizeScopeToken(getFolderPath(normT)).toLowerCase();
		if (targetParent !== normActive) return false;
		if (!availablePaths) return true;
		const stripped = normT.endsWith('.md') ? normT : `${normT}.md`;
		return availablePaths.some((p) => normalizeScopeToken(p).toLowerCase() === stripped);
	}

	// Target has no slash (e.g. "Ops" or "Q3 Expenses"): local only if it matches a note in activeFolder
	if (!availablePaths) return false;
	const baseTarget = normT.endsWith('.md') ? normT.slice(0, -3) : normT;
	return availablePaths.some((p) => {
		const normP = normalizeScopeToken(p);
		return (
			normalizeScopeToken(getFolderPath(normP)).toLowerCase() === normActive &&
			getFileBaseName(normP).toLowerCase() === baseTarget
		);
	});
}

/** Determines whether a query requests cross-vault scope outside the active folder. */
export function isCrossVaultQuery(
	query: ParsedQuery,
	activeFolder: string,
	availablePaths?: readonly string[],
): boolean {
	if (query.fromAllVault) return true;
	if (query.fromTargets.length === 0) return false;
	for (const target of query.fromTargets) {
		if (!isLocalActiveFolderTarget(target, activeFolder, availablePaths)) {
			return true;
		}
	}
	return false;
}

/** Pre-filters vault file paths before reading content so active-folder queries do not read the whole vault. */
export function shouldReadFileForQuery(
	filePath: string,
	query: ParsedQuery,
	activeFolder: string,
	isPro: boolean,
	availablePaths?: readonly string[],
): boolean {
	if (query.errors.length > 0) return false;
	if (isPro && query.fromAllVault) return true;

	const inActiveFolder = matchesFromTarget(filePath, '.', activeFolder);
	if (!isPro) {
		if (!inActiveFolder) return false;
		if (query.fromTargets.length === 0 || isCrossVaultQuery(query, activeFolder, availablePaths)) return true;
		return query.fromTargets.some((t) => matchesFromTarget(filePath, t, activeFolder));
	}

	const matchesFrom =
		query.fromTargets.length === 0
			? inActiveFolder
			: query.fromTargets.some((t) => matchesFromTarget(filePath, t, activeFolder));
	if (matchesFrom) return true;

	return query.joins.some((j) => matchesFromTarget(filePath, j.target, activeFolder));
}

/** Converts a ParsedTable into TableRowRecords with virtual metadata columns. */
function tableToRecords(table: ParsedTable): TableRowRecord[] {
	return table.rows.map((row) => {
		const cells: Record<string, string> = {
			_file: table.fileName,
			_path: table.filePath,
			_folder: table.folder,
			_heading: table.heading,
			_table: String(table.tableIndex),
		};
		for (let idx = 0; idx < table.headers.length; idx += 1) {
			cells[table.headers[idx]!] = row[idx] ?? '';
		}
		return {
			cells,
			sourcePath: table.filePath,
			sourceFile: table.fileName,
		};
	});
}

/** Formats an aggregated number cleanly (whole integers without decimals, floats up to 2 decimals). */
function formatAggregateNumber(value: number): string {
	if (!Number.isFinite(value)) return '0';
	if (Number.isInteger(value)) return String(value);
	return String(Number(value.toFixed(2)));
}

/** Computes a single aggregate function over a group of rows. */
function computeAggregate(func: AggregateFunc, column: string, rows: TableRowRecord[]): string {
	if (func === 'COUNT') {
		if (column === '*') return String(rows.length);
		let count = 0;
		for (const r of rows) {
			if (stripInlineMarkdown(getCellCaseInsensitive(r.cells, column)) !== '') count += 1;
		}
		return String(count);
	}

	const nums: number[] = [];
	const rawVals: string[] = [];
	for (const r of rows) {
		const raw = getCellCaseInsensitive(r.cells, column);
		const parsed = parseTypedValue(raw);
		if (parsed.type === 'number' && parsed.numValue !== undefined) {
			nums.push(parsed.numValue);
		}
		if (parsed.type !== 'empty') {
			rawVals.push(raw);
		}
	}

	if (func === 'SUM') {
		const total = nums.reduce((acc, n) => acc + n, 0);
		return formatAggregateNumber(total);
	}

	if (func === 'AVG') {
		if (nums.length === 0) return '0';
		const avg = nums.reduce((acc, n) => acc + n, 0) / nums.length;
		return formatAggregateNumber(avg);
	}

	if (func === 'MIN') {
		if (rawVals.length === 0) return '';
		let best = rawVals[0]!;
		for (let i = 1; i < rawVals.length; i += 1) {
			if (compareTypedValues(rawVals[i]!, best) < 0) best = rawVals[i]!;
		}
		return stripInlineMarkdown(best);
	}

	if (func === 'MAX') {
		if (rawVals.length === 0) return '';
		let best = rawVals[0]!;
		for (let i = 1; i < rawVals.length; i += 1) {
			if (compareTypedValues(rawVals[i]!, best) > 0) best = rawVals[i]!;
		}
		return stripInlineMarkdown(best);
	}

	return '';
}

/** Builds a ChartSeries from query result rows for inline SVG bar/line rendering. */
export function buildChartSeries(
	columns: string[],
	rows: TableRowRecord[],
	kind: 'bar' | 'line',
	requestedLabelCol: string,
	requestedValueCol: string,
): ChartSeries | null {
	if (rows.length === 0 || columns.length === 0) return null;

	const findColumn = (name: string): string => {
		if (!name) return '';
		const exact = columns.find((c) => c.toLowerCase() === name.toLowerCase());
		return exact ?? '';
	};

	let labelCol = findColumn(requestedLabelCol);
	let valueCol = findColumn(requestedValueCol);

	// Auto-pick first numeric column as valueCol if omitted
	if (!valueCol) {
		for (const col of columns) {
			if (col === labelCol) continue;
			const hasNum = rows.some((r) => parseTypedValue(getCellCaseInsensitive(r.cells, col)).type === 'number');
			if (hasNum) {
				valueCol = col;
				break;
			}
		}
	}

	// Auto-pick first non-value column as labelCol if omitted
	if (!labelCol) {
		labelCol = columns.find((c) => c !== valueCol) ?? columns[0]!;
	}

	if (!valueCol) return null;

	const points: ChartPoint[] = [];
	for (const row of rows.slice(0, 30)) {
		const label = stripInlineMarkdown(getCellCaseInsensitive(row.cells, labelCol)) || '(empty)';
		const parsed = parseTypedValue(getCellCaseInsensitive(row.cells, valueCol));
		if (parsed.type === 'number' && parsed.numValue !== undefined) {
			points.push({ label, value: parsed.numValue });
		}
	}

	if (points.length === 0) return null;

	let minValue = points[0]!.value;
	let maxValue = points[0]!.value;
	for (const p of points) {
		if (p.value < minValue) minValue = p.value;
		if (p.value > maxValue) maxValue = p.value;
	}

	return {
		kind,
		labelColumn: labelCol,
		valueColumn: valueCol,
		points,
		minValue,
		maxValue,
	};
}

/** Executes a ParsedQuery against a list of vault notes and returns rows, columns, chart series, and Pro gate info. */
export function executeTableQuery(
	query: ParsedQuery,
	sources: QueryNoteSource[],
	options: QueryExecutionOptions,
): QueryResult {
	const blockedProFeatures: ProClauseKind[] = [];
	const notices: string[] = [];

	if (query.errors.length > 0) {
		return {
			columns: [],
			fileLinkColumns: [],
			rows: [],
			totalMatched: 0,
			scannedNotes: 0,
			scannedTables: 0,
			view: 'table',
			chart: null,
			errors: [...query.errors],
			blockedProFeatures,
			notices,
		};
	}

	const allPaths = sources.map((s) => s.path);
	const wantsCrossVault = isCrossVaultQuery(query, options.activeFolder, allPaths);
	const wantsGroupBy = query.groupBy.length > 0 || query.select.some((s) => Boolean(s.aggregate));
	const wantsJoin = query.joins.length > 0;
	const wantsChart = query.view !== 'table';

	if (!options.isPro) {
		if (wantsCrossVault) {
			blockedProFeatures.push('cross-vault');
			notices.push('Cross-vault FROM queries require Pro. Showing active folder tables instead.');
		}
		if (wantsGroupBy) {
			blockedProFeatures.push('group-by');
			notices.push('GROUP BY aggregations (COUNT, SUM, AVG, MIN, MAX) require Pro.');
		}
		if (wantsJoin) {
			blockedProFeatures.push('join');
			notices.push('Multi-table JOIN queries require Pro.');
		}
		if (wantsChart) {
			blockedProFeatures.push('chart');
			notices.push('Inline SVG bar and line chart views require Pro. Showing table view instead.');
		}
	}

	// Filter notes by FROM scope
	const effectiveCrossVault = options.isPro && wantsCrossVault;
	const matchingSources = sources.filter((src) => {
		if (effectiveCrossVault) {
			if (query.fromAllVault) return true;
			return query.fromTargets.some((t) => matchesFromTarget(src.path, t, options.activeFolder));
		}
		if (!options.isPro) {
			if (!matchesFromTarget(src.path, '.', options.activeFolder)) return false;
			if (query.fromTargets.length === 0 || wantsCrossVault) return true;
			return query.fromTargets.some((t) => matchesFromTarget(src.path, t, options.activeFolder));
		}
		if (query.fromTargets.length === 0) {
			return matchesFromTarget(src.path, '.', options.activeFolder);
		}
		return query.fromTargets.some((t) => matchesFromTarget(src.path, t, options.activeFolder));
	});

	let scannedTables = 0;
	const discoveredHeaders: string[] = [];
	const seenHeaders = new Set<string>();
	let rows: TableRowRecord[] = [];

	for (const src of matchingSources) {
		const tables = extractMarkdownTables(src.content, src.path);
		scannedTables += tables.length;
		for (const table of tables) {
			for (const h of table.headers) {
				if (!seenHeaders.has(h.toLowerCase())) {
					seenHeaders.add(h.toLowerCase());
					discoveredHeaders.push(h);
				}
			}
			rows.push(...tableToRecords(table));
		}
	}

	// Apply JOIN clauses (Pro)
	if (options.isPro && query.joins.length > 0) {
		for (const join of query.joins) {
			const rightSources = sources.filter((src) => matchesFromTarget(src.path, join.target, options.activeFolder));
			const rightRows: TableRowRecord[] = [];
			const rightHeaders: string[] = [];
			const rightSeen = new Set<string>();

			for (const rSrc of rightSources) {
				const tables = extractMarkdownTables(rSrc.content, rSrc.path);
				scannedTables += tables.length;
				for (const t of tables) {
					for (const h of t.headers) {
						if (!rightSeen.has(h.toLowerCase())) {
							rightSeen.add(h.toLowerCase());
							rightHeaders.push(h);
						}
					}
					rightRows.push(...tableToRecords(t));
				}
			}

			// Index right rows by normalized rightColumn value
			const rightIndex = new Map<string, TableRowRecord[]>();
			for (const rRow of rightRows) {
				const key = stripInlineMarkdown(getCellCaseInsensitive(rRow.cells, join.rightColumn)).toLowerCase();
				if (!key) continue;
				const bucket = rightIndex.get(key) ?? [];
				bucket.push(rRow);
				rightIndex.set(key, bucket);
			}

			// Register newly joined headers
			for (const rh of rightHeaders) {
				if (!seenHeaders.has(rh.toLowerCase())) {
					seenHeaders.add(rh.toLowerCase());
					discoveredHeaders.push(rh);
				}
			}

			const joined: TableRowRecord[] = [];
			for (const lRow of rows) {
				const key = stripInlineMarkdown(getCellCaseInsensitive(lRow.cells, join.leftColumn)).toLowerCase();
				const matches = key ? rightIndex.get(key) ?? [] : [];
				if (matches.length > 0) {
					for (const rRow of matches) {
						const merged: Record<string, string> = { ...lRow.cells };
						for (const rh of rightHeaders) {
							if (!(rh in merged)) {
								merged[rh] = rRow.cells[rh] ?? '';
							} else if (rh.toLowerCase() !== join.rightColumn.toLowerCase()) {
								merged[`${join.target}.${rh}`] = rRow.cells[rh] ?? '';
							}
						}
						joined.push({
							cells: merged,
							sourcePath: lRow.sourcePath,
							sourceFile: lRow.sourceFile,
						});
					}
				} else if (join.type === 'LEFT') {
					const merged: Record<string, string> = { ...lRow.cells };
					for (const rh of rightHeaders) {
						if (!(rh in merged)) merged[rh] = '';
					}
					joined.push({
						cells: merged,
						sourcePath: lRow.sourcePath,
						sourceFile: lRow.sourceFile,
					});
				}
			}
			rows = joined;
		}
	}

	// Apply WHERE filter
	rows = rows.filter((row) => matchesConditionClauses(row.cells, query.whereClauses));

	let outputColumns: string[] = [];
	const fileLinkColumns: string[] = [];
	let outputRows: TableRowRecord[] = [];

	// Apply GROUP BY / Aggregates (Pro)
	if (options.isPro && wantsGroupBy) {
		const groups = new Map<string, { keyValues: Record<string, string>; rows: TableRowRecord[] }>();
		if (query.groupBy.length === 0) {
			groups.set('__all__', { keyValues: {}, rows });
		} else {
			for (const row of rows) {
				const keyParts: string[] = [];
				const keyValues: Record<string, string> = {};
				for (const gCol of query.groupBy) {
					const val = stripInlineMarkdown(getCellCaseInsensitive(row.cells, gCol));
					keyParts.push(val.toLowerCase());
					keyValues[gCol] = val;
				}
				const compositeKey = keyParts.join('\u0000');
				const existing = groups.get(compositeKey);
				if (existing) {
					existing.rows.push(row);
				} else {
					groups.set(compositeKey, { keyValues, rows: [row] });
				}
			}
		}

		// Build SELECT items for grouped output
		const effectiveSelect: SelectItem[] =
			query.select.length > 0 && !query.select.some((s) => !s.aggregate && s.column === '*')
				? query.select
				: [
						...query.groupBy.map((g) => ({ raw: g, column: g, alias: g })),
						{ raw: 'COUNT(*)', column: '*', aggregate: 'COUNT', alias: 'Count' },
					];

		outputColumns = effectiveSelect.map((s) => s.alias);

		for (const group of groups.values()) {
			const cells: Record<string, string> = { ...group.keyValues };
			for (const item of effectiveSelect) {
				if (item.aggregate) {
					cells[item.alias] = computeAggregate(item.aggregate, item.column, group.rows);
				} else {
					const val =
						item.column in group.keyValues
							? group.keyValues[item.column]!
							: group.rows[0]
								? getCellCaseInsensitive(group.rows[0].cells, item.column)
								: '';
					cells[item.alias] = val;
				}
			}
			outputRows.push({
				cells,
				sourcePath: group.rows[0]?.sourcePath ?? '',
				sourceFile: group.rows[0]?.sourceFile ?? '',
			});
		}

		// Apply HAVING filter on aggregated rows
		if (query.havingClauses.length > 0) {
			outputRows = outputRows.filter((row) => matchesConditionClauses(row.cells, query.havingClauses));
		}
	} else {
		// Standard non-aggregated SELECT projection
		const hasStar = query.select.length === 0 || query.select.some((s) => !s.aggregate && s.column === '*');
		const nonAggSelect = query.select.filter((s) => !s.aggregate && s.column !== '*');

		if (hasStar) {
			outputColumns = [...discoveredHeaders];
			const includeSource = options.includeSourceColumn !== false;
			const explicitFile = query.select.some((s) => s.column.toLowerCase() === '_file');
			if (
				(includeSource || explicitFile) &&
				outputColumns.length > 0 &&
				!outputColumns.some((c) => c.toLowerCase() === '_file')
			) {
				outputColumns.push('_file');
			}
			for (const col of outputColumns) {
				if (col.toLowerCase() === '_file') fileLinkColumns.push(col);
			}
			outputRows = rows;
		} else {
			outputColumns = nonAggSelect.map((s) => s.alias);
			for (const item of nonAggSelect) {
				if (item.column.toLowerCase() === '_file') fileLinkColumns.push(item.alias);
			}
			outputRows = rows.map((row) => {
				const projected: Record<string, string> = {
					_file: row.cells._file ?? row.sourceFile,
					_path: row.cells._path ?? row.sourcePath,
				};
				for (const item of nonAggSelect) {
					projected[item.alias] = getCellCaseInsensitive(row.cells, item.column);
				}
				return {
					cells: projected,
					sourcePath: row.sourcePath,
					sourceFile: row.sourceFile,
				};
			});
		}
	}

	// Apply SORT (always keeping empty cells at the bottom)
	if (query.sort.length > 0) {
		outputRows = [...outputRows].sort((a, b) => {
			for (const spec of query.sort) {
				const cmp = compareForSort(
					getCellCaseInsensitive(a.cells, spec.column),
					getCellCaseInsensitive(b.cells, spec.column),
					spec.direction,
				);
				if (cmp !== 0) return cmp;
			}
			return 0;
		});
	}

	const totalMatched = outputRows.length;
	const effectiveLimit = query.limit ?? options.defaultLimit ?? 250;
	const limitedRows = outputRows.slice(0, effectiveLimit);

	const effectiveView: ViewMode = options.isPro ? query.view : 'table';
	const chart =
		effectiveView === 'chart-bar' || effectiveView === 'chart-line'
			? buildChartSeries(
					outputColumns,
					limitedRows,
					effectiveView === 'chart-line' ? 'line' : 'bar',
					query.chartLabelColumn,
					query.chartValueColumn,
				)
			: null;

	return {
		columns: outputColumns,
		fileLinkColumns,
		rows: limitedRows,
		totalMatched,
		scannedNotes: matchingSources.length,
		scannedTables,
		view: effectiveView,
		chart,
		errors: [],
		blockedProFeatures,
		notices,
	};
}

/** Escapes a single CSV field per RFC 4180. */
function escapeCsvCell(raw: string): string {
	const value = raw.replace(/\r\n/g, '\n');
	if (value.includes(',') || value.includes('"') || value.includes('\n')) {
		return `"${value.replace(/"/g, '""')}"`;
	}
	return value;
}

/** Exports a QueryResult to RFC-4180 CSV text. */
export function exportResultToCsv(result: QueryResult): string {
	const headerLine = result.columns.map(escapeCsvCell).join(',');
	const rowLines = result.rows.map((row) =>
		result.columns.map((col) => escapeCsvCell(row.cells[col] ?? '')).join(','),
	);
	return [headerLine, ...rowLines].join('\n');
}

/** Exports a QueryResult to pretty-printed JSON text. */
export function exportResultToJson(result: QueryResult): string {
	const records = result.rows.map((row) => {
		const obj: Record<string, string> = {};
		for (const col of result.columns) {
			obj[col] = row.cells[col] ?? '';
		}
		return obj;
	});
	return JSON.stringify(records, null, 2);
}

/** Normalizes saved query templates from plugin data. */
export function normalizeQueryTemplates(raw: unknown): SavedQueryTemplate[] {
	if (raw === undefined) return [...DEFAULT_QUERY_TEMPLATES];
	if (!Array.isArray(raw)) return [...DEFAULT_QUERY_TEMPLATES];
	const out: SavedQueryTemplate[] = [];
	const seen = new Set<string>();
	for (const item of raw) {
		if (!item || typeof item !== 'object') continue;
		const rec = item as Partial<SavedQueryTemplate>;
		const id = typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : '';
		const name = typeof rec.name === 'string' && rec.name.trim() ? rec.name.trim() : '';
		const query = typeof rec.query === 'string' && rec.query.trim() ? rec.query.trim() : '';
		const description = typeof rec.description === 'string' ? rec.description.trim() : '';
		if (id && name && query && !seen.has(id)) {
			seen.add(id);
			out.push({ id, name, description, query });
		}
	}
	return out;
}

/** Input schema for golden vector verification. */
export interface VectorCaseInput {
	op: 'extract' | 'query' | 'export';
	filePath?: string;
	content?: string;
	query?: string;
	sources?: QueryNoteSource[];
	activeFolder?: string;
	isPro?: boolean;
	format?: 'csv' | 'json';
}

/** Deterministic golden vector evaluator used by the spec suite and unit tests. */
export function evaluateTableQueryCase(input: VectorCaseInput): Record<string, unknown> {
	if (input.op === 'extract') {
		const tables = extractMarkdownTables(input.content ?? '', input.filePath ?? 'Note.md');
		return {
			tableCount: tables.length,
			headers: tables.map((t) => t.headers),
			rows: tables.map((t) => t.rows),
			rowCounts: tables.map((t) => t.rows.length),
			headings: tables.map((t) => t.heading),
		};
	}

	const parsed = parseTableQuery(input.query ?? '');
	const result = executeTableQuery(parsed, input.sources ?? [], {
		activeFolder: input.activeFolder ?? '',
		isPro: Boolean(input.isPro),
	});

	if (input.op === 'export') {
		return {
			output: input.format === 'json' ? exportResultToJson(result) : exportResultToCsv(result),
		};
	}

	return {
		columns: result.columns,
		rows: result.rows.map((r) => result.columns.map((c) => r.cells[c] ?? '')),
		totalMatched: result.totalMatched,
		view: result.view,
		chartPoints: result.chart?.points ?? null,
		blockedProFeatures: result.blockedProFeatures,
		errors: result.errors,
	};
}
