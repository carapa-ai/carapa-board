import { useEffect, useRef, useState, type RefObject } from 'react';
import { cn } from '@/lib/utils';

const BAR_WIDTH = 2;
const BAR_GAP = 2;
/** One new bar this often; older bars scroll left like a voice memo. */
const BAR_INTERVAL_MS = 70;
/** Speech RMS rarely exceeds this, so it maps to a full-height bar. */
const FULL_SCALE_RMS = 0.25;

function formatElapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

/** Scrolling microphone waveform shown while the composer records. Reads the
 * level from a ref and paints a canvas, so recording never re-renders the
 * composer per audio frame. */
export function MicLevelMeter({
  levelRef,
  startedAt,
  className,
  dataUi = 'composer-mic-level',
  dimmed,
  canvasClassName = 'h-5 w-16 @md:w-24',
}: {
  /** Latest microphone level (RMS, 0..1), written by the capture loop. */
  levelRef: RefObject<number>;
  /** Wall-clock start of a voice message; shows the elapsed time when set. */
  startedAt?: number | null;
  className?: string;
  dataUi?: string;
  /** Draw the bars in the muted colour instead of red; also sets
   * `data-echo-guard` (on/off). Leave unset for a meter without that state. */
  dimmed?: boolean;
  canvasClassName?: string;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [elapsed, setElapsed] = useState(0);
  const colorRef = useRef('');

  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext('2d');
    if (!canvas || !context) return;
    const ratio = window.devicePixelRatio || 1;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    context.scale(ratio, ratio);
    const count = Math.floor((width + BAR_GAP) / (BAR_WIDTH + BAR_GAP));
    const bars = new Array<number>(count).fill(0);
    colorRef.current = getComputedStyle(canvas).color;
    let peak = 0;
    let lastBar = performance.now();
    let frame = 0;
    const draw = (now: number) => {
      // Square-root scale keeps quiet speech visible without clipping loud.
      const level = Math.min(
        1,
        Math.sqrt((levelRef.current ?? 0) / FULL_SCALE_RMS),
      );
      peak = Math.max(peak, level);
      if (now - lastBar >= BAR_INTERVAL_MS) {
        bars.shift();
        bars.push(peak);
        peak = 0;
        lastBar = now;
      }
      context.clearRect(0, 0, width, height);
      context.fillStyle = colorRef.current;
      bars.forEach((value, index) => {
        const barHeight = Math.max(2, value * height);
        // Older bars fade out towards the left edge.
        context.globalAlpha = 0.35 + 0.65 * (index / Math.max(1, count - 1));
        context.beginPath();
        context.roundRect(
          index * (BAR_WIDTH + BAR_GAP),
          (height - barHeight) / 2,
          BAR_WIDTH,
          barHeight,
          BAR_WIDTH / 2,
        );
        context.fill();
      });
      frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, [levelRef]);

  // The bar colour follows the class; the bars themselves keep scrolling.
  useEffect(() => {
    if (canvasRef.current) {
      colorRef.current = getComputedStyle(canvasRef.current).color;
    }
  }, [dimmed]);

  useEffect(() => {
    if (!startedAt) return;
    const tick = () => setElapsed(Date.now() - startedAt);
    tick();
    const timer = window.setInterval(tick, 500);
    return () => window.clearInterval(timer);
  }, [startedAt]);

  return (
    <div
      data-ui={dataUi}
      data-echo-guard={dimmed === undefined ? undefined : dimmed ? 'on' : 'off'}
      aria-hidden="true"
      className={cn(
        'flex items-center gap-1.5',
        dimmed ? 'text-muted-foreground' : 'text-red-600 dark:text-red-500',
        className,
      )}
    >
      <canvas ref={canvasRef} className={canvasClassName} />
      {startedAt ? (
        <span className="text-xs tabular-nums text-muted-foreground">
          {formatElapsed(elapsed)}
        </span>
      ) : null}
    </div>
  );
}
