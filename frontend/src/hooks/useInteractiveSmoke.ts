import { useEffect, type RefObject } from 'react';

/** Time constant of the drift: about 0.065 per frame at 60 Hz, and the same speed at any refresh rate. */
const DRIFT_MS = 250;
const SETTLED = 0.001;

/**
 * Drifts two blurred layers after the cursor by writing transforms straight to the DOM, so
 * moving the mouse never re-renders React. The loop stops once the layers reach their target.
 */
export function useInteractiveSmoke(
  area: RefObject<HTMLElement>,
  primary: RefObject<HTMLElement>,
  secondary: RefObject<HTMLElement>
) {
  useEffect(() => {
    const el = area.current;
    if (!el) return;

    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const target = { x: 0, y: 0 };
    const current = { x: 0, y: 0 };
    let frame = 0;
    let last = 0;

    const draw = () => {
      const { x, y } = current;
      if (primary.current) {
        primary.current.style.transform = `translate3d(${x * 40}px, ${y * 32}px, 0) scale(${1 + Math.abs(x) * 0.06})`;
      }
      if (secondary.current) {
        secondary.current.style.transform = `translate3d(${x * -32}px, ${y * -24}px, 0) scale(${1 + Math.abs(y) * 0.05})`;
      }
    };

    const step = (now: number) => {
      const ease = 1 - Math.exp(-Math.max(0, now - last) / DRIFT_MS);
      last = now;
      current.x += (target.x - current.x) * ease;
      current.y += (target.y - current.y) * ease;
      draw();
      const moving = Math.abs(target.x - current.x) > SETTLED || Math.abs(target.y - current.y) > SETTLED;
      frame = moving ? requestAnimationFrame(step) : 0;
    };

    const onPointerMove = (e: PointerEvent) => {
      if (reducedMotion.matches || e.pointerType === 'touch') return;
      target.x = (e.clientX / window.innerWidth - 0.5) * 2;
      target.y = (e.clientY / window.innerHeight - 0.5) * 2;
      if (frame) return;
      last = performance.now();
      frame = requestAnimationFrame(step);
    };

    const onMotionChange = () => {
      if (!reducedMotion.matches) return;
      cancelAnimationFrame(frame);
      frame = 0;
      target.x = target.y = current.x = current.y = 0;
      draw();
    };

    el.addEventListener('pointermove', onPointerMove, { passive: true });
    reducedMotion.addEventListener('change', onMotionChange);
    return () => {
      el.removeEventListener('pointermove', onPointerMove);
      reducedMotion.removeEventListener('change', onMotionChange);
      cancelAnimationFrame(frame);
    };
  }, [area, primary, secondary]);
}
