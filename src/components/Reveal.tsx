import { useEffect, useRef, useState, type CSSProperties, type RefObject } from 'react';
import { useReducedMotion } from 'framer-motion';

type Direction = 'up' | 'down' | 'left' | 'right' | 'none';

interface RevealProps {
  children: React.ReactNode;
  direction?: Direction;
  delay?: number;
  duration?: number;
  distance?: number;
  threshold?: number;
  className?: string;
  once?: boolean;
  blur?: boolean;
}

interface ReliableInViewOptions {
  threshold?: number;
  once?: boolean;
  enabled?: boolean;
}

interface ReliableInViewResult<T extends HTMLElement> {
  ref: RefObject<T | null>;
  inView: boolean;
}

const BOOTSTRAP_CHECK_DELAYS_MS = [0, 80, 240, 600, 1_200, 2_200] as const;
const GEOMETRY_FALLBACK_DELAY_MS = 96;
const REVEAL_MOTION_QUERY = '(hover: hover) and (pointer: fine) and (min-width: 1025px) and (prefers-reduced-motion: no-preference)';

function useRevealMotionEligibility() {
  const [enabled, setEnabled] = useState(false);

  useEffect(() => {
    const media = window.matchMedia(REVEAL_MOTION_QUERY);
    const update = () => setEnabled(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);

  return enabled;
}

function hiddenTransform(direction: Direction, distance: number) {
  const offsets: Record<Direction, { x: number; y: number }> = {
    up: { x: 0, y: distance },
    down: { x: 0, y: -distance },
    left: { x: distance, y: 0 },
    right: { x: -distance, y: 0 },
    none: { x: 0, y: 0 },
  };
  const { x, y } = offsets[direction];
  return x + 'px ' + y + 'px';
}

export function useReliableInView<T extends HTMLElement>({
  threshold = 0.1,
  once = true,
  enabled = true,
}: ReliableInViewOptions = {}): ReliableInViewResult<T> {
  const ref = useRef<T>(null);
  const [inView, setInView] = useState(false);

  useEffect(() => {
    const element = ref.current;
    // Static touch, compact and reduced-motion surfaces are already readable.
    // Do not install observers, scroll listeners or bootstrap timers for them.
    if (!element || !enabled) return;

    const boundedThreshold = Math.min(1, Math.max(0, threshold));
    let revealed = false;
    let disposed = false;
    let frame = 0;
    let geometryFallbackTimer = 0;
    const delayedChecks: number[] = [];

    const setVisible = (visible: boolean) => {
      if (disposed) return;
      if (visible) {
        if (once && revealed) return;
        revealed = true;
        setInView(true);
        return;
      }
      if (!once) setInView(false);
    };

    const checkGeometry = () => {
      if (disposed || (once && revealed)) return;

      const rect = element.getBoundingClientRect();
      const visualViewport = window.visualViewport;
      const viewportLeft = visualViewport?.offsetLeft ?? 0;
      const viewportTop = visualViewport?.offsetTop ?? 0;
      const viewportRight = viewportLeft + (visualViewport?.width ?? window.innerWidth);
      const viewportBottom = viewportTop + (visualViewport?.height ?? window.innerHeight);
      const intersectionWidth = Math.max(0, Math.min(rect.right, viewportRight) - Math.max(rect.left, viewportLeft));
      const intersectionHeight = Math.max(0, Math.min(rect.bottom, viewportBottom) - Math.max(rect.top, viewportTop));
      const targetArea = Math.max(1, rect.width * rect.height);
      const intersectionRatio = (intersectionWidth * intersectionHeight) / targetArea;
      const visible = rect.width > 2
        && rect.height > 2
        && intersectionWidth > 1
        && intersectionHeight > 1
        && intersectionRatio >= boundedThreshold;

      setVisible(visible);
    };

    const clearScheduledGeometryCheck = () => {
      if (frame) {
        window.cancelAnimationFrame(frame);
        frame = 0;
      }
      if (geometryFallbackTimer) {
        window.clearTimeout(geometryFallbackTimer);
        geometryFallbackTimer = 0;
      }
    };

    const flushGeometryCheck = () => {
      clearScheduledGeometryCheck();
      checkGeometry();
    };

    const scheduleGeometryCheck = () => {
      if (disposed || (once && revealed)) return;
      if (!frame) frame = window.requestAnimationFrame(flushGeometryCheck);
      if (!geometryFallbackTimer) {
        geometryFallbackTimer = window.setTimeout(flushGeometryCheck, GEOMETRY_FALLBACK_DELAY_MS);
      }
    };

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting && entry.intersectionRatio >= boundedThreshold) {
          setVisible(true);
        } else {
          setVisible(false);
          scheduleGeometryCheck();
        }
      },
      { threshold: boundedThreshold },
    );
    observer.observe(element);

    const resizeObserver = typeof ResizeObserver === 'undefined'
      ? null
      : new ResizeObserver(scheduleGeometryCheck);
    resizeObserver?.observe(element);

    window.addEventListener('scroll', scheduleGeometryCheck, { passive: true });
    document.addEventListener('scroll', scheduleGeometryCheck, { capture: true, passive: true });
    window.addEventListener('resize', scheduleGeometryCheck, { passive: true });
    window.addEventListener('pageshow', scheduleGeometryCheck);
    document.addEventListener('visibilitychange', scheduleGeometryCheck);
    window.visualViewport?.addEventListener('scroll', scheduleGeometryCheck, { passive: true });
    window.visualViewport?.addEventListener('resize', scheduleGeometryCheck, { passive: true });

    for (const delay of BOOTSTRAP_CHECK_DELAYS_MS) {
      delayedChecks.push(window.setTimeout(scheduleGeometryCheck, delay));
    }

    return () => {
      disposed = true;
      clearScheduledGeometryCheck();
      for (const timer of delayedChecks) window.clearTimeout(timer);
      observer.disconnect();
      resizeObserver?.disconnect();
      window.removeEventListener('scroll', scheduleGeometryCheck);
      document.removeEventListener('scroll', scheduleGeometryCheck, true);
      window.removeEventListener('resize', scheduleGeometryCheck);
      window.removeEventListener('pageshow', scheduleGeometryCheck);
      document.removeEventListener('visibilitychange', scheduleGeometryCheck);
      window.visualViewport?.removeEventListener('scroll', scheduleGeometryCheck);
      window.visualViewport?.removeEventListener('resize', scheduleGeometryCheck);
    };
  }, [enabled, once, threshold]);

  return { ref, inView };
}

export default function Reveal({
  children,
  direction = 'up',
  delay = 0,
  duration = 0.78,
  distance = 30,
  threshold = 0.1,
  className = '',
  once = true,
  blur = true,
}: RevealProps) {
  const motionEligible = useRevealMotionEligibility();
  const { ref, inView } = useReliableInView<HTMLDivElement>({ threshold, once, enabled: motionEligible });
  const prefersReduced = useReducedMotion();
  const revealed = Boolean(prefersReduced || inView);
  // The stylesheet owns visual eligibility and presentation. Content is
  // readable by default; only the fine-pointer desktop policy may animate it.
  const style = {
    '--reveal-offset': hiddenTransform(direction, distance),
    '--reveal-blur': blur ? 'blur(6px)' : 'blur(0px)',
    '--reveal-duration': duration + 's',
    '--reveal-delay': delay + 's',
  } as CSSProperties;

  return (
    <div
      ref={ref}
      className={className}
      data-reveal-state={revealed ? 'visible' : 'hidden'}
      data-reveal-motion={motionEligible ? 'active' : 'static'}
      style={style}
    >
      {children}
    </div>
  );
}
