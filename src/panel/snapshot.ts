// The picture of the panel for a report pack (0.8). Chrome can't photograph its own side panel
// (captureVisibleTab takes the web page), so the panel draws itself: a copy of its page, with the
// panel's own stylesheets and fonts inlined, inside an SVG <foreignObject>, painted onto a canvas.
// The whole page, top to bottom, rail included, as on screen: masked IDs stay masked. The test
// login is never drawn: its blocks are replaced by a line saying so.

/** Elements that hold the test login, here or in Re-check. */
const SECRET = '.qa-login, .rc-login, [data-secret]';
/** Chrome's canvas stops at 32,767 px a side; stay well inside it. */
const MAX_SIDE = 30000;

export interface PanelPicture {
  png: Blob;
  /** CSS pixels drawn. */
  width: number;
  height: number;
  scale: number;
  /** The page ran past MAX_SIDE and was cut. */
  cut: boolean;
}

let fontCss: Promise<string> | null = null;

function toBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

async function dataUrl(url: string): Promise<string> {
  const res = await fetch(url);
  const type = res.headers.get('content-type') || (url.endsWith('.woff2') ? 'font/woff2' : 'application/octet-stream');
  return `data:${type};base64,${toBase64(await res.arrayBuffer())}`;
}

/** The panel's stylesheets as text, with every url() turned into a data URL (fonts, mostly). */
async function styles(): Promise<string> {
  fontCss ??= (async () => {
    const parts: string[] = [];
    for (const sheet of Array.from(document.styleSheets)) {
      let rules: CSSRuleList;
      try {
        rules = sheet.cssRules;
      } catch {
        continue;
      }
      let text = Array.from(rules, (r) => r.cssText).join('\n');
      const base = sheet.href ?? location.href;
      const urls = [...new Set([...text.matchAll(/url\((['"]?)([^'")]+)\1\)/g)].map((m) => m[2]).filter((u) => !u.startsWith('data:')))];
      for (const u of urls) {
        const abs = new URL(u, base).href;
        const data = await dataUrl(abs).catch(() => null);
        if (data) text = text.split(u).join(data);
      }
      parts.push(text);
    }
    return parts.join('\n');
  })();
  return fontCss;
}

/** Copy what the DOM keeps only as properties (typed values, ticks, choices) into attributes, so the copy shows them. */
function syncForms(from: Element, to: Element): void {
  const a = from.querySelectorAll('input, textarea, select');
  const b = to.querySelectorAll('input, textarea, select');
  a.forEach((el, i) => {
    const c = b[i];
    if (!c) return;
    if (el instanceof HTMLInputElement) {
      if (el.type === 'checkbox' || el.type === 'radio') {
        if (el.checked) c.setAttribute('checked', '');
        else c.removeAttribute('checked');
      } else c.setAttribute('value', el.value);
    } else if (el instanceof HTMLTextAreaElement) c.textContent = el.value;
    else if (el instanceof HTMLSelectElement) {
      Array.from((c as HTMLSelectElement).options).forEach((o, j) => (j === el.selectedIndex ? o.setAttribute('selected', '') : o.removeAttribute('selected')));
    }
  });
}

/** The panel's page as a PNG. */
export async function panelPicture(root: HTMLElement = document.getElementById('app') ?? document.body): Promise<PanelPicture> {
  const css = await styles();
  const width = Math.ceil(document.documentElement.clientWidth);
  const full = Math.ceil(Math.max(document.documentElement.scrollHeight, root.scrollHeight, window.innerHeight));
  const scale = Math.max(1, Math.min(2, window.devicePixelRatio || 1, Math.floor(MAX_SIDE / full) || 1));
  const height = Math.min(full, Math.floor(MAX_SIDE / scale));

  const copy = root.cloneNode(true) as HTMLElement;
  syncForms(root, copy);
  // Other tabs' panels, kept hidden for when you go back: never in the picture.
  copy.querySelectorAll('.tab-view--kept').forEach((el) => el.remove());
  copy.querySelectorAll(SECRET).forEach((el) => {
    const note = document.createElement('div');
    note.className = el.className;
    note.setAttribute('style', 'padding:10px 12px;font-size:12px;color:#8a9088');
    note.textContent = 'Test login: never in a report.';
    el.replaceWith(note);
  });
  // Nothing in the copy may load or run anything.
  copy.querySelectorAll('script, iframe, object, embed').forEach((el) => el.remove());

  // body and html carry the panel's type and colours: the copy sits in a box that takes them on.
  const body = getComputedStyle(document.body);
  const html = getComputedStyle(document.documentElement);
  const bg = body.backgroundColor !== 'rgba(0, 0, 0, 0)' ? body.backgroundColor : html.backgroundColor;
  const box = document.createElement('div');
  box.className = document.body.className;
  box.setAttribute(
    'style',
    [
      `width:${width}px`,
      `min-height:${height}px`,
      `background:${bg}`,
      `color:${body.color}`,
      `font-family:${body.fontFamily}`,
      `font-size:${body.fontSize}`,
      `line-height:${body.lineHeight}`,
      `-webkit-font-smoothing:antialiased`,
      'margin:0',
      'overflow:hidden',
    ].join(';'),
  );
  // vh in the panel's CSS means the window: here, the whole picture.
  const style = document.createElement('style');
  style.textContent = `${css}\n.app,.shell{min-height:${height}px !important}`;
  box.append(style, copy);

  const xhtml = new XMLSerializer().serializeToString(box);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><foreignObject x="0" y="0" width="${width}" height="${height}">${xhtml}</foreignObject></svg>`;
  const img = new Image();
  img.decoding = 'sync';
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  await img.decode();
  // Let the inlined fonts settle before painting.
  await new Promise((r) => setTimeout(r, 60));

  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('no canvas');
  ctx.fillStyle = bg || '#0e100e';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.scale(scale, scale);
  ctx.drawImage(img, 0, 0, width, height);
  const png = await new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('no picture'))), 'image/png'));
  return { png, width, height, scale, cut: full > height };
}
