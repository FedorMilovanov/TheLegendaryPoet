import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import {
  acquireOverlayLock,
  canRestoreOverlayFocus,
  type OverlayLockHandle,
} from '../utils/overlayRuntime';
import { startNativeDialogEntrance, startNativeDialogExit } from '../utils/nativeDialogExit';
import { focusProgrammatically, scheduleProgrammaticFocus } from '../utils/focusRuntime';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'summary',
  '[contenteditable="true"]',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

function getFocusableElements(dialog: HTMLElement | null) {
  if (!dialog) return [];
  return [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)].filter((element) => {
    if (element.closest('[inert]')) return false;
    if (element.getAttribute('aria-hidden') === 'true') return false;
    return element.getClientRects().length > 0;
  });
}

interface DialogSurfaceOptions {
  open: boolean;
  dialogRef: RefObject<HTMLElement | null>;
  initialFocusRef?: RefObject<HTMLElement | null>;
  onClose: () => void;
  label?: string;
  closeOnEscape?: boolean;
  restoreFocus?: boolean;
  restoreFocusRef?: RefObject<boolean | null>;
  returnFocusRef?: RefObject<HTMLElement | null>;
  returnFocusResolverRef?: RefObject<(() => HTMLElement | null) | null>;
  /** Animated dialogs retain their overlay lease until AnimatePresence exit completion. */
  deferReleaseUntilUnmount?: boolean;
}

/**
 * Shared lifecycle for modal surfaces: stack-safe page locking, focus entry,
 * focus containment, Escape handling and focus restoration. It intentionally
 * owns no visual markup, so every surface keeps its own design.
 */
export function useDialogSurface({
  open,
  dialogRef,
  initialFocusRef,
  onClose,
  label = 'dialog',
  closeOnEscape = true,
  restoreFocus = true,
  restoreFocusRef,
  returnFocusRef,
  returnFocusResolverRef,
  deferReleaseUntilUnmount = false,
}: DialogSurfaceOptions) {
  const handleRef = useRef<OverlayLockHandle | null>(null);

  // A keyed modal can replace its DOM node while staying logically open (for
  // example when the active track changes). Keep the stack's focus root live.
  useEffect(() => {
    if (open) handleRef.current?.setRoot(dialogRef.current);
  });

  useEffect(() => {
    if (!open) return;

    const previouslyFocused = returnFocusRef?.current ?? (document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null);
    const handle = acquireOverlayLock(label, dialogRef.current);
    handleRef.current = handle;
    handle.setEscapeHandler(closeOnEscape ? () => {
      // Non-animated surfaces may release on Escape. Animated surfaces must
      // preserve focus, inertness and scroll ownership while their exiting
      // dialog is still mounted and pointer-active.
      try {
        onClose();
      } finally {
        if (!deferReleaseUntilUnmount) handle.release();
      }
    } : null);

    // Acquire keyboard ownership with the overlay lease, even if a frame stalls.
    const focusInside = () => {
      const root = dialogRef.current;
      if (!handle.isTopmost() || root?.contains(document.activeElement)) return;
      (initialFocusRef?.current ?? getFocusableElements(root)[0] ?? root)?.focus({ preventScroll: true });
    };
    focusInside();
    const focusFrame = window.requestAnimationFrame(focusInside);

    const onKeyDown = (event: KeyboardEvent) => {
      if (!handle.isTopmost() || event.key !== 'Tab') return;
      const focusable = getFocusableElements(dialogRef.current);
      if (focusable.length === 0) {
        event.preventDefault();
        dialogRef.current?.focus({ preventScroll: true });
        return;
      }

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      const activeInside = active instanceof Node && Boolean(dialogRef.current?.contains(active));

      if (!activeInside) {
        event.preventDefault();
        (event.shiftKey ? last : first)?.focus({ preventScroll: true });
      } else if (event.shiftKey && active === first) {
        event.preventDefault();
        last?.focus({ preventScroll: true });
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first?.focus({ preventScroll: true });
      }
    };

    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.cancelAnimationFrame(focusFrame);
      document.removeEventListener('keydown', onKeyDown, true);
      const resolveReturnFocus = returnFocusResolverRef?.current;
      handle.release();
      if (handleRef.current === handle) handleRef.current = null;

      const shouldRestoreFocus = restoreFocusRef?.current ?? restoreFocus;
      if (shouldRestoreFocus && (resolveReturnFocus || previouslyFocused)) {
        // The explicit replacement may already be visible after a breakpoint
        // change. Restore it in this commit when the closing surface left no
        // focus behind. Waiting on two frames can strand focus on the body.
        const ready = document.activeElement === document.body && resolveReturnFocus?.();
        if (ready && ready.isConnected && ready.getClientRects().length && canRestoreOverlayFocus(ready)
            && focusProgrammatically(ready)) return;
        scheduleProgrammaticFocus(() => {
          // A later activation must never inherit an older deferred return.
          if (returnFocusResolverRef && returnFocusResolverRef.current !== resolveReturnFocus) return null;
          if (resolveReturnFocus) {
            const target = resolveReturnFocus();
            return target?.isConnected && canRestoreOverlayFocus(target) ? target : null;
          }
          return previouslyFocused?.isConnected && canRestoreOverlayFocus(previouslyFocused)
            ? previouslyFocused
            : null;
        });
      }
    };
  }, [closeOnEscape, deferReleaseUntilUnmount, dialogRef, initialFocusRef, label, onClose, open, restoreFocus, restoreFocusRef, returnFocusRef, returnFocusResolverRef]);

  return {
    isTopmost: useCallback(() => handleRef.current?.isTopmost() ?? false, []),
  };
}

