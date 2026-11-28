/**
 * Safe DOM renderers for query result tables and inline SVG bar/line summary charts.
 * Uses only createEl/createDiv/createSpan and createElementNS (zero innerHTML).
 */
import { buildChartSeries, compareForSort, type ChartSeries, type QueryResult, type SortSpec } from './engine';
import { renderProUpgradeCard } from './pro';

const SVG_NS = 'http://www.w3.org/2000/svg';

function svgEl<K extends keyof SVGElementTagNameMap>(
	parent: Element,
	tag: K,
	attrs: Record<string, string | number>,
	text?: string,
): SVGElementTagNameMap[K] {
	const el = parent.ownerDocument.createElementNS(SVG_NS, tag);
	for (const [k, v] of Object.entries(attrs)) {
		el.setAttribute(k, String(v));
	}
	if (text !== undefined) {
		el.textContent = text;
	}
	parent.appendChild(el);
	return el;
}

function truncateLabel(raw: string, maxLen: number): string {
	if (raw.length <= maxLen) return raw;
	return `${raw.slice(0, Math.max(1, maxLen - 1))}…`;
}

function formatAxisNumber(val: number): string {
	if (Math.abs(val) >= 1_000_000) return `${(val / 1_000_000).toFixed(1)}M`;
	if (Math.abs(val) >= 1_000) return `${(val / 1_000).toFixed(1)}k`;
	return Number.isInteger(val) ? String(val) : val.toFixed(1);
}

