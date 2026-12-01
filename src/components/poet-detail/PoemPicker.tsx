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

  useEffect(() => {
    const hero = document.querySelector('.poet-hero-surface');
    if (!hero) { setHeroVisible(false); return; }
    const observer = new IntersectionObserver(([entry]) => {
      setHeroVisible(Boolean(entry?.isIntersecting));
    });
    observer.observe(hero);
    return () => observer.disconnect();
  }, []);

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
    <details ref={detailsRef} className="poet-poem-picker" data-poem-picker data-hero-visible={heroVisible ? 'true' : 'false'} data-index-visible={indexVisible ? 'true' : 'false'}>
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
