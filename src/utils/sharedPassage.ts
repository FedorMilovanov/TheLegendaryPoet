/** A link identifies UTF-16 offsets in one published reading flow. Never
 * search for "the closest" identical quotation after an editorial change. */
export const privateRegion = 'input,textarea,select,button,[contenteditable],[data-community-target],.section-chip,[data-poem-visual],[role="status"]';
const format = /^read1\.(essay|biography|poem-[a-zA-Z0-9_-]+)\.(\d+-[a-z0-9]+-\d+-[a-z0-9]+)\.(\d{1,7})\.(\d{1,7})$/;

// Derived directly from the published poem, biography or essay blocks.
export function readingEdition(source: string) {
  let tag = 2166136261;
  for (let i = 0; i < source.length; i++) tag = Math.imul(tag ^ source.charCodeAt(i), 16777619);
  return source.length + '-' + (tag >>> 0).toString(36);
}

function routeOf(flow: HTMLElement) {
  return flow.closest<HTMLElement>('[data-reading-route]')?.dataset.readingRoute;
}

/** Use the same text projection on both ends. Lazy image error messages,
 * controls and other transient UI must never shift a published passage.
 * Include the route and block boundaries so that inserting a duplicate also
 * changes the edition. The tag is for change detection, not authorization. */
function project(flow: HTMLElement) {
  const nodes: Text[] = [];
  const blocks = Array.from(flow.children, block => {
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    let text = '';
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.parentElement?.closest(privateRegion)) continue;
      nodes.push(node as Text);
      text += node.textContent;
    }
    return text;
  });
  const projection = readingEdition(JSON.stringify([routeOf(flow), flow.dataset.readingFlow, blocks]));
  return { nodes, edition: flow.dataset.readingEdition + '-' + projection };
}

export function linkToPassage(range: Range) {
  const root = range.commonAncestorContainer;
  const host = root instanceof Element ? root : root.parentElement;
  const flow = host?.closest<HTMLElement>('[data-reading-flow]');
  if (!flow || routeOf(flow) !== location.pathname.replace(/\/$/, '')) return;
  const { nodes, edition } = project(flow);
  let start = 0;
  for (const node of nodes) {
    if (range.intersectsNode(node)) {
      if (node === range.startContainer) start += range.startOffset;
      const length = range.toString().length;
      const key = ['read1', flow.dataset.readingFlow, edition, start, length].join('.');
      if (length && format.test(key)) return '#' + key;
      return;
    }
    start += node.length;
  }
}

export function resolvePassage(key: string, pathname: string) {
  const match = format.exec(key);
  if (!match) return;
  const [, name, version, offset, length] = match;
  const flows = Array.from(document.querySelectorAll<HTMLElement>('[data-reading-flow]')).filter(
    el => el.dataset.readingFlow === name && routeOf(el) === pathname.replace(/\/$/, ''),
  );
  if (flows.length !== 1) return;
  const [flow] = flows;
  const { nodes, edition } = project(flow);
  if (!Number(length) || edition !== version) return;
  const start = Number(offset);
  const end = start + Number(length);
  const range = document.createRange();
  let index = 0;
  for (const node of nodes) {
    const next = index + node.length;
    if (start >= index && start < next) range.setStart(node, start - index);
    if (end <= next) {
      range.setEnd(node, end - index);
      let block = range.startContainer.parentElement;
      while (block && block.parentElement !== flow) block = block.parentElement;
      if (!block || !range.toString().trim() || Array.from(flow.querySelectorAll(privateRegion)).some(el => range.intersectsNode(el))) return;
      // An inline verse wrapper includes the preceding newline, which
      // produces a jagged focus ring on the previous line when it wraps.
      const focus = range.startContainer.parentElement?.closest<HTMLElement>('[data-poem-canonical-word], p') ?? block;
      return { range, flow, block, focus };
    }
    index = next;
  }
}

export function paintPassage(range: Range) {
  // Leave the reader's selection and the React DOM intact.
  if (!globalThis.CSS?.highlights || !globalThis.Highlight) return;
  const mark = new Highlight(range);
  CSS.highlights.set('tlp-passage', mark);
  return () => {
    if (CSS.highlights.get('tlp-passage') === mark) CSS.highlights.delete('tlp-passage');
  };
}
