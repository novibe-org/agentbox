const spec = {
  paths: ['features/**/*.feature'],
  import: ['test/support/**/*.mjs', 'test/steps/**/*.mjs'],
  tags: 'not @backlog',
  format: ['progress', 'message:test/results/messages.ndjson'],
}

export default spec

export const cloud = { ...spec, name: ['is closed to the internet', 'moves onto the developer\'s tailnet', 'cannot be reached over the tailnet stays open'] }
