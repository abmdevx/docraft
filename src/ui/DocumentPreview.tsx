import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import katex from 'katex';
import 'katex/dist/katex.min.css';

import { computeColumnWidths } from '../core/columns';
import { pageGeometry, tableFontSize, themeFor } from '../core/settings';
import type { Settings } from '../core/settings';
import type {
  Block,
  ListBlock,
  ParsedDocument,
  Run,
  TableBlock,
} from '../core/types';

const PX = 96 / 72; // CSS px per pt

const FONT_STACKS: Record<string, string> = {
  Calibri: "Carlito, Calibri, 'Segoe UI', Roboto, Arial, sans-serif",
  Arial: "Arial, 'Liberation Sans', Helvetica, sans-serif",
  'Times New Roman': "'Times New Roman', 'Liberation Serif', Times, serif",
  Georgia: "Georgia, 'DejaVu Serif', serif",
  Cambria: "Cambria, Caladea, Georgia, serif",
};

// The paginated preview renders each page from the same content, so cache KaTeX output.
const mathCache = new Map<string, string>();

function renderMath(text: string, display: boolean): string {
  const key = `${display ? 'd' : 'i'}:${text}`;
  const cached = mathCache.get(key);

  if (cached !== undefined) return cached;

  const html: string = katex.renderToString(text, {
    displayMode: display,
    throwOnError: false,
    strict: 'ignore',
    output: 'htmlAndMathml',
    trust: false,
  });

  if (mathCache.size > 500) mathCache.clear();
  mathCache.set(key, html);

  return html;
}

/**
 * Renders inline runs.
 *
 * Math runs are rendered with KaTeX. KaTeX's default trust setting is false,
 * so commands that would introduce arbitrary HTML are not trusted.
 */
function Runs({
  runs,
  linkColor,
  codeFill,
}: {
  runs: Run[];
  linkColor: string;
  codeFill: string;
}) {
  return (
    <>
      {runs.map((r, i) => {
        if (r.br) {
          return <br key={i} />;
        }

        // Render LaTeX math separately from ordinary text.
        if (r.math) {
          const mathHtml = renderMath(r.text, Boolean(r.displayMath));

          return (
            <span
              key={i}
              className={r.displayMath ? 'docraft-display-math' : 'docraft-inline-math'}
              style={{
                display: r.displayMath ? 'block' : 'inline-block',
                maxWidth: '100%',
                overflowX: 'auto',
                overflowY: 'hidden',
                verticalAlign: 'middle',
                textAlign: r.displayMath ? 'center' : undefined,
                margin: r.displayMath ? '0.65em 0' : undefined,
                fontWeight: 'normal',
                fontStyle: 'normal',
                breakInside: 'avoid',
              }}
              dangerouslySetInnerHTML={{ __html: mathHtml }}
            />
          );
        }

        let node: ReactNode = r.text;

        if (r.code) {
          node = (
            <code
              style={{
                fontFamily: "Consolas, 'DejaVu Sans Mono', monospace",
                fontSize: '0.9em',
                background: `#${codeFill}`,
                padding: '0 3px',
                borderRadius: 3,
              }}
            >
              {node}
            </code>
          );
        }

        if (r.strike) node = <s>{node}</s>;
        if (r.italic) node = <em>{node}</em>;
        if (r.bold) node = <strong>{node}</strong>;

        if (r.href) {
          node = (
            <a
              href={r.href}
              target="_blank"
              rel="noopener noreferrer"
              style={{
                color: `#${linkColor}`,
                textDecoration: 'underline',
              }}
            >
              {node}
            </a>
          );
        }

        return <Fragment key={i}>{node}</Fragment>;
      })}
    </>
  );
}

/** Horizontal gap between CSS columns. Each column is one printed page. */
const COL_GAP = 48;

/**
 * Paginated preview.
 *
 * The document is laid out once in a hidden box that is exactly one page's
 * content area (page size minus margins) tall, using CSS multi-column layout
 * with `column-fill: auto`. The browser fragments text across columns the way a
 * printer paginates it (lines never straddle a page edge, headings stay with the
 * text after them, table rows are not split). The number of columns is the page
 * count. Each visible page then shows one column through a clipping window, so
 * the margins and page breaks match the exports.
 */
