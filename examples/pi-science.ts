// The platform supplies its own data references and scopes events to one link group.
// Keep imports type-only until the user opens an MSA.
import type { MsaHostOptions, ReferenceBinding, ReferenceContext } from "seqloom/host";

interface Context<Ref> extends ReferenceContext {
  data: { readArrayBuffer(ref: Ref, options: { signal: AbortSignal }): Promise<ArrayBuffer> };
  signal: AbortSignal;
  reportStatus: NonNullable<MsaHostOptions["reportStatus"]>;
}

export async function openAlignment<Ref>(
  element: HTMLElement,
  ref: Ref,
  context: Context<Ref>,
  settings: Pick<
    MsaHostOptions,
    "format" | "blockIndex" | "theme" | "themeTokens" | "locale" | "i18n" | "ephemeralState" | "worker"
  >,
  binding?: ReferenceBinding,
) {
  const { mountMsa } = await import("seqloom/host");
  const panel = mountMsa(element, {
    ...settings,
    source: (signal) => context.data.readArrayBuffer(ref, { signal }),
    signal: context.signal,
    reportStatus: (status) => context.reportStatus(status),
    link: binding && {
      ...binding,
      emitAnchorSelection: (event) => context.emitAnchorSelection(event),
      subscribeMappedSelection: (handler) => context.subscribeMappedSelection(handler),
      reportMapping: (result) => context.reportMapping?.(result),
    },
  });
  try {
    await panel.ready;
    return panel;
  } catch (error) {
    panel.dispose();
    throw error;
  }
}
