import type { AlignmentModel } from "../core/model.ts";

// Only immutable inputs. Never copy an entire mutable array into the viewer cache.
export const originals = new WeakMap<AlignmentModel, Blob | string>();