export function DocumentPreview({
  doc,
  settings,
}: {
  doc: ParsedDocument;
  settings: Settings;
}) {
  const theme = themeFor(settings);
  const geo = pageGeometry(settings);
  const pageW = geo.widthPt * PX;
  const pageH = geo.heightPt * PX;
  const margin = geo.marginPt * PX;
  const cw = geo.contentWidthPt * PX;
  const ch = geo.contentHeightPt * PX;
  const fs = settings.fontSize * PX;

  const [wrapEl, setWrapEl] = useState<HTMLDivElement | null>(null);
  const measureRef = useRef<HTMLDivElement>(null);

  const [scale, setScale] = useState(1);
  const [pages, setPages] = useState(1);

  useLayoutEffect(() => {
    const el = wrapEl;

    if (!el) return;

    const updateScale = () => {
      setScale(
        Math.min(
          1,
          Math.max(0.3, (el.clientWidth - 32) / pageW),
        ),
      );
    };

    const ro = new ResizeObserver(updateScale);

    ro.observe(el);
    updateScale();

    return () => ro.disconnect();
  }, [wrapEl, pageW]);

  // Count pages = number of columns the hidden layout overflowed into.
  // The box has a fixed size, so a ResizeObserver would never fire; re-measure
  // whenever the document or settings change, and again once fonts have loaded.
  useLayoutEffect(() => {
    const el = measureRef.current;

    if (!el) return;

    let cancelled = false;

    const measure = () => {
      if (cancelled) return;

      setPages(
        Math.max(
          1,
          Math.round((el.scrollWidth + COL_GAP) / (cw + COL_GAP)),
        ),
      );
    };

    measure();

    if (typeof document !== 'undefined' && document.fonts?.ready) {
      void document.fonts.ready.then(measure);
    }

    return () => {
      cancelled = true;
    };
  }, [doc, settings, cw, ch]);

  const rc = {
    linkColor: theme.linkColor,
    codeFill: theme.codeFill,
  };

  const textStyle = {
    color: `#${theme.bodyColor}`,
    lineHeight: theme.lineHeight,
  };

  const para = {
    margin: `0 0 ${theme.paragraphAfterPt * PX}px`,
    textAlign: theme.justify ? ('justify' as const) : ('left' as const),
  };

  const render = (
    b: Block,
    key: number,
    listDepth = 0,
  ): ReactNode => {
    switch (b.type) {
      case 'heading': {
        const i = b.level - 1;
        const Tag = `h${b.level}` as
          | 'h1'
          | 'h2'
          | 'h3'
          | 'h4'
          | 'h5'
          | 'h6';

        return (
          <Tag
            key={key}
            style={{
              fontSize: fs * theme.headingScale[i],
              color: `#${theme.headingColor}`,
              fontWeight: 700,
              lineHeight: 1.25,
              margin: `${[2, 16, 14, 12, 10, 10][i] * PX}px 0 ${
                [8, 6, 4, 4, 4, 4][i] * PX
              }px`,
              textAlign: i === 0 ? theme.h1Align : 'left',
              borderBottom:
                i === 0 && theme.h1Rule
                  ? `1px solid #${theme.tableBorder}`
                  : undefined,
              paddingBottom:
                i === 0 && theme.h1Rule ? 4 : 0,
              // Never leave a heading stranded at the bottom of a page.
              breakAfter: 'avoid',
              breakInside: 'avoid',
            }}
          >
            <Runs runs={b.runs} {...rc} />
          </Tag>
        );
      }

      case 'paragraph':
        return (
          <p
            key={key}
            style={{
              ...para,
              marginTop: b.qa === 'question' ? 6 * PX : 0,
              orphans: 2,
              widows: 2,
            }}
          >
            <Runs runs={b.runs} {...rc} />
          </p>
        );

      case 'list':
        return (
          <PreviewList
            key={key}
            list={b}
            depth={listDepth}
            render={render}
            rc={rc}
            gap={theme.paragraphAfterPt * PX}
          />
        );

      case 'blockquote':
        return (
          <blockquote
            key={key}
            style={{
              margin: `0 0 ${theme.paragraphAfterPt * PX}px`,
              padding: '4px 12px',
              borderLeft: `3px solid #${theme.quoteBar}`,
              background: `#${theme.quoteFill}`,
              color: `#${theme.quoteColor}`,
              fontStyle: 'italic',
            }}
          >
            {b.blocks.map((x, i) => render(x, i, listDepth))}
          </blockquote>
        );

      case 'code':
        return (
          <pre
            key={key}
            style={{
              margin: `0 0 ${theme.paragraphAfterPt * PX}px`,
              padding: '8px 10px',
              background: `#${theme.codeFill}`,
              color: `#${theme.codeColor}`,
              fontFamily: "Consolas, 'DejaVu Sans Mono', monospace",
              fontSize: Math.max(8, settings.fontSize - 1.5) * PX,
              lineHeight: 1.35,
              whiteSpace: 'pre-wrap',
              overflowWrap: 'anywhere',
            }}
          >
            {b.text}
          </pre>
        );

      case 'hr':
        return (
          <hr
            key={key}
            style={{
              border: 0,
              borderTop: `1px solid #${theme.tableBorder}`,
              margin: `${8 * PX}px 0 ${10 * PX}px`,
            }}
          />
        );

      case 'table':
        return (
          <PreviewTable
            key={key}
            t={b}
            settings={settings}
            rc={rc}
          />
        );
    }
  };

  // One element tree, reused by the hidden measurer and every visible page.
  const content = doc.blocks.map((b, i) => render(b, i));

  // The page's content area as a multi-column box: one column per page.
  const flow: CSSProperties = {
    width: cw,
    height: ch,
    boxSizing: 'border-box',
    columnWidth: cw,
    columnGap: COL_GAP,
    columnFill: 'auto',
    fontFamily: FONT_STACKS[settings.fontFamily],
    fontSize: fs,
    ...textStyle,
    overflowWrap: 'anywhere',
  };

  return (
    <div
      ref={setWrapEl}
      className="h-full overflow-auto bg-ink-100 p-4"
      aria-label="Document preview"
    >
      {doc.blocks.length === 0 ? (
        <div className="grid h-full min-h-[240px] place-items-center text-center text-[13px] text-ink-500">
          <p>
            The preview appears here as you paste.
            <br />
            It shows how Word and PDF exports will look.
          </p>
        </div>
      ) : (
        <>
          {/* Hidden layout used only to count pages. Fixed + off-screen so it adds no scroll area. */}
          <div
            aria-hidden="true"
            style={{
              position: 'fixed',
              left: -100000,
              top: 0,
              visibility: 'hidden',
              pointerEvents: 'none',
            }}
          >
            <div ref={measureRef} style={{ ...flow, overflow: 'hidden' }}>
              {content}
            </div>
          </div>

          <div
            style={{
              zoom: scale,
              width: pageW,
              margin: '0 auto',
              display: 'flex',
              flexDirection: 'column',
              gap: 16,
            }}
          >
            {Array.from({ length: pages }, (_, i) => (
              <PreviewPage
                key={i}
                index={i}
                root={wrapEl}
                width={pageW}
                height={pageH}
                margin={margin}
                contentWidth={cw}
                contentHeight={ch}
                fill={`#${theme.pageFill}`}
                numberText={settings.pageNumbers ? String(i + 1) : null}
                numberColor={`#${theme.pageText}`}
                numberFont={FONT_STACKS[settings.fontFamily]}
                numberSize={Math.min(fs, 11 * PX)}
                flow={flow}
              >
                {content}
              </PreviewPage>
            ))}
          </div>
        </>
      )}

      {doc.blocks.length > 0 && (
        <p className="mx-auto mt-3 max-w-md text-center text-[11.5px] leading-snug text-ink-500">
          {pages} {pages === 1 ? 'page' : 'pages'} · Pages break using the
          real margins and page size, but line wrapping can differ slightly:
          Word substitutes fonts if yours isn’t installed, and the PDF uses
          embedded Carlito / Roboto / DejaVu Serif. The table of contents
          isn’t shown here. Download to see the exact result.
        </p>
      )}
    </div>
  );
}

