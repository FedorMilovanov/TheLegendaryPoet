import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { readingEdition } from '../../utils/sharedPassage';

// The poem can contain thousands of words. Keep idle ink as ordinary
// inline boxes. Colour and underline never move the selectable word.
const read = { color: '#d4af37' };
const hovered = { ...read, textDecoration: 'underline', textUnderlineOffset: '0.22em', textDecorationThickness: '1px' };
const focused = { ...hovered, color: '#f5e6a3', textShadow: '0 0 12px rgba(212,175,55,0.42)' };

/**
 * Word-by-word reading effect with a separate semantic/canonical text layer.
 *
 * The canonical layer owns the actual poem string for copy, selection and
 * assistive technology. The animated layer is presentation-only and excluded
 * from the accessibility tree.
 */
export default function InteractivePoemText({ text, poemId }: { text: string; poemId: string }) {
  const edition = useMemo(() => readingEdition(text), [text]);
  const lines = useMemo(() => text.split('\n').map((line) => line.split(/(\s+)/u)), [text]);
  const [focusedWord, setFocusedWord] = useState<string | null>(null);
  const [hoveredWord, setHoveredWord] = useState<string | null>(null);
  const [readWords, setReadWords] = useState<Set<string>>(() => new Set());
  const dwellTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hoveredWordRef = useRef<string | null>(null);

  const startDwell = useCallback((key: string) => {
    if (dwellTimer.current) clearTimeout(dwellTimer.current);
    hoveredWordRef.current = key;
    setHoveredWord(key);
    setReadWords((prev) => {
      if (prev.has(key)) return prev;
      const next = new Set(prev);
      next.add(key);
      return next;
    });
    dwellTimer.current = setTimeout(() => {
      if (hoveredWordRef.current === key) setFocusedWord(key);
    }, 650);
  }, []);

  const stopDwell = useCallback(() => {
    if (dwellTimer.current) clearTimeout(dwellTimer.current);
    dwellTimer.current = null;
    hoveredWordRef.current = null;
    setHoveredWord(null);
    setFocusedWord(null);
  }, []);

  useEffect(() => {
    return () => {
      if (dwellTimer.current) clearTimeout(dwellTimer.current);
    };
  }, []);

  return (
    <div
      data-poem-text
      className="theme-dark-island poem-reader-surface relative mb-12 overflow-hidden rounded-[2rem] border border-luxury-gold/5 px-4 py-8 text-2xl leading-[2] tracking-wide shadow-inner sm:px-8 md:px-12"
      onPointerLeave={stopDwell}
    >
      {/* Both planes share identical tokens, whitespace, word boxes and wrapping.
          Dwell changes only the ink colour and underline. */}
      <div className="grid whitespace-pre-wrap">
        <span
        data-poem-canonical
        data-reading-flow={`poem-${poemId}`}
        data-reading-edition={edition}
        className="pointer-events-auto relative z-0 col-start-1 row-start-1 block min-w-0 whitespace-pre-wrap text-transparent selection:bg-luxury-gold/35 selection:text-transparent"
        style={{ userSelect: 'text', WebkitUserSelect: 'text' }}
      >
        {lines.map((tokens, lineIdx) => {
          let wordIdx = 0;
          return (
            <span key={lineIdx}>
              {lineIdx > 0 ? '\n' : ''}
              {tokens.map((token, tokenIdx) => {
                if (token === '' || /^\s+$/u.test(token)) return token;
                const key = `${lineIdx}-${wordIdx++}`;
                return (
                  <span
                    key={`${tokenIdx}-${token}`}
                    data-poem-canonical-word
                    onPointerEnter={event => {
                      if (event.pointerType === 'mouse' && !event.buttons) startDwell(key);
                    }}
                    onPointerDown={stopDwell}
                    onPointerCancel={stopDwell}
                    onPointerLeave={stopDwell}
                    className="inline-block max-w-full break-words cursor-text text-transparent"
                  >
                    {token}
                  </span>
                );
              })}
            </span>
          );
        })}
      </span>

      <div
        data-poem-visual
        aria-hidden="true"
        style={{ userSelect: 'none', WebkitUserSelect: 'none' }}
        className="pointer-events-none relative z-10 col-start-1 row-start-1 min-w-0"
      >
        {lines.map((tokens, lineIdx) => {
          let nextWordIdx = 0;
          return (
            <div key={lineIdx} className="inline">
              {lineIdx > 0 ? '\n' : ''}
              {tokens.map(word => {
                if (word === '' || /^\s+$/u.test(word)) return word;
                const key = `${lineIdx}-${nextWordIdx++}`;
                const ink = focusedWord === key ? focused
                  : hoveredWord === key ? hovered
                    : readWords.has(key) ? read : undefined;
                return (
                  <span
                    key={key}
                    className="inline-block max-w-full break-words text-white/90 motion-safe:transition-colors motion-safe:duration-300"
                    style={ink}
                  >
                    {word}
                  </span>
                );
              })}
            </div>
          );
        })}
      </div>
      </div>

      <div className="pointer-events-none absolute inset-0 z-20 bg-[radial-gradient(circle_at_center,rgba(212,175,55,0.03),transparent_70%)]" />
    </div>
  );
}
