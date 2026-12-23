import { useCallback, useEffect, useRef, useState } from 'react';

const activeDialogs = new Set<HTMLDialogElement>();

function syncDocumentScrollLock(): void {
  if (typeof document === 'undefined') return;
  document.documentElement.classList.toggle('has-open-dialog', activeDialogs.size > 0);
}

export function useNativeDialog(
  open: boolean,
  onClose: () => void
): (node: HTMLDialogElement | null) => void {
  const [dialogEl, setDialogEl] = useState<HTMLDialogElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const openRef = useRef(open);
  openRef.current = open;
  const previousFocusRef = useRef<HTMLElement | null>(null);

  const restoreFocus = useCallback(() => {
    const prev = previousFocusRef.current;
    previousFocusRef.current = null;
    if (prev && prev.isConnected && typeof prev.focus === 'function') {
      try {
        prev.focus({ preventScroll: true });
      } catch {
        // Ignore if previously focused element is no longer focusable
      }
    }
  }, []);

  const refCallback = useCallback((node: HTMLDialogElement | null) => {
    setDialogEl(node);
  }, []);

  // Open / close native modal whenever element mounts or `open` toggles
  useEffect(() => {
    if (!dialogEl) return;

    if (open) {
      if (!dialogEl.open) {
        const active = document.activeElement;
        previousFocusRef.current =
          active instanceof HTMLElement && active !== document.body && active !== document.documentElement
            ? active
            : null;
        dialogEl.returnValue = '';
        dialogEl.showModal();
      }
      activeDialogs.add(dialogEl);
      syncDocumentScrollLock();
    } else {
      if (dialogEl.open) {
        dialogEl.close();
      }
      if (activeDialogs.delete(dialogEl)) {
        syncDocumentScrollLock();
        restoreFocus();
      }
    }
  }, [dialogEl, open, restoreFocus]);

  // Attach close, cancel, Escape keydown, and backdrop light-dismiss listeners whenever <dialog> mounts
  useEffect(() => {
    if (!dialogEl) return;

    const handleClose = () => {
      dialogEl.returnValue = '';
      const wasTracked = activeDialogs.delete(dialogEl);
      syncDocumentScrollLock();
      if (wasTracked) {
        restoreFocus();
      }
      if (openRef.current) {
        onCloseRef.current();
      }
    };

    const handleCancel = (e: Event) => {
      e.preventDefault();
      if (dialogEl.open) {
        dialogEl.close();
      } else {
        handleClose();
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || !dialogEl.open) return;
      const openList = Array.from(activeDialogs);
      if (openList.length > 0 && openList[openList.length - 1] !== dialogEl) return;
      e.preventDefault();
      e.stopPropagation();
      dialogEl.close();
    };

    dialogEl.addEventListener('close', handleClose);
    dialogEl.addEventListener('cancel', handleCancel);
    document.addEventListener('keydown', handleKeyDown);

    // Light-dismiss fallback for browsers without native `closedby="any"` (or dialogs omitting the attribute)
    let cleanupBackdrop: (() => void) | null = null;
    const hasNativeClosedByAny =
      'closedBy' in HTMLDialogElement.prototype && dialogEl.getAttribute('closedby') === 'any';
    if (!hasNativeClosedByAny) {
      let pressedOutside = false;
      const isOutside = (e: PointerEvent) => {
        const r = dialogEl.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      const onDown = (e: PointerEvent) => {
        pressedOutside = isOutside(e);
      };
      const onUp = (e: PointerEvent) => {
        if (pressedOutside && isOutside(e) && dialogEl.open) {
          dialogEl.close();
        }
        pressedOutside = false;
      };
      dialogEl.addEventListener('pointerdown', onDown);
      dialogEl.addEventListener('pointerup', onUp);
      cleanupBackdrop = () => {
        dialogEl.removeEventListener('pointerdown', onDown);
        dialogEl.removeEventListener('pointerup', onUp);
      };
    }

    return () => {
      dialogEl.removeEventListener('close', handleClose);
      dialogEl.removeEventListener('cancel', handleCancel);
      document.removeEventListener('keydown', handleKeyDown);
      cleanupBackdrop?.();
      if (activeDialogs.delete(dialogEl)) {
        syncDocumentScrollLock();
        restoreFocus();
      }
    };
  }, [dialogEl, restoreFocus]);

  return refCallback;
}
