'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const calc = require('../../app/src/calculations');

describe('calculations', () => {
  it('validates resident dates', () => {
    assert.equal(calc.validNewResidentDate('', 2), true);
    assert.equal(calc.validNewResidentDate('01/01/27', 2), true);
    assert.equal(calc.validNewResidentDate('29/02/24', 2), true);
    assert.equal(calc.validNewResidentDate('29/02/25', 2), false);
    assert.equal(calc.validNewResidentDate('01/01/2014', 4), true);
    assert.equal(calc.validNewResidentDate('31/04/2014', 4), false);
  });

  it('computes 30-day and 3-month prescription due dates', () => {
    assert.equal(calc.rxCalcDue('01/12/26', '30d'), '31/12/26');
    assert.equal(calc.rxCalcDue('31/01/26', '3m'), '30/04/26');
    assert.equal(calc.rxCalcDue('30/11/26', '3m'), '28/02/27');
    assert.equal(calc.rxNormCycle('30 יום'), '30d');
    assert.equal(calc.rxCycleLabel('3m'), '3 חודשים');
  });

  it('normalizes stock numbers and detects low stock', () => {
    assert.equal(calc.stockNormalize('4.50'), '4.5');
    assert.equal(calc.stockNormalize('-1'), null);
    assert.equal(calc.stockIsLow('4', '5'), true);
    assert.equal(calc.stockIsLow('6', '5'), false);
    assert.equal(calc.stockIsLow('', '5'), false);
  });

  it('ignores newly added empty medication rows when deciding cardex date', () => {
    const before = { 'm:1': ['בוקר', '08:00', 'אלפא', '1'] };
    const afterEmpty = { 'm:1': ['בוקר', '08:00', 'אלפא', '1'], 'm:2': ['', '', '', ''] };
    const afterChange = { 'm:1': ['בוקר', '08:00', 'אלפא', '2'] };
    assert.equal(calc.cardexMedicationChanged(before, afterEmpty), false);
    assert.equal(calc.cardexMedicationChanged(before, afterChange), true);
  });

  it('parses signed visit dates from ISO', () => {
    assert.equal(calc.signedDate('2027-01-01'), '01/01/27');
    assert.equal(calc.signedDate('01/01/27'), null);
  });
});
