/**
 * KineticText - per-letter spring hover + long-dwell focus mode.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { motion, useReducedMotion, type Variants } from 'framer-motion';

interface KineticTextProps {
  text: string;
  className?: string;
  stagger?: number;
  variant?: 'wave' | 'glow';
  tag?: 'h1' | 'h2' | 'h3' | 'span' | 'p';
  focusMode?: boolean;
  sharedFocusKey?: string | null;
  onSharedFocusChange?: (key: string | null) => void;
  focusKeyPrefix?: string;
  focusScale?: number;
}

const waveVariants: Variants = {
  rest: { y: 0, rotateZ: 0 },
  hover: {
    y: -4,
    rotateZ: [-1.5, 1.5, 0],
    transition: { type: 'spring', stiffness: 520, damping: 16, mass: 0.5 },
  },
};

const glowVariants: Variants = {
  rest: { scale: 1 },
  hover: {
    scale: 1.18,
    transition: { type: 'spring', stiffness: 600, damping: 20 },
  },
};

export default function KineticText({
  text,
  className = '',
  stagger = 0.03,
  variant = 'wave',
  tag: Tag = 'span',
  focusMode = true,
  sharedFocusKey,
  onSharedFocusChange,
  focusKeyPrefix = text,
  focusScale = 1.14,
}: KineticTextProps) {
  const reduceMotion = useReducedMotion();
  const variants = variant === 'glow' ? glowVariants : waveVariants;
  const words = text.split(' ');
  const [focusIdx, setFocusIdx] = useState<number | null>(null);
  const dwellTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const startDwell = useCallback((globalIdx: number, key: string) => {
    if (!focusMode) return;
    if (dwellTimer.current) clearTimeout(dwellTimer.current);
    dwellTimer.current = setTimeout(() => {
      if (onSharedFocusChange) onSharedFocusChange(key);
      else setFocusIdx(globalIdx);
    }, 720);
  }, [focusMode, onSharedFocusChange]);

  const cancelDwell = useCallback(() => {
    if (dwellTimer.current) clearTimeout(dwellTimer.current);
    dwellTimer.current = null;
    if (onSharedFocusChange) onSharedFocusChange(null);
    else setFocusIdx(null);
  }, [onSharedFocusChange]);

  useEffect(() => () => { if (dwellTimer.current) clearTimeout(dwellTimer.current); }, []);

  const isFocusActive = onSharedFocusChange ? sharedFocusKey !== null : focusIdx !== null;
  let globalCounter = 0;

  return (
    <Tag className={`inline-flex flex-wrap ${className}`} onPointerLeave={cancelDwell}>
      {/* Read the phrase once for every tag; visual letters stay decorative. */}
      <span className="sr-only">{text}</span>
      {words.map((word, wi) => (
        <span key={wi} className="kinetic-word mr-[0.28em] inline-flex last:mr-0" aria-hidden>
          {Array.from(word).map((char, ci) => {
            const idx = globalCounter++;
            const letterKey = `${focusKeyPrefix}-${idx}`;
            const isFocused = onSharedFocusChange ? sharedFocusKey === letterKey : isFocusActive && focusIdx === idx;
            const isSibling = isFocusActive && !isFocused;

            return (
              <motion.span
                key={`${wi}-${ci}`}
                className="kinetic-letter inline-block cursor-default select-none"
                initial="rest"
                whileHover={!reduceMotion && !isFocusActive ? 'hover' : undefined}
                onPointerEnter={event => {
                  if (!reduceMotion && event.pointerType !== 'touch') startDwell(idx, letterKey);
                }}
                onPointerLeave={cancelDwell}
              >
                <motion.span
                  className="kinetic-ink pointer-events-none"
                  variants={variants}
                  animate={
                    isFocused
                      ? {
                          scale: focusScale,
                          y: -4,
                          textShadow: '0 0 8px rgba(216,253,255,0.48), 0 0 18px rgba(0,212,255,0.38)',
                          transition: { duration: 0.95, ease: [0.16, 1, 0.3, 1] },
                        }
                      : isSibling
                        ? {
                            scale: 1,
                            y: 0,
                            opacity: 0.9,
                            textShadow: 'none',
                            transition: { duration: 0.6, ease: [0.16, 1, 0.3, 1] },
                          }
                        : {
                            scale: 1,
                            y: 0,
                            opacity: 1,
                            textShadow: 'none',
                            transition: { duration: 0.5, ease: [0.16, 1, 0.3, 1] },
                          }
                  }
                  transition={{ delay: (wi * 6 + ci) * stagger }}
                  style={{ display: 'inline-block', zIndex: isFocused ? 10 : 1, position: 'relative', transformOrigin: 'center center' }}
                >
                  {char}
                </motion.span>
              </motion.span>
            );
          })}
        </span>
      ))}
    </Tag>
  );
}