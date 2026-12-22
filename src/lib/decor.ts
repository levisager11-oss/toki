// Parts of Toki that are only decoration, loaded when they're needed. When one can't be loaded
// (no connection, or Toki was updated meanwhile), it's simply missing and Toki goes on.
import { lazy, type ComponentType } from "react";
import { dontReloadFor } from "./reload";

type Part<P> = { default: ComponentType<P> };

export const orNothing = <P extends object>(load: () => Promise<Part<P>>) => (): Promise<Part<P>> =>
  load().catch((e) => {
    dontReloadFor(e);
    return { default: () => null };
  });

export const decor = <P extends object>(load: () => Promise<Part<P>>) => lazy(orNothing(load));
