import { describe, expect, it } from "vitest";
import { emptyCategories, type CostCategories } from "@/lib/budget";
import {
  categoryCents,
  filterWbsByCategory,
  parseCostCategory,
} from "@/lib/cost-category";

function node(
  path: string,
  isLeaf: boolean,
  ce: Partial<CostCategories> = {},
) {
  return {
    path,
    isLeaf,
    money: { ce: { ...emptyCategories(), ...ce } },
  };
}

const tree = [
  node("/02/", false),
  node("/02/02-100/", true, { laborCents: 540_000, equipmentCents: 750_000 }),
  node("/02/02-200/", true, {
    laborCents: 400_000,
    materialCents: 1_440_000,
    equipmentCents: 280_000,
  }),
  node("/03/", false),
  node("/03/03-100/", true, { laborCents: 1_080_000, materialCents: 2_475_000 }),
  node("/03/03-200/", true, { subCents: 1_710_000 }),
];

describe("parseCostCategory", () => {
  it("accepts the four estimate categories and the subcontract alias", () => {
    expect(parseCostCategory("equipment")).toBe("equipment");
    expect(parseCostCategory(" Subcontract ")).toBe("sub");
    expect(parseCostCategory(["labor", "material"])).toBe("labor");
  });

  it("ignores a missing or unknown value", () => {
    expect(parseCostCategory(undefined)).toBeNull();
    expect(parseCostCategory("")).toBeNull();
    expect(parseCostCategory("qty")).toBeNull();
    expect(parseCostCategory("mh")).toBeNull();
  });
});

describe("filterWbsByCategory", () => {
  it("returns every node when no category is set", () => {
    expect(filterWbsByCategory(tree, null)).toEqual(tree);
  });

  it("keeps only codes with equipment, and their summaries", () => {
    const codes = filterWbsByCategory(tree, "equipment").map((n) => n.path);
    expect(codes).toEqual(["/02/", "/02/02-100/", "/02/02-200/"]);
    const leaves = filterWbsByCategory(tree, "equipment").filter((n) => n.isLeaf);
    const sum = leaves.reduce(
      (s, n) => s + categoryCents(n.money.ce, "equipment"),
      0,
    );
    expect(sum).toBe(1_030_000);
  });

  it("drops a summary whose leaves are all outside the category", () => {
    const codes = filterWbsByCategory(tree, "sub").map((n) => n.path);
    expect(codes).toEqual(["/03/", "/03/03-200/"]);
  });

  it("is empty when every leaf is zero in that category", () => {
    const bare = [node("/02/", false), node("/02/02-100/", true, { laborCents: 1 })];
    expect(filterWbsByCategory(bare, "equipment")).toEqual([]);
  });
});
