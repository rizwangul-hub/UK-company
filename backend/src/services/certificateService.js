/**
 * The safety certificates each let home or shop needs, and which of them have never been entered.
 * A certificate counts when its document is uploaded, or when its expiry date is saved on the property.
 */
const CERTIFICATES = [
  { name: 'Gas safety', pattern: /\bgas\b|cp12/i, dateField: 'gasSafetyExpiryDate' },
  { name: 'Electrical (EICR)', pattern: /eicr|electric/i, dateField: 'eicrExpiryDate' },
  { name: 'Energy (EPC)', pattern: /\bepc\b|energy/i, dateField: 'epcExpiryDate' },
];
const idOf = (ref) => (ref ? String(ref._id ?? ref) : '');

/** One line for each property or unit with something missing: { propertyId, name, missing: [names] }. */
export const findMissingCertificates = ({ properties, units, documents }) => properties.flatMap((property) => {
  const own = units.filter((unit) => idOf(unit.propertyId) === idOf(property));
  const places = own.length > 1 ? own : [null];
  return places.map((unit) => {
    // A document saved for the whole building covers each of its units.
    const saved = documents.filter((doc) => idOf(doc.propertyId) === idOf(property) && (!unit || !doc.unitId || idOf(doc.unitId) === idOf(unit)));
    const missing = CERTIFICATES
      .filter(({ pattern, dateField }) => !property.compliance?.[dateField] && !saved.some((doc) => pattern.test(`${doc.subCategory || ''} ${doc.title || ''}`)))
      .map(({ name }) => name);
    return { propertyId: idOf(property), name: unit?.unitName || property.name, missing };
  }).filter((place) => place.missing.length);
});
