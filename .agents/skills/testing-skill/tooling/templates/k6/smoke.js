import http from 'k6/http'
import { check } from 'k6'

const baseURL = __ENV.BASE_URL
if (!baseURL) {
  throw new Error('Set BASE_URL to a controlled test environment')
}

export const options = {
  vus: Number(__ENV.VUS || 1),
  duration: __ENV.DURATION || '30s',
  // Define thresholds only after agreeing an SLO and measuring a baseline.
}

export default function () {
  const response = http.get(`${baseURL}/health`)
  check(response, {
    'health endpoint returns expected status': (r) => r.status === 200,
  })
}
