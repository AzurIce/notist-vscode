export interface PreviewShellOptions {
  cspSource: string;
  nonce: string;
  title: string;
  assetOrigin?: string;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function buildPreviewHtml({ cspSource, nonce, title, assetOrigin }: PreviewShellOptions): string {
  const extraOrigin = assetOrigin ? ` ${assetOrigin}` : '';
  const csp = [
    "default-src 'none'",
    `img-src ${cspSource}${extraOrigin} https: http: data:`,
    `style-src ${cspSource}${extraOrigin} 'unsafe-inline'`,
    `font-src ${cspSource}${extraOrigin} data:`,
    `script-src 'nonce-${nonce}' ${cspSource}${extraOrigin} 'wasm-unsafe-eval'`,
    `connect-src ${cspSource}${extraOrigin}`,
  ].join('; ');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="${csp}">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(title)}</title>
  <style>
    :root {
      color-scheme: light dark;
      --notist-bg: var(--vscode-editor-background, #ffffff);
      --notist-fg: var(--vscode-editor-foreground, #1f2328);
      --notist-muted: var(--vscode-descriptionForeground, #656d76);
      --notist-border: var(--vscode-panel-border, rgba(128, 128, 128, 0.28));
      --notist-link: var(--vscode-textLink-foreground, #0969da);
      --notist-link-hover: var(--vscode-textLink-activeForeground, #0550ae);
      --notist-surface: var(--vscode-textBlockQuote-background, rgba(128, 128, 128, 0.08));
      --notist-code-bg: var(--vscode-textCodeBlock-background, rgba(128, 128, 128, 0.12));
      --notist-code-fg: var(--vscode-editor-foreground, #24292f);
      --notist-code-comment: #59636e;
      --notist-code-keyword: #a626a4;
      --notist-code-string: #116329;
      --notist-code-constant: #0550ae;
      --notist-code-function: #6639ba;
      --notist-code-type: #953800;
      --notist-code-tag: #116329;
      --notist-error-bg: var(--vscode-inputValidation-errorBackground, rgba(209, 36, 47, 0.12));
      --notist-error-border: var(--vscode-inputValidation-errorBorder, #d1242f);
      --notist-warn-bg: var(--vscode-inputValidation-warningBackground, rgba(191, 135, 0, 0.12));
      --notist-warn-border: var(--vscode-inputValidation-warningBorder, #bf8700);
      --surface: var(--notist-bg);
      --code: var(--notist-code-bg);
      --accent: var(--notist-link);
    }

    body.vscode-dark,
    body.vscode-high-contrast {
      --notist-code-fg: var(--vscode-editor-foreground, #e3e7ef);
      --notist-code-comment: #9da7b3;
      --notist-code-keyword: #ff7b72;
      --notist-code-string: #a5d6ff;
      --notist-code-constant: #79c0ff;
      --notist-code-function: #d2a8ff;
      --notist-code-type: #ffa657;
      --notist-code-tag: #7ee787;
    }

    * {
      box-sizing: border-box;
    }

    html, body {
      margin: 0;
      padding: 0;
      background: var(--notist-bg);
      color: var(--notist-fg);
      font-family: var(--vscode-font-family, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif);
      font-size: var(--vscode-editor-font-size, 14px);
      line-height: 1.68;
      -webkit-font-smoothing: antialiased;
    }

    #status-banner {
      position: sticky;
      top: 0;
      z-index: 20;
      display: none;
      padding: 10px 16px;
      font-size: 0.88em;
      line-height: 1.45;
      border-bottom: 1px solid var(--notist-error-border);
      background: var(--notist-error-bg);
      backdrop-filter: blur(8px);
      white-space: pre-wrap;
      word-break: break-word;
    }

    #status-banner.visible {
      display: block;
    }

    #status-banner.warning {
      border-bottom-color: var(--notist-warn-border);
      background: var(--notist-warn-bg);
    }

    #status-banner .status-title {
      font-weight: 600;
      margin-bottom: 2px;
    }

    main#content {
      max-width: 820px;
      margin: 0 auto;
      padding: 28px 32px 64px;
    }

    main#content.empty {
      color: var(--notist-muted);
      font-style: italic;
    }

    main#content :first-child {
      margin-top: 0;
    }

    h1, h2, h3, h4, h5, h6 {
      margin: 1.45em 0 0.6em;
      font-weight: 650;
      line-height: 1.3;
      scroll-margin-top: 24px;
    }

    h1 { font-size: 1.9em; padding-bottom: 0.3em; border-bottom: 1px solid var(--notist-border); }
    h2 { font-size: 1.45em; padding-bottom: 0.25em; border-bottom: 1px solid var(--notist-border); }
    h3 { font-size: 1.2em; }
    h4 { font-size: 1.05em; }

    p {
      margin: 0.85em 0;
    }

    a {
      color: var(--notist-link);
      text-decoration: none;
    }
    a:hover {
      color: var(--notist-link-hover);
      text-decoration: underline;
    }

    img {
      max-width: 100%;
      height: auto;
      border-radius: 6px;
    }

    blockquote {
      margin: 1em 0;
      padding: 0.4em 1em;
      border-left: 3px solid var(--notist-link);
      background: var(--notist-surface);
      border-radius: 0 6px 6px 0;
    }

    blockquote > :first-child { margin-top: 0; }
    blockquote > :last-child { margin-bottom: 0; }

    ul, ol {
      margin: 0.8em 0;
      padding-left: 1.7em;
    }

    li + li {
      margin-top: 0.25em;
    }

    hr {
      border: 0;
      border-top: 1px solid var(--notist-border);
      margin: 1.8em 0;
    }

    code {
      font-family: var(--vscode-editor-font-family, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);
      font-size: 0.9em;
      padding: 0.14em 0.36em;
      border-radius: 4px;
      background: var(--notist-code-bg);
    }

    pre {
      margin: 1em 0;
      padding: 14px 16px;
      overflow-x: auto;
      border-radius: 8px;
      border: 1px solid var(--notist-border);
      background: var(--notist-code-bg);
      color: var(--notist-code-fg);
      line-height: 1.5;
    }

    pre > code {
      padding: 0;
      background: transparent;
      border-radius: 0;
      font-size: 0.9em;
    }

    /* Syntax highlight scope classes shared by notist-html */
    pre > code :is(.z-source, .z-text) { color: var(--notist-code-fg); }
    pre > code :is(.z-keyword, .z-storage) { color: var(--notist-code-keyword); }
    pre > code :is(.z-constant, .z-support) { color: var(--notist-code-constant); }
    pre > code :is(.z-entity.z-name.z-function, .z-support.z-function) { color: var(--notist-code-function); }
    pre > code :is(.z-entity.z-name.z-type, .z-entity.z-name.z-class, .z-storage.z-type) { color: var(--notist-code-type); }
    pre > code :is(.z-entity.z-name.z-tag, .z-markup.z-heading) { color: var(--notist-code-tag); }
    pre > code :is(.z-string, .z-markup.z-raw) { color: var(--notist-code-string); }
    pre > code .z-comment { color: var(--notist-code-comment); font-style: italic; }
    pre > code :is(.z-comment, .z-string, .z-markup.z-raw) :is(.z-punctuation, .z-meta) { color: inherit; }
    pre > code :is(.z-markup.z-heading, .z-markup.z-bold) { font-weight: bold; }
    pre > code .z-markup.z-italic { font-style: italic; }
    pre > code .z-markup.z-strikethrough { text-decoration: line-through; }
    pre > code .z-markup.z-link { text-decoration: underline; }

    table {
      width: 100%;
      border-collapse: collapse;
      margin: 1.2em 0;
      font-size: 0.95em;
    }

    th, td {
      border: 1px solid var(--notist-border);
      padding: 8px 12px;
      text-align: left;
      vertical-align: top;
    }

    th {
      font-weight: 600;
      background: var(--notist-surface);
    }

    aside.callout {
      margin: 1.15em 0;
      padding: 12px 16px;
      border-radius: 8px;
      border: 1px solid var(--notist-border);
      border-left: 4px solid var(--callout-color, var(--notist-link));
      background: color-mix(in srgb, var(--callout-color, var(--notist-link)) 7%, var(--notist-bg));
    }

    aside.callout > :first-child { margin-top: 0; }
    aside.callout > :last-child { margin-bottom: 0; }
    aside.callout-tip { --callout-color: #2da44e; }
    aside.callout-note, aside.callout-info { --callout-color: #0969da; }
    aside.callout-important { --callout-color: #8250df; }
    aside.callout-warning { --callout-color: #bf8700; }
    aside.callout-caution, aside.callout-danger { --callout-color: #cf222e; }

    .notist-math {
      font-family: "Cambria Math", "STIX Two Math", "Times New Roman", serif;
    }

    div.notist-math {
      margin: 1em 0;
      padding: 10px 14px;
      text-align: center;
      overflow-x: auto;
      border-radius: 6px;
      background: var(--notist-surface);
    }

    span.notist-math {
      padding: 0 0.15em;
    }

    .notist-component {
      margin: 1em 0;
      padding: 10px 14px;
      border: 1px dashed var(--notist-border);
      border-radius: 8px;
    }

    /* Status annotations from notist-html */
    [data-status="draft"] {
      --status-color: var(--accent, #3d6655);
      --status-label: "Draft · 草案";
      --status-border: dashed;
      --status-decoration: dashed;
    }
    [data-status="staged"] {
      --status-color: var(--staged-color, light-dark(#326f91, #92bdd7));
      --status-label: "Staged · 待实现";
      --status-border: solid;
      --status-decoration: dotted;
    }
    [data-status="outdate"] {
      --status-color: var(--outdate-color, light-dark(#b54a45, #eaa29b));
      --status-label: "Outdate · 已过时";
      --status-border: solid;
      --status-decoration: wavy;
    }
    :is([data-status="draft"], [data-status="staged"], [data-status="outdate"]) {
      text-decoration-line: underline;
      text-decoration-style: var(--status-decoration);
      text-decoration-color: color-mix(in srgb, var(--status-color) 65%, transparent);
      text-decoration-thickness: 1px;
      text-underline-offset: 0.16em;
    }
    :is([data-status="draft"], [data-status="staged"], [data-status="outdate"]):is(div, section, article, aside, p, blockquote, pre, ul, ol, li, dl, dt, dd, figure, figcaption, table, h1, h2, h3, h4, h5, h6) {
      box-sizing: border-box;
      min-width: 0;
      margin-block: 1.25em;
      padding: 1em;
      border: 1px var(--status-border) color-mix(in srgb, var(--status-color) 32%, transparent);
      border-radius: 8px;
      background: color-mix(in srgb, var(--status-color) 4%, var(--notist-bg));
      text-decoration: none;
    }
    :is([data-status="draft"], [data-status="staged"], [data-status="outdate"]):is(div, section, article, aside, p, blockquote, pre, ul, ol, li, dl, dt, dd, figure, figcaption, table, h1, h2, h3, h4, h5, h6)::before {
      content: var(--status-label);
      display: block;
      margin-block-end: 0.75em;
      color: var(--status-color);
      font-size: 0.75rem;
      font-weight: 600;
      letter-spacing: 0.06em;
    }
    :is([data-status="draft"], [data-status="staged"], [data-status="outdate"]):is(div, section, article, aside, blockquote, li, figure) > :first-child {
      margin-block-start: 0;
    }
    :is([data-status="draft"], [data-status="staged"], [data-status="outdate"]):is(div, section, article, aside, blockquote, li, figure) > :last-child {
      margin-block-end: 0;
    }

    /* Subtle hover affordance when click-to-source is active */
    body.click-to-source main#content [data-notist-line]:hover {
      outline: 1px solid color-mix(in srgb, var(--notist-link) 22%, transparent);
      outline-offset: 2px;
      border-radius: 3px;
    }

    @keyframes notist-flash {
      0% { background-color: color-mix(in srgb, var(--notist-link) 22%, transparent); }
      100% { background-color: transparent; }
    }
    .notist-sync-flash {
      animation: notist-flash 0.65s ease-out;
    }
  </style>
</head>
<body>
  <div id="status-banner" role="status" aria-live="polite"></div>
  <main id="content" class="empty">Loading preview…</main>
  <script nonce="${nonce}">
    (function () {
      const vscode = acquireVsCodeApi();
      const contentEl = document.getElementById('content');
      const bannerEl = document.getElementById('status-banner');
      const loadedComponents = new Set();

      let scrollEditorWithPreview = true;
      let clickToSource = true;
      let ignoreScrollUntil = 0;
      let scrollRaf = 0;
      let hasRendered = false;

      function applyBodyFlags() {
        document.body.classList.toggle('click-to-source', clickToSource);
      }
      applyBodyFlags();

      function showBanner(kind, title, detail) {
        if (!title && !detail) {
          bannerEl.className = '';
          bannerEl.textContent = '';
          return;
        }
        bannerEl.className = 'visible' + (kind === 'warning' ? ' warning' : '');
        bannerEl.textContent = '';
        if (title) {
          const titleEl = document.createElement('div');
          titleEl.className = 'status-title';
          titleEl.textContent = title;
          bannerEl.appendChild(titleEl);
        }
        if (detail) {
          const detailEl = document.createElement('div');
          detailEl.textContent = detail;
          bannerEl.appendChild(detailEl);
        }
      }

      async function loadWebComponents(components) {
        if (!Array.isArray(components)) return;
        for (const comp of components) {
          if (!comp || !comp.tag || !comp.entryUri) continue;
          if (loadedComponents.has(comp.tag) || customElements.get(comp.tag)) {
            loadedComponents.add(comp.tag);
            continue;
          }
          loadedComponents.add(comp.tag);
          try {
            const mod = await import(comp.entryUri);
            if (!customElements.get(comp.tag)) {
              const Ctor = mod.default || Object.values(mod).find((v) => typeof v === 'function');
              if (typeof Ctor === 'function') {
                customElements.define(comp.tag, Ctor);
              }
            }
          } catch (err) {
            console.error('Notist: failed to load web component', comp.tag, err);
          }
        }
      }

      function getSourceMappedElements() {
        const all = Array.from(contentEl.querySelectorAll('[data-notist-line]'));
        // Prefer leaf-ish block elements (skip section containers that wrap children with finer spans)
        return all
          .filter((el) => el.tagName !== 'SECTION' || !el.querySelector('[data-notist-line]'))
          .map((el) => ({
            el,
            line: Number(el.getAttribute('data-notist-line')),
            lineEnd: Number(el.getAttribute('data-notist-line-end') ?? el.getAttribute('data-notist-line')),
            top: el.getBoundingClientRect().top + window.scrollY,
          }))
          .filter((item) => Number.isFinite(item.line))
          .sort((a, b) => a.line - b.line || a.top - b.top);
      }

      function scrollToLine(line) {
        const items = getSourceMappedElements();
        if (items.length === 0) return;

        let prev = null;
        let next = null;
        for (const item of items) {
          if (item.line <= line) {
            prev = item;
          } else {
            next = item;
            break;
          }
        }

        let targetY = 0;
        if (prev && next && next.line > prev.line) {
          const ratio = (line - prev.line) / (next.line - prev.line);
          targetY = prev.top + ratio * (next.top - prev.top);
        } else if (prev) {
          targetY = prev.top;
        } else if (next) {
          targetY = next.top;
        }

        ignoreScrollUntil = Date.now() + 260;
        window.scrollTo({ top: Math.max(0, targetY - 16), behavior: 'auto' });
      }

      window.addEventListener('scroll', () => {
        if (!scrollEditorWithPreview || Date.now() < ignoreScrollUntil) return;
        if (scrollRaf) return;
        scrollRaf = requestAnimationFrame(() => {
          scrollRaf = 0;
          if (Date.now() < ignoreScrollUntil) return;
          const items = getSourceMappedElements();
          if (items.length === 0) return;
          const scrollTop = window.scrollY + 24;
          let candidate = items[0];
          for (const item of items) {
            if (item.top <= scrollTop) {
              candidate = item;
            } else {
              break;
            }
          }
          vscode.postMessage({ type: 'revealLine', line: candidate.line });
        });
      }, { passive: true });

      contentEl.addEventListener('click', (event) => {
        // Ignore clicks inside Shadow DOM custom components or active text selection
        const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
        if (path.some((node) => node instanceof ShadowRoot)) {
          return;
        }
        const selection = window.getSelection();
        if (selection && !selection.isCollapsed) {
          return;
        }

        const target = event.target instanceof Element ? event.target : null;
        if (!target) return;

        const link = target.closest('a[href]');
        if (link) {
          const href = link.getAttribute('data-notist-href') || link.getAttribute('href') || '';
          event.preventDefault();
          if (href.startsWith('#')) {
            const id = decodeURIComponent(href.slice(1));
            const anchor = document.getElementById(id);
            if (anchor) {
              ignoreScrollUntil = Date.now() + 300;
              anchor.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }
            return;
          }
          if (/^(https?:|mailto:)/i.test(href)) {
            vscode.postMessage({ type: 'openExternal', href });
            return;
          }
          vscode.postMessage({ type: 'openLink', href });
          return;
        }

        if (!clickToSource) return;
        if (target.closest('button, input, select, textarea, label, summary, details')) {
          return;
        }
        // Avoid hijacking clicks on custom elements (tags containing '-')
        let cur = target;
        while (cur && cur !== contentEl) {
          if (cur.tagName && cur.tagName.includes('-')) {
            return;
          }
          cur = cur.parentElement;
        }

        const mapped = target.closest('[data-notist-line]');
        if (!mapped) return;
        const line = Number(mapped.getAttribute('data-notist-line'));
        const startAttr = mapped.getAttribute('data-notist-start');
        const utf16Start = startAttr !== null ? Number(startAttr) : undefined;
        if (!Number.isFinite(line)) return;
        mapped.classList.remove('notist-sync-flash');
        void mapped.offsetWidth;
        mapped.classList.add('notist-sync-flash');
        vscode.postMessage({
          type: 'jumpToSource',
          line,
          utf16Start: Number.isFinite(utf16Start) ? utf16Start : undefined,
        });
      });

      window.addEventListener('message', (event) => {
        const msg = event.data;
        if (!msg || typeof msg !== 'object') return;

        if (msg.type === 'config') {
          scrollEditorWithPreview = Boolean(msg.scrollEditorWithPreview);
          clickToSource = Boolean(msg.clickToSource);
          applyBodyFlags();
          return;
        }

        if (msg.type === 'scrollToLine') {
          scrollToLine(Number(msg.line));
          return;
        }

        if (msg.type === 'status') {
          showBanner(msg.kind || 'warning', msg.title || '', msg.detail || '');
          if (msg.clearContent) {
            contentEl.className = 'empty';
            contentEl.textContent = msg.placeholder || '';
            hasRendered = false;
          }
          return;
        }

        if (msg.type === 'render') {
          if (msg.error) {
            showBanner('error', 'Preview error (showing last valid output)', msg.error);
            if (!hasRendered) {
              contentEl.className = 'empty';
              contentEl.textContent = 'Fix the errors above to render the document.';
            }
            return;
          }

          const warnings = [];
          if (Array.isArray(msg.missingImports) && msg.missingImports.length > 0) {
            warnings.push('Missing imports: ' + msg.missingImports.join(', '));
          }
          if (Array.isArray(msg.missingData) && msg.missingData.length > 0) {
            warnings.push('Missing data files: ' + msg.missingData.join(', '));
          }
          if (Array.isArray(msg.missingAssets) && msg.missingAssets.length > 0) {
            warnings.push('Missing assets: ' + msg.missingAssets.join(', '));
          }
          if (warnings.length > 0) {
            showBanner('warning', 'Incomplete dependencies', warnings.join('\\n'));
          } else {
            showBanner('', '', '');
          }

          if (typeof msg.html === 'string') {
            const scrollY = window.scrollY;
            contentEl.className = msg.html.trim().length === 0 ? 'empty' : '';
            contentEl.innerHTML = msg.html.trim().length === 0 ? 'Empty document.' : msg.html;
            hasRendered = true;
            if (scrollY > 0) {
              ignoreScrollUntil = Date.now() + 120;
              window.scrollTo(0, scrollY);
            }
            void loadWebComponents(msg.components);
          }
        }
      });

      vscode.postMessage({ type: 'ready' });
    })();
  </script>
</body>
</html>`;
}