/** Renders an accessible inline SVG bar or line chart using safe SVG DOM primitives. */
export function renderSvgChart(container: HTMLElement, series: ChartSeries): void {
	const wrap = container.createDiv({ cls: 'mtq-chart-wrap' });
	wrap.createDiv({
		cls: 'mtq-chart-caption',
		text: `${series.valueColumn} by ${series.labelColumn} (${series.kind === 'line' ? 'line' : 'bar'} chart, ${series.points.length} points)`,
	});

	const width = 560;
	const height = 240;
	const padLeft = 52;
	const padRight = 36;
	const padTop = 20;
	const padBottom = 46;
	const plotW = width - padLeft - padRight;
	const plotH = height - padTop - padBottom;

	const svg = container.ownerDocument.createElementNS(SVG_NS, 'svg');
	svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
	svg.setAttribute('class', 'mtq-chart-svg');
	svg.setAttribute('role', 'img');
	svg.setAttribute('aria-label', `${series.valueColumn} by ${series.labelColumn}`);
	wrap.appendChild(svg);

	const minBound = Math.min(0, series.minValue);
	const maxBound = Math.max(0, series.maxValue);
	const span = maxBound - minBound || 1;
	const yFor = (v: number): number => padTop + plotH - ((v - minBound) / span) * plotH;

	// Horizontal gridlines (4 ticks)
	const ticks = 4;
	for (let i = 0; i <= ticks; i += 1) {
		const ratio = i / ticks;
		const tickVal = minBound + span * ratio;
		const y = yFor(tickVal);
		svgEl(svg, 'line', {
			x1: padLeft,
			y1: y.toFixed(1),
			x2: width - padRight,
			y2: y.toFixed(1),
			class: 'mtq-chart-grid',
		});
		svgEl(
			svg,
			'text',
			{
				x: padLeft - 6,
				y: (y + 4).toFixed(1),
				'text-anchor': 'end',
				class: 'mtq-chart-axis-text',
			},
			formatAxisNumber(tickVal),
		);
	}

	// Baseline
	const baselineY = yFor(0);
	svgEl(svg, 'line', {
		x1: padLeft,
		y1: baselineY.toFixed(1),
		x2: width - padRight,
		y2: baselineY.toFixed(1),
		class: 'mtq-chart-axis',
	});

	const count = series.points.length;
	const stepX = plotW / Math.max(1, count);
	const labelEvery = Math.max(1, Math.ceil((count * 44) / plotW));
	const maxLabelChars = Math.max(4, Math.floor((stepX * labelEvery) / 6.5));

	if (series.kind === 'bar') {
		const barW = Math.max(2, Math.min(44, stepX * 0.65));
		series.points.forEach((pt, idx) => {
			const cx = padLeft + stepX * idx + stepX / 2;
			const x = cx - barW / 2;
			const yVal = yFor(pt.value);
			const rectY = pt.value === 0 ? baselineY - 2 : Math.min(yVal, baselineY);
			const rectH = Math.max(2, Math.abs(baselineY - yVal));

			const rect = svgEl(svg, 'rect', {
				x: x.toFixed(1),
				y: rectY.toFixed(1),
				width: barW.toFixed(1),
				height: rectH.toFixed(1),
				rx: 3,
				class: 'mtq-chart-bar',
			});
			svgEl(rect, 'title', {}, `${pt.label}: ${pt.value}`);

			if (idx % labelEvery === 0) {
				const valLabelY = pt.value < 0 ? rectY + rectH + 11 : rectY - 5;
				svgEl(
					svg,
					'text',
					{
						x: cx.toFixed(1),
						y: valLabelY.toFixed(1),
						'text-anchor': 'middle',
						class: 'mtq-chart-val-text',
					},
					formatAxisNumber(pt.value),
				);

				svgEl(
					svg,
					'text',
					{
						x: cx.toFixed(1),
						y: height - 12,
						'text-anchor': 'middle',
						class: 'mtq-chart-label-text',
					},
					truncateLabel(pt.label, maxLabelChars),
				);
			}
		});
	} else {
		const coords = series.points.map((pt, idx) => {
			const x = count === 1 ? padLeft + plotW / 2 : padLeft + (plotW * idx) / (count - 1);
			const y = yFor(pt.value);
			return { x, y, pt, idx };
		});

		const pointsAttr = coords.map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ');
		svgEl(svg, 'polyline', {
			points: pointsAttr,
			fill: 'none',
			class: 'mtq-chart-line',
		});

		for (const c of coords) {
			const dot = svgEl(svg, 'circle', {
				cx: c.x.toFixed(1),
				cy: c.y.toFixed(1),
				r: 4,
				class: 'mtq-chart-dot',
			});
			svgEl(dot, 'title', {}, `${c.pt.label}: ${c.pt.value}`);

			if (c.idx % labelEvery === 0) {
				const anchor = count === 1 ? 'middle' : c.idx === 0 ? 'start' : c.idx === count - 1 ? 'end' : 'middle';
				svgEl(
					svg,
					'text',
					{
						x: c.x.toFixed(1),
						y: (c.y - 8).toFixed(1),
						'text-anchor': anchor,
						class: 'mtq-chart-val-text',
					},
					formatAxisNumber(c.pt.value),
				);

				svgEl(
					svg,
					'text',
					{
						x: c.x.toFixed(1),
						y: height - 12,
						'text-anchor': anchor,
						class: 'mtq-chart-label-text',
					},
					truncateLabel(c.pt.label, maxLabelChars),
				);
			}
		}
	}
}

export interface TableRenderCallbacks {
	onOpenNote: (path: string, newLeaf: boolean) => void;
	onOpenWhatPro: () => void;
	surface: string;
	sortState?: SortSpec | null;
	onSortChange?: (next: SortSpec) => void;
	suppressUpgradeCard?: boolean;
}

