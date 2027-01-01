#!/usr/bin/env node
'use strict';

/**
 * Add a write-freeze gate to a cloned live Apps Script project.
 * Does not print source that may contain resident identifiers.
 */

const fs = require('fs');
const path = require('path');

const GATE = `
function ofekMaintenanceOn_() {
  return String(PropertiesService.getScriptProperties().getProperty('MAINTENANCE') || '') === '1';
}
function ofekMaintenanceBlock_(action) {
  var writes = {
    apiSave: 1, apiAddResident: 1, apiStockSave: 1, apiRxSave: 1,
    apiSignedUpload: 1, apiSignedRecord: 1, apiSignedPrepare: 1
  };
  if (!ofekMaintenanceOn_() || writes[String(action || '')] !== 1) return null;
  return { ok: false, error: 'maintenance', message: 'המערכת בעדכון קצר. אפשר לצפות, והשמירה תחזור בעוד כמה דקות.' };
}
function setMaintenanceOn() {
  PropertiesService.getScriptProperties().setProperty('MAINTENANCE', '1');
  return 'MAINTENANCE=1';
}
function setMaintenanceOff() {
  PropertiesService.getScriptProperties().deleteProperty('MAINTENANCE');
  return 'MAINTENANCE cleared';
}
`;

function main() {
  const dir = process.argv[2];
  if (!dir) {
    console.error('Usage: node scripts/inject-maintenance-gate.js <apps-script-dir>');
    process.exit(1);
  }
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.gs') || f.endsWith('.js'));
  let patched = 0;
  files.forEach((file) => {
    const full = path.join(dir, file);
    let src = fs.readFileSync(full, 'utf8');
    if (src.indexOf('function handleApiRequest_') < 0) return;
    if (src.indexOf('ofekMaintenanceBlock_') >= 0 || src.indexOf('maintenanceWrite_') >= 0) {
      patched++;
      return;
    }
    const next = src.replace(
      /function handleApiRequest_\(([^)]*)\)\s*\{/,
      'function handleApiRequest_($1) {\n  var __maint = ofekMaintenanceBlock_(typeof body !== "undefined" && body ? body.action : "");\n  if (__maint) return __maint;\n'
    );
    if (next === src) {
      throw new Error('Could not patch handleApiRequest_ in the live project');
    }
    fs.writeFileSync(full, next);
    patched++;
  });
  if (!patched) {
    console.error('No handleApiRequest_ function found in the cloned live project');
    process.exit(2);
  }
  fs.writeFileSync(path.join(dir, 'Maintenance.gs'), GATE);
  console.log('maintenance gate ready');
}

main();