/**
 * Match overlay ownership to the lifetime of the painted modal, not merely
 * the logical open flag. Framer Motion keeps exiting nodes mounted until its
 * onExitComplete callback, including reduced-motion exits.
 *
 * Reopening during exit is safe: the completion callback checks the latest
 * logical state before relinquishing the shared overlay lock.
 */
export function useDialogExitLifetime(logicalOpen: boolean) {
  const [retained, setRetained] = useState(logicalOpen);
  const latestOpen = useRef(logicalOpen);
  latestOpen.current = logicalOpen;

  useEffect(() => {
    if (logicalOpen) setRetained(true);
  }, [logicalOpen]);

  const onExitComplete = useCallback(() => {
    if (!latestOpen.current) setRetained(false);
  }, []);

  return { lockOpen: logicalOpen || retained, onExitComplete };
}

/**
 * Use a compositor-owned Web Animations exit for the immersive player.
 * Framer's presence completion may be starved in WebKit even after Escape was
 * received. The painted dialog and its shared overlay lease remain together:
 * native completion or explicit terminal visual removal ends the exit.
 * The bounded liveness guard never releases the overlay lock independently.
 */
export function useNativeDialogExitLifetime(
  logicalOpen: boolean,
  dialogRef: RefObject<HTMLElement | null>,
) {
  const [retained, setRetained] = useState(logicalOpen);
  const latestOpen = useRef(logicalOpen);
  latestOpen.current = logicalOpen;
  const exitFrom = useRef(1);

  // All layout cleanups precede the next layout setups. Cancel the old
  // entrance before the exit starts, retaining its last painted opacity.
  // The root is stable across track changes, including focused controls.
  useLayoutEffect(() => {
    if (!logicalOpen) return;
    exitFrom.current = 1;
    const surface = dialogRef.current;
    if (!surface?.isConnected || typeof surface.animate !== 'function') return;
    const stopEntrance = startNativeDialogEntrance(surface);
    return () => { exitFrom.current = stopEntrance(); };
  }, [logicalOpen, dialogRef]);

  useLayoutEffect(() => {
    if (logicalOpen) {
      setRetained(true);
      return;
    }
    if (!retained) return;
    const surface = dialogRef.current;
    if (!surface?.isConnected || document.visibilityState === 'hidden' ||
        typeof surface.animate !== 'function') {
      setRetained(false);
      return;
    }
    return startNativeDialogExit(surface, () => !latestOpen.current, () => setRetained(false), exitFrom.current);
  }, [logicalOpen, retained, dialogRef]);

  return { lockOpen: logicalOpen || retained };
}
