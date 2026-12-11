import type { Anchor, Bundle, Decimal, Hex } from './types.js';

export type EvidenceAnchors = Pick<Bundle, 'parent' | 'inclusion' | 'head'>;

export function sameAnchor(left: Anchor, right: Anchor): boolean {
  return left.hash === right.hash && left.number === right.number;
}

export function compatibleAnchors(bundles: readonly EvidenceAnchors[]): Anchor[] | null {
  const atHeight = new Map<Decimal, Anchor>();
  const heightOf = new Map<Hex, Decimal>();
  for (const { parent, inclusion, head } of bundles) {
    for (const anchor of [parent, inclusion, head]) {
      if (!anchor) continue;
      const known = atHeight.get(anchor.number);
      const height = heightOf.get(anchor.hash);
      if ((known && !sameAnchor(known, anchor)) || (height !== undefined && height !== anchor.number)) return null;
      atHeight.set(anchor.number, { hash: anchor.hash, number: anchor.number });
      heightOf.set(anchor.hash, anchor.number);
    }
  }
  return [...atHeight.values()];
}
