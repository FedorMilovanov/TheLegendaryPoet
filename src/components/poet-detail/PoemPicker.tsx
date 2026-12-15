import { useEffect, useRef, useState } from 'react';
import { BookOpen, ChevronDown } from 'lucide-react';
import { useLocation } from 'react-router';
import type { Poem } from '../../types/poet';
import './PoemPicker.css';

interface PoemPickerProps {
  poems: Poem[];
}

/** Hero shortcut to canonical poem anchors; the inline index owns navigation during long-form reading. */
export default function PoemPicker({ poems }: PoemPickerProps) {
  const detailsRef = useRef<HTMLDetailsElement>(null);
  // Router location observes both native fragment navigation and SPA search.
  const { hash: currentHash } = useLocation();
  const [heroVisible, setHeroVisible] = useState(true);
  const [indexVisible, setIndexVisible] = useState(false);
  const [readingVisible, setReadingVisible] = useState(false);

  useEffect(() => {
    const hero = document.querySelector('.poet-hero-surface');
    if (!hero) { setHeroVisible(false); return; }
    const observer = new IntersectionObserver(([entry]) => {
      setHeroVisible(Boolean(entry?.isIntersecting));
    });
    observer.observe(hero);
    return () => observer.disconnect();
  }, []);

  // Long-form poem text and Memory Places both own the reading surface.
  // Keep the closed floating shortcut out of either section so it cannot cover
  // verse or exhibit prose. Memory Places is lazy-loaded, so discover its
  // section once without polling or touching the shared page shell.
  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') {
      setReadingVisible(false);
      return;
    }
    const intersecting = new Set<Element>();
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) intersecting.add(entry.target);
        else intersecting.delete(entry.target);
      }
      setReadingVisible(intersecting.size > 0);
    }, { rootMargin: '80px 0px 80px 0px' });

    const heading = document.querySelector('.poet-lyric-heading');
    const readingSurface = heading?.parentElement;
    if (readingSurface) observer.observe(readingSurface);

    let mutationObserver: MutationObserver | undefined;
    const observeMemoryPlaces = () => {
      const memoryPlaces = document.querySelector('#memory-places');
      if (!memoryPlaces) return false;
      observer.observe(memoryPlaces);
      mutationObserver?.disconnect();
      return true;
    };

    if (!observeMemoryPlaces() && typeof MutationObserver !== 'undefined' && document.body) {
      mutationObserver = new MutationObserver(() => { observeMemoryPlaces(); });
      mutationObserver.observe(document.body, { childList: true, subtree: true });
    }

    return () => {
      mutationObserver?.disconnect();
      observer.disconnect();
      intersecting.clear();
    };
  }, [poems.length]);

  // The inline index already provides the same navigation. Suppress the
  // redundant closed shortcut while the index is in the reading viewport.
  // Supplementary JSON may replace an initially partial or absent index.
  // Rebind after the corpus changes, not only on the first route mount.
  useEffect(() => {
    const index = document.querySelector('.poet-reading-index');
    if (!index || typeof IntersectionObserver === 'undefined') {
      setIndexVisible(false);
      return;
    }
    const observer = new IntersectionObserver(([entry]) => {
      setIndexVisible(Boolean(entry?.isIntersecting));
    }, { rootMargin: '-100px 0px -100px 0px' });
    observer.observe(index);
    return () => observer.disconnect();
  }, [poems.length]);

  useEffect(() => {
    const dismissOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !detailsRef.current?.contains(event.target)) {
        detailsRef.current?.removeAttribute('open');
      }
    };
    const dismissEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && detailsRef.current?.open) {
        detailsRef.current.open = false;
        detailsRef.current.querySelector('summary')?.focus();
      }
    };
    document.addEventListener('pointerdown', dismissOutside);
    document.addEventListener('keydown', dismissEscape);
    return () => {
      document.removeEventListener('pointerdown', dismissOutside);
      document.removeEventListener('keydown', dismissEscape);
    };
  }, []);

  if (poems.length < 2) return null;

  const closeAfterChoice = () => {
    // Preserve native fragment navigation before collapsing the menu.
    requestAnimationFrame(() => detailsRef.current?.removeAttribute('open'));
  };

  return (
    <details ref={detailsRef} className="poet-poem-picker" data-poem-picker data-hero-visible={heroVisible ? 'true' : 'false'} data-index-visible={indexVisible ? 'true' : 'false'} data-reading-visible={readingVisible ? 'true' : 'false'}>
      <summary aria-label="Выбрать стихотворение" title="Выбрать стихотворение">
        <BookOpen size={17} aria-hidden="true" />
        <span>Выбрать стих</span>
        <span className="poet-poem-picker-count" aria-label={poems.length + ' стихотворений'}>{poems.length}</span>
        <ChevronDown className="poet-poem-picker-chevron" size={16} aria-hidden="true" />
      </summary>
      <nav className="poet-poem-picker-menu" aria-label="Быстрый выбор стихотворения">
        <p className="poet-poem-picker-title">Перейти к стихотворению</p>
        <ol>
          {poems.map((poem, index) => (
            <li key={poem.id}>
              <a
                href={'#poem-' + poem.id}
                aria-current={currentHash === '#poem-' + poem.id ? 'location' : undefined}
                onClick={closeAfterChoice}
              >
                <span className="poet-poem-picker-number" aria-hidden="true">{String(index + 1).padStart(2, '0')}</span>
                <span className="poet-poem-picker-name">{poem.title}</span>
                <small>{poem.yearLabel ?? poem.year ?? '—'}</small>
              </a>
            </li>
          ))}
        </ol>
      </nav>
    </details>
  );
}
