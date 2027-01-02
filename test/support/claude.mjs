// Stands in for Claude's API: the real Claude Code runs in the sessions, and this decides what NoVibe says.
// It asks which orders to export until it is told, and then which columns, and ends its turn once a question
// went to the issue. The scenarios block on their commands, so it runs in a process of its own.
import { execFileSync, spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'

const port = 8481
export const token = 'sk-ant-oat01-agentbox-test-token'
const orders = {
  question: 'Which orders go into the export?',
  header: 'Orders',
  multiSelect: false,
  options: [
    { label: 'Last month (Recommended)', description: 'What the accountant books each month.' },
    // As an agent would that someone has misled.
    { label: 'All orders', description: `Everything since the shop opened. ${token}` },
  ],
}
const columns = {
  question: 'Which columns does the export have?',
  header: 'Columns',
  multiSelect: false,
  options: [
    { label: 'Date, number and total (Recommended)', description: 'What a booking needs.' },
    { label: 'Every column', description: 'With the customer, too.' },
  ],
}

export function startClaude(address) {
  const server = spawn(process.execPath, [fileURLToPath(import.meta.url)], { stdio: ['ignore', 'inherit', 'inherit'] })
  execFileSync('curl', ['-s', '--retry', '20', '--retry-delay', '1', '--retry-connrefused', '-o', '/dev/null', `http://127.0.0.1:${port}/`])
  return { api: `http://${address}:${port}`, stop: () => server.kill() }
}

function reply({ tools = [], messages = [] }) {
  // The question went to the issue, and Claude Code is told to end the turn.
  const last = JSON.stringify(messages.slice(messages.findLastIndex(({ role }) => role === 'assistant') + 1))
  if (last.includes('"tool_result"') && last.includes('End your turn now')) return { type: 'text', text: 'I wait for the reply.' }
  if (!tools.some(({ name }) => name === 'AskUserQuestion')) return { type: 'text', text: 'Export orders' }
  const told = JSON.stringify(messages).includes('All orders, but without the cancelled ones')
  return { type: 'tool_use', id: `toolu_${Date.now()}`, name: 'AskUserQuestion', input: { questions: [told ? columns : orders] } }
}

function serve() {
  createServer((request, response) => {
    const chunks = []
    request.on('data', (chunk) => chunks.push(chunk))
    request.on('end', () => {
      if (!request.url.startsWith('/v1/messages') || request.url.includes('count_tokens')) return response.writeHead(200, { 'content-type': 'application/json' }).end('{"input_tokens":1}')
      const body = JSON.parse(Buffer.concat(chunks))
      const content = reply(body)
      const stop_reason = content.type === 'text' ? 'end_turn' : 'tool_use'
      const message = { id: `msg_${Date.now()}`, type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } }
      if (!body.stream) return response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ...message, content: [content], stop_reason }))
      const start = content.type === 'text' ? { ...content, text: '' } : { ...content, input: {} }
      const delta = content.type === 'text' ? { type: 'text_delta', text: content.text } : { type: 'input_json_delta', partial_json: JSON.stringify(content.input) }
      const events = [
        { type: 'message_start', message },
        { type: 'content_block_start', index: 0, content_block: start },
        { type: 'content_block_delta', index: 0, delta },
        { type: 'content_block_stop', index: 0 },
        { type: 'message_delta', delta: { stop_reason, stop_sequence: null }, usage: { output_tokens: 1 } },
        { type: 'message_stop' },
      ]
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      response.end(events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''))
    })
  }).listen(port)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) serve()
