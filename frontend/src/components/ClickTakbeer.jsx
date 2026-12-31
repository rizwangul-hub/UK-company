import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';

const SHOW_MS = 350; // Same as the click-takbeer animation in index.css
const EDGE = 48;

/** Shows a short takbeer beside the pointer on every mouse or touch click. It never touches the click itself. */
export function ClickTakbeer() {
  const [mark, setMark] = useState(null);

  useEffect(() => {
    let timer;
    const show = (event) => {
      if (event.detail === 0) return; // Keyboard and scripted clicks
      const isBelow = event.clientY < EDGE;
      clearTimeout(timer);
      setMark((last) => ({
        id: (last?.id || 0) + 1, // A new key restarts the animation
        style: {
          left: Math.max(EDGE, Math.min(event.clientX, window.innerWidth - EDGE)),
          top: event.clientY + (isBelow ? 20 : -10),
          transform: `translate(-50%, ${isBelow ? '0' : '-100%'})`,
        },
      }));
      timer = setTimeout(() => setMark(null), SHOW_MS);
    };
    // Capture phase, so it also runs when a component stops the click from bubbling
    document.addEventListener('click', show, true);
    return () => {
      document.removeEventListener('click', show, true);
      clearTimeout(timer);
    };
  }, []);

  return mark && createPortal(
    <span key={mark.id} className="click-takbeer" style={mark.style} lang="ur" dir="rtl" aria-hidden="true">اللہ اکبر</span>,
    document.body
  );
}