/**
 * One physical page. Shows column `index` of the paginated layout through a
 * clipping window that matches the page's margins. Pages far from the viewport
 * are left empty (same size) until they scroll near, so long documents stay fast.
 */
function PreviewPage({
  index,
  root,
  width,
  height,
  margin,
  contentWidth,
  contentHeight,
  fill,
  numberText,
  numberColor,
  numberFont,
  numberSize,
  flow,
  children,
}: {
  index: number;
  root: HTMLElement | null;
  width: number;
  height: number;
  margin: number;
  contentWidth: number;
  contentHeight: number;
  fill: string;
  numberText: string | null;
  numberColor: string;
  numberFont: string | undefined;
  numberSize: number;
  flow: CSSProperties;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState(
    typeof IntersectionObserver === 'undefined',
  );

  useEffect(() => {
    if (seen) return;

    const el = ref.current;

    if (!el) return;

    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) setSeen(true);
      },
      { root, rootMargin: '1500px 0px' },
    );

    io.observe(el);

    return () => io.disconnect();
  }, [seen, root]);

  return (
    <div
      ref={ref}
      data-page={index + 1}
      style={{
        position: 'relative',
        flex: 'none',
        width,
        height,
        overflow: 'hidden',
        boxSizing: 'border-box',
        background: fill,
        boxShadow:
          '0 1px 3px rgba(16,24,40,.18), 0 8px 24px rgba(16,24,40,.08)',
      }}
    >
      <div
        style={{
          position: 'absolute',
          left: margin,
          top: margin,
          width: contentWidth,
          height: contentHeight,
          overflow: 'hidden',
        }}
      >
        {seen && (
          <div
            style={{
              ...flow,
              position: 'absolute',
              top: 0,
              left: -index * (contentWidth + COL_GAP),
            }}
          >
            {children}
          </div>
        )}
      </div>

      {numberText && (
        <div
          aria-hidden="true"
          style={{
            position: 'absolute',
            left: 0,
            right: 0,
            bottom: Math.max(4, margin / 2 - numberSize / 2),
            textAlign: 'center',
            fontFamily: numberFont,
            fontSize: numberSize,
            lineHeight: 1,
            color: numberColor,
            opacity: 0.6,
          }}
        >
          {numberText}
        </div>
      )}
    </div>
  );
}

