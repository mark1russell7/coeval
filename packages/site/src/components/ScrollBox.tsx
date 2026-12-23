import type { CSSProperties, ReactNode } from "react";

/** The props of a scroll box. */
export interface ScrollBoxProps {
  /** The name of the box for a reader who does not see it. It says what the box holds. */
  readonly label: string;
  /** More classes of the box. */
  readonly className?: string;
  readonly style?: CSSProperties;
  readonly children: ReactNode;
}

/**
 * A box that scrolls sideways when its content is wider than the page. It takes the focus, thus the arrow keys scroll
 * it. Each wide table or picture of a diagram is in this box, and no component makes its own.
 */
export default function ScrollBox({ label, className, style, children }: ScrollBoxProps) {
  return (
    <div className={className === undefined ? "ce-scroll scroll-cue" : `${className} ce-scroll scroll-cue`} role="region" aria-label={label} tabIndex={0} style={style}>
      {children}
    </div>
  );
}
