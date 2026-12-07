export const catalogOptions = [
  { value: "best-selling", label: "Best Selling" },
  { value: "pass", label: "Pass" },
  { value: "diamonds", label: "Item Package" },
] as const;

export function catalogGroup(category?: string) {
  return catalogOptions.find((option) => option.value === category) ?? catalogOptions[2];
}