function PreviewList({
  list,
  depth,
  render,
  rc,
  gap,
}: {
  list: ListBlock;
  depth: number;
  render: (b: Block, k: number, d?: number) => ReactNode;
  rc: { linkColor: string; codeFill: string };
  gap: number;
}) {
  const Tag = list.ordered ? 'ol' : 'ul';

  const type = list.ordered
    ? (['decimal', 'lower-alpha', 'lower-roman'] as const)[depth % 3]
    : (['disc', 'circle', 'square'] as const)[depth % 3];

  return (
    <Tag
      start={list.ordered ? list.start : undefined}
      style={{
        margin: `0 0 ${depth === 0 ? gap : 2}px`,
        paddingLeft: 24,
        listStyleType: type,
      }}
    >
      {list.items.map((it, i) => (
        <li key={i} style={{ marginBottom: 2 }}>
          <Runs runs={it.runs} {...rc} />
          {it.children.map((c, j) =>
            render(c, j, depth + 1),
          )}
        </li>
      ))}
    </Tag>
  );
}

function PreviewTable({
  t,
  settings,
  rc,
}: {
  t: TableBlock;
  settings: Settings;
  rc: { linkColor: string; codeFill: string };
}) {
  const theme = themeFor(settings);
  const geo = pageGeometry(settings);
  const n = t.columnCount;

  if (n === 0) return null;

  const sizePt = tableFontSize(settings.fontSize, n);

  const widths = computeColumnWidths(
    t,
    geo.contentWidthPt,
    sizePt * 0.6,
    12,
  ).map((w) => (w / geo.contentWidthPt) * 100);

  const cellStyle = (c: number, header: boolean) => ({
    border: `1px solid #${theme.tableBorder}`,
    padding: `${3.5 * PX}px ${6 * PX}px`,
    verticalAlign: 'top' as const,
    textAlign: t.align[c] ?? ('left' as const),
    fontSize: sizePt * PX,
    lineHeight: 1.3,
    ...(header
      ? {
          background: `#${theme.tableHeaderFill}`,
          color: `#${theme.tableHeaderColor}`,
          fontWeight: 700,
        }
      : {}),
  });

  return (
    <div
      style={{
        margin: `2px 0 ${(theme.paragraphAfterPt + 2) * PX}px`,
      }}
    >
      <table
        style={{
          width: '100%',
          borderCollapse: 'collapse',
          tableLayout: 'fixed',
        }}
      >
        <colgroup>
          {widths.map((w, i) => (
            <col key={i} style={{ width: `${w}%` }} />
          ))}
        </colgroup>

        <thead>
          <tr>
            {t.header.map((c, i) => (
              <th key={i} style={cellStyle(i, true)}>
                <Runs runs={c.runs} {...rc} />
              </th>
            ))}
          </tr>
        </thead>

        <tbody>
          {t.rows.map((r, ri) => (
            <tr
              key={ri}
              style={{
                breakInside: 'avoid',
                ...(theme.tableZebra && ri % 2 === 1
                  ? { background: `#${theme.tableZebra}` }
                  : {}),
              }}
            >
              {r.map((c, i) => (
                <td key={i} style={cellStyle(i, false)}>
                  <Runs runs={c.runs} {...rc} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}