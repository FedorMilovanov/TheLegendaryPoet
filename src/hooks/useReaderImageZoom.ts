import { useEffect, useRef, useState, type PointerEvent } from 'react';

/** All documentary viewers pan a native scrollport; only their fit policy and
 * magnification differ. Auto margins keep every edge reachable. Touch,
 * trackpad, scrollbar and keyboard scrolling remain browser-owned. */
export function useReaderImageZoom(imageKey: string, enabled = true, centerOnZoom = true) {
  const stageRef = useRef<HTMLDivElement>(null);
  const [zoomed, setZoomed] = useState(false);
  const pan = useRef<{ id: number; x: number; y: number; left: number; top: number } | null>(null);
  useEffect(() => {
    pan.current = null;
    const stage = stageRef.current;
    if (!enabled || !stage) return;
    stage.scrollTo(
      zoomed && centerOnZoom ? (stage.scrollWidth - stage.clientWidth) / 2 : 0,
      zoomed && centerOnZoom ? (stage.scrollHeight - stage.clientHeight) / 2 : 0,
    );
  }, [enabled, imageKey, zoomed, centerOnZoom]);

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (!zoomed || !event.isPrimary || event.pointerType !== 'mouse' || event.button !== 0 ||
        !(event.target instanceof HTMLImageElement)) return;
    const stage = event.currentTarget;
    if (stage.scrollWidth <= stage.clientWidth && stage.scrollHeight <= stage.clientHeight) return;
    pan.current = { id: event.pointerId, x: event.clientX, y: event.clientY, left: stage.scrollLeft, top: stage.scrollTop };
    event.target.setPointerCapture(event.pointerId);
    stage.focus({ preventScroll: true });
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const start = pan.current;
    if (!start || start.id !== event.pointerId) return;
    event.currentTarget.scrollTo(start.left + start.x - event.clientX, start.top + start.y - event.clientY);
  };
  const endPan = (event: PointerEvent<HTMLDivElement>) => {
    onPointerMove(event);
    if (pan.current?.id === event.pointerId) pan.current = null;
  };
  const cancelPan = (event: PointerEvent<HTMLDivElement>) => {
    if (pan.current?.id === event.pointerId) pan.current = null;
  };

  return { stageRef, zoomed, setZoomed, panHandlers: {
    onPointerDown, onPointerMove, onPointerUp: endPan, onPointerCancel: cancelPan, onLostPointerCapture: cancelPan,
  } };
}
