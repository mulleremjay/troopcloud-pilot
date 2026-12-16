import { readFileSync } from 'node:fs';
import { parse } from 'espree';
import globals from 'globals';

const browserFiles = [
  'app.js',
  'troopcloud-events.js',
  'troopcloud-event-day.js',
  'troopcloud-supervisor-polish.js',
  'troopcloud-recording-polish.js',
  'troopcloud-manage-workspace.js',
  'troopcloud-incidents.js',
  'troopcloud-supervisor-incidents.js',
  'troopcloud-contacts.js'
];
const rules = {
  'no-undef': 'error',
  'no-sequences': ['error', { allowInParentheses: false }]
};

function bindingNames(pattern) {
  switch (pattern.type) {
    case 'Identifier': return [pattern.name];
    case 'AssignmentPattern': return bindingNames(pattern.left);
    case 'RestElement': return bindingNames(pattern.argument);
    case 'ArrayPattern': return pattern.elements.filter(Boolean).flatMap(bindingNames);
    case 'ObjectPattern': return pattern.properties.flatMap(property =>
      bindingNames(property.type === 'RestElement' ? property : property.value));
    default: throw new Error('Unexpected JavaScript binding: ' + pattern.type);
  }
}

// The build concatenates these scripts, so their top-level declarations share a scope.
const sharedNames = browserFiles.flatMap(file => {
  const source = readFileSync(new URL(file, import.meta.url), 'utf8');
  const { body } = parse(source, { ecmaVersion: 'latest', sourceType: 'script' });
  return body.flatMap(statement => {
    if (statement.type === 'VariableDeclaration') {
      return statement.declarations.flatMap(declaration => bindingNames(declaration.id));
    }
    if (statement.type === 'FunctionDeclaration' || statement.type === 'ClassDeclaration') {
      return [statement.id.name];
    }
    return [];
  });
});
const sharedGlobals = Object.fromEntries(sharedNames.map(name => [name, 'readonly']));

export default [
  {
    files: browserFiles,
    languageOptions: {
      sourceType: 'script',
      globals: { ...globals.browser, ...sharedGlobals, tcConfirm: 'readonly', tcPrompt: 'readonly', tcInfo: 'readonly' }
    },
    rules
  },
  {
    files: ['worker.js', 'incidents.js'],
    languageOptions: {
      globals: { ...globals.serviceworker, ...globals.nodeBuiltin, WebSocketPair: 'readonly' }
    },
    rules
  }
];
