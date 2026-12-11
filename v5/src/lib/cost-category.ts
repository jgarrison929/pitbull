// Current-estimate categories on a cost code. A code can carry more than one;
// "equipment cost codes" means leaves whose current-estimate equipment is not zero.

import type { CostCategories } from "@/lib/budget";

export const COST_CATEGORIES = ["labor", "material", "equipment", "sub"] as const;

export type CostCategory = (typeof COST_CATEGORIES)[number];

const CENTS_KEY = {
  labor: "laborCents",
  material: "materialCents",
  equipment: "equipmentCents",
  sub: "subCents",
} as const satisfies Record<CostCategory, keyof CostCategories>;

export const COST_CATEGORY_LABEL: Record<CostCategory, string> = {
  labor: "Labor",
  material: "Material",
  equipment: "Equipment",
  sub: "Subcontract",
};

/** Query value for the cost-code filter. `subcontract` is the same filter as `sub`. */
export function parseCostCategory(
  raw: string | string[] | undefined,
): CostCategory | null {
  const value = (Array.isArray(raw) ? raw[0] : raw)?.trim().toLowerCase();
  if (!value) return null;
  if (value === "subcontract") return "sub";
  return (COST_CATEGORIES as readonly string[]).includes(value)
    ? (value as CostCategory)
    : null;
}

export function categoryCents(
  ce: CostCategories,
  category: CostCategory,
): number {
  return ce[CENTS_KEY[category]];
}

type CategoryNode = {
  path: string;
  isLeaf: boolean;
  money: { ce: CostCategories };
};

/**
 * Leaves with a non-zero current-estimate amount in `category`, plus summaries
 * that still have such a leaf. A null category returns the tree unchanged.
 */
export function filterWbsByCategory<T extends CategoryNode>(
  nodes: readonly T[],
  category: CostCategory | null,
): T[] {
  if (!category) return [...nodes];
  const leafPaths: string[] = [];
  for (const n of nodes) {
    if (n.isLeaf && categoryCents(n.money.ce, category) !== 0) {
      leafPaths.push(n.path);
    }
  }
  return nodes.filter((n) => {
    if (n.isLeaf) return categoryCents(n.money.ce, category) !== 0;
    return leafPaths.some((leaf) => leaf.startsWith(n.path));
  });
}
