/**
 * Property values that can be trusted.
 *
 * Some properties were saved with about one month's rent as their value. No property is worth less
 * than a year of its own rent, so such a figure is treated as "not valued" and never used in a
 * total, in equity, in loan-to-value or in yield.
 */
const yearlyRent = (property) => {
  const rent = Number(property?.contractualRent) || 0;
  return rent * ({ WEEKLY: 52, QUARTERLY: 4, ANNUALLY: 1 }[property?.rentFrequency] || 12);
};

/** The property's value, or null when it has none that can be used. */
export const propertyValue = (property) => {
  const value = Number(property?.currentValuation) || Number(property?.purchasePrice) || 0;
  return value > 0 && value >= yearlyRent(property) ? value : null;
};

/**
 * Totals for a group of properties. Equity and loan-to-value compare the debt with every property,
 * so they are null until each property has a value.
 */
export const portfolioValue = (properties, debt = 0) => {
  const values = properties.map(propertyValue).filter((value) => value !== null);
  const total = Math.round(values.reduce((sum, value) => sum + value, 0) * 100) / 100;
  const complete = properties.length > 0 && values.length === properties.length;
  return {
    total,
    valuedCount: values.length,
    equity: complete ? Math.round((total - debt) * 100) / 100 : null,
    ltv: complete ? Math.round((debt / total) * 1000) / 10 : null,
  };
};
