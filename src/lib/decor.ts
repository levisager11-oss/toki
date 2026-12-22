// Parts of Toki that are only decoration, loaded when they're needed. When one can't be loaded
// (no connection, or Toki was updated meanwhile), it's simply missing and Toki goes on.
import { lazy, type ComponentType } from "react";

export const decor = <P extends object>(load: () => Promise<{ default: ComponentType<P> }>) =>
  lazy(() => load().catch(() => ({ default: (() => null) as ComponentType<P> })));
