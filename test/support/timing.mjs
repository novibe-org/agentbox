import { After, Before } from '@cucumber/cucumber'

let started

Before(function () {
  started = Date.now()
})

After(function ({ pickle, result }) {
  console.error(`\n${Math.round((Date.now() - started) / 1000)}s ${result?.status} ${pickle.uri}: ${pickle.name}`)
})