/** Renders a QueryResult (errors, notices, chart or sortable table, and optional Pro upgrade card). */
export function renderQueryResult(
	container: HTMLElement,
	result: QueryResult,
	callbacks: TableRenderCallbacks,
): void {
	container.empty();

	if (result.errors.length > 0) {
		const errBox = container.createDiv({ cls: 'mtq-error-box' });
		errBox.createDiv({ cls: 'mtq-error-title', text: 'Query syntax error' });
		const ul = errBox.createEl('ul', { cls: 'mtq-error-list' });
		for (const err of result.errors) {
			ul.createEl('li', { text: err });
		}
		return;
	}

	if (result.notices.length > 0) {
		const noticeBox = container.createDiv({ cls: 'mtq-notice-box' });
		for (const msg of result.notices) {
			noticeBox.createDiv({ cls: 'mtq-notice-line', text: msg });
		}
	}

	if (result.blockedProFeatures.length > 0 && !callbacks.suppressUpgradeCard) {
		renderProUpgradeCard(
			container,
			callbacks.surface,
			'Unlock cross-vault aggregations, joins, charts, and exports',
			'Upgrade to Pro for cross-vault GROUP BY (COUNT, SUM, AVG, MIN, MAX), multi-table JOINs, CSV/JSON export, inline SVG charts, and saved query templates.',
			callbacks.onOpenWhatPro,
		);
	}

	let displayRows = result.rows;
	if (callbacks.sortState) {
		const { column, direction } = callbacks.sortState;
		displayRows = [...result.rows].sort((a, b) =>
			compareForSort(a.cells[column] ?? '', b.cells[column] ?? '', direction),
		);
	}

	if (result.chart && (result.view === 'chart-bar' || result.view === 'chart-line')) {
		const chartToRender = callbacks.sortState
			? buildChartSeries(
					result.columns,
					displayRows,
					result.chart.kind,
					result.chart.labelColumn,
					result.chart.valueColumn,
				)
			: result.chart;
		if (chartToRender) {
			renderSvgChart(container, chartToRender);
		}
	}

	if (result.rows.length === 0 || result.columns.length === 0) {
		container.createDiv({
			cls: 'mtq-empty',
			text: `No matching table rows found (scanned ${result.scannedNotes} note(s), ${result.scannedTables} table(s)).`,
		});
		return;
	}

	const linkCols = new Set(result.fileLinkColumns.map((c) => c.toLowerCase()));
	const tableWrap = container.createDiv({ cls: 'mtq-table-wrap' });
	const table = tableWrap.createEl('table', { cls: 'mtq-table' });
	const thead = table.createEl('thead');
	const headRow = thead.createEl('tr');

	for (const col of result.columns) {
		const isSorted = callbacks.sortState?.column === col;
		const ariaSort = isSorted ? (callbacks.sortState?.direction === 'ASC' ? 'ascending' : 'descending') : 'none';
		const th = headRow.createEl('th', { cls: 'mtq-th', attr: { 'aria-sort': ariaSort } });
		const arrow = isSorted ? (callbacks.sortState?.direction === 'ASC' ? ' ▲' : ' ▼') : '';
		const btn = th.createEl('button', {
			cls: 'mtq-sort-btn',
			text: `${col.toLowerCase() === '_file' ? 'Source note' : col}${arrow}`,
			attr: { type: 'button' },
		});
		if (callbacks.onSortChange) {
			btn.addEventListener('click', () => {
				const nextDir =
					callbacks.sortState?.column === col && callbacks.sortState.direction === 'ASC' ? 'DESC' : 'ASC';
				callbacks.onSortChange?.({ column: col, direction: nextDir });
			});
		}
	}

	const tbody = table.createEl('tbody');
	for (const row of displayRows) {
		const tr = tbody.createEl('tr');
		for (const col of result.columns) {
			const td = tr.createEl('td', { cls: 'mtq-td' });
			const val = row.cells[col] ?? '';
			const isFileCol = col.toLowerCase() === '_file' || linkCols.has(col.toLowerCase());
			if (isFileCol && row.sourcePath) {
				const link = td.createEl('a', {
					cls: 'mtq-note-link',
					text: val || row.sourceFile,
					href: '#',
				});
				link.addEventListener('click', (evt) => {
					evt.preventDefault();
					callbacks.onOpenNote(row.sourcePath, evt.metaKey || evt.ctrlKey);
				});
			} else {
				td.setText(val);
			}
		}
	}

	const footer = container.createDiv({ cls: 'mtq-result-meta' });
	footer.setText(
		`Showing ${displayRows.length} of ${result.totalMatched} matching row(s) from ${result.scannedTables} table(s) in ${result.scannedNotes} note(s).`,
	);
}
