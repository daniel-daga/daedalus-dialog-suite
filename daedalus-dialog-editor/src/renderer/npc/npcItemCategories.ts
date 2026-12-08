export type NpcItemCategory = 'armor' | 'meleeWeapon' | 'rangedWeapon';

export interface NpcItemModel {
  items?: Record<string, { sourceText?: string }>;
}

const CATEGORY_FLAGS: Record<NpcItemCategory, string> = {
  armor: 'ITEM_KAT_ARMOR',
  meleeWeapon: 'ITEM_KAT_NF',
  rangedWeapon: 'ITEM_KAT_FF',
};

const unwrapped = (value: string): string => {
  let result = value.trim();
  while (result.startsWith('(') && result.endsWith(')')) result = result.slice(1, -1).trim();
  return result;
};

/**
 * Whether an item's `field` (`mainflag`, `flags`) sets any of `flagNames`:
 * false when the item does not set the field at all, undefined when its
 * expression names something `lookup` cannot evaluate.
 */
export function itemFlagSet(
  sourceText: string,
  field: 'mainflag' | 'flags',
  flagNames: readonly string[],
  lookup: (name: string) => number | undefined,
): boolean | undefined {
  const expression = new RegExp(`^\\s*${field}\\s*=\\s*([^;]+)\\s*;`, 'im').exec(sourceText)?.[1];
  if (expression === undefined) return false;
  if (expression.split('|').some((term) => flagNames.includes(unwrapped(term).toUpperCase()))) return true;

  const terms = expression.split('|').map((term) => {
    const value = unwrapped(term);
    if (/^-?\d+$/.test(value)) return Number(value);
    return lookup(value);
  });
  const flags = flagNames.map(lookup);
  if (flags.some((value) => value === undefined) || terms.some((value) => value === undefined)) return undefined;
  const combined = (terms as number[]).reduce((value, term) => value | term, 0);
  return (flags as number[]).some((flag) => (combined & flag) !== 0);
}

/** Whether an item's mainflag expression contains the requested Gothic category bit. */
export function itemCategoryOf(
  sourceText: string,
  category: NpcItemCategory,
  lookup: (name: string) => number | undefined,
): boolean {
  return itemFlagSet(sourceText, 'mainflag', [CATEGORY_FLAGS[category]], lookup) === true;
}

/** Index project items by their declared category; item names carry no meaning here. */
export function itemCategoriesOf(
  models: readonly NpcItemModel[],
  lookup: (name: string) => number | undefined,
): Map<string, NpcItemCategory> {
  const categories = new Map<string, NpcItemCategory>();
  for (const model of models) {
    for (const [name, item] of Object.entries(model.items ?? {})) {
      if (!item.sourceText) continue;
      const category = (Object.keys(CATEGORY_FLAGS) as NpcItemCategory[])
        .find((candidate) => itemCategoryOf(item.sourceText!, candidate, lookup));
      if (category) categories.set(name.toUpperCase(), category);
    }
  }
  return categories;
}

/** Original item names for one declared category, ordered for autocomplete. */
export function itemNamesForCategory(
  models: readonly NpcItemModel[],
  category: NpcItemCategory,
  lookup: (name: string) => number | undefined,
): string[] {
  const names: string[] = [];
  for (const model of models) {
    for (const [name, item] of Object.entries(model.items ?? {})) {
      if (item.sourceText && itemCategoryOf(item.sourceText, category, lookup)) names.push(name);
    }
  }
  return [...new Set(names)].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
}
