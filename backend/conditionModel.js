'use strict';

// The model a condition comparison fits, written the way R reads it. Donor
// (paired designs) and the samples' batch are the only terms allowed besides
// condition; R refuses any other formula.
function conditionModelFormula({ paired, covariates } = {}) {
  const terms = [];
  if (paired === true) terms.push('donor');
  if (Array.isArray(covariates) && covariates.includes('batch')) terms.push('batch');
  terms.push('condition');
  return `~ ${terms.join(' + ')}`;
}

const CONDITION_MODEL_FORMULAS = Object.freeze([
  '~ condition', '~ donor + condition', '~ batch + condition', '~ donor + batch + condition',
]);

module.exports = { conditionModelFormula, CONDITION_MODEL_FORMULAS };
