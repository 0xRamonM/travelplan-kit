import { useId } from "react";
import { fmtDate } from "../../lib/format.js";

/** The round stamp on each day: where we were, and when. */
export function Postmark({ place, day, className }: { place: string; day: string; className?: string }) {
  const id = useId();
  const name = place.length > 20 ? `${place.slice(0, 19)}…` : place;
  // Long names get smaller letters so they stay on the upper arc.
  const size = name.length > 14 ? 9.5 : name.length > 9 ? 11 : 13;
  return (
    <svg viewBox="0 0 108 108" className={className} role="img" aria-label={place}>
      <defs>
        <path id={id} d="M 17 54 A 37 37 0 0 1 91 54" />
      </defs>
      <circle cx="54" cy="54" r="53" className="fill-paper" />
      <g className="fill-none stroke-coral" strokeWidth="2">
        <circle cx="54" cy="54" r="49" />
        <circle cx="54" cy="54" r="29" strokeWidth="1.5" />
        <path d="M22 78 q4 -4 8 0 t8 0 t8 0 t8 0 t8 0 t8 0 t8 0 t8 0" strokeWidth="1.5" strokeLinecap="round" />
      </g>
      <text className="fill-coral-text font-display" fontSize={size} fontWeight="600" textAnchor="middle" letterSpacing="0.4">
        <textPath href={`#${id}`} startOffset="50%">
          {name}
        </textPath>
      </text>
      <text x="54" y="58" className="fill-coral-text font-display" fontSize="23" fontWeight="600" textAnchor="middle">
        {Number(day.slice(8))}
      </text>
      <text x="54" y="70" className="fill-coral-text font-display" fontSize="11" fontWeight="500" textAnchor="middle">
        {fmtDate(day, { month: "short" })}
      </text>
    </svg>
  );
}
