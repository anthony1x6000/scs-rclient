import type { ReactNode } from "react";

/**
 * The only element that owns the app's horizontal edge.
 *
 * The window body pads by one gutter (`p-2`); this frame adds the second, so
 * every stacked row — action buttons, transfer strip, console buttons and
 * output, directory picker and credentials — begins at the same x on both
 * sides. Rows inside the frame must not add their own outer left/right margin
 * or padding; only their own box padding. That is the invariant a bordered
 * strip relies on to line up with its neighbours instead of sticking out.
 */
export default function AppFrame({ children }: { children: ReactNode }) {
  return (
    <div className="flex h-full min-h-0 flex-col justify-between px-2">{children}</div>
  );
}
