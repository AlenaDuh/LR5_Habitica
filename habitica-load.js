import http from 'k6/http';
import execution from 'k6/execution';
import { check } from 'k6';

const base = __ENV.BASE_URL || 'http://127.0.0.1:3000/api/v3';
const profile = __ENV.PROFILE || 'load';
if (!/^http:\/\/(localhost|127\.0\.0\.1):\d+\/api\/v3$/.test(base)) {
  throw new Error('BASE_URL must point to a local Habitica API.');
}

// Both scenarios start at the same iteration rate. Together they send
// three HTTP requests per pair of iterations.
const plans = {
  smoke: [{ ramp: 1, hold: 5, rate: 1 }],
  load: [{ ramp: 30, hold: 180, rate: 5 }],
  stress: [
    { ramp: 15, hold: 40, rate: 5 },
    { ramp: 15, hold: 40, rate: 10 },
    { ramp: 15, hold: 40, rate: 15 },
    { ramp: 15, hold: 40, rate: 20 },
  ],
};
const plan = plans[profile];
if (!plan) throw new Error('PROFILE must be smoke, load or stress.');

let elapsed = 0;
const plateaus = plan.map(({ ramp, hold, rate }) => {
  const start = elapsed + ramp;
  elapsed = start + hold;
  return { start, end: elapsed, hold, targetRps: rate * 3, tag: `rps${rate * 3}` };
});
const stages = plan.flatMap(({ ramp, hold, rate }) => [
  { duration: `${ramp}s`, target: rate },
  { duration: `${hold}s`, target: rate },
]);
stages.push({ duration: profile === 'smoke' ? '1s' : '10s', target: 0 });

const thresholds = {};
for (const stage of plateaus) {
  const filter = `{phase:${stage.tag}}`;
  thresholds[`http_req_duration${filter}`] = ['p(95)<=2000'];
  thresholds[`http_req_failed${filter}`] = ['rate<0.01'];
  thresholds[`checks${filter}`] = ['rate>=0.99'];
  thresholds[`http_reqs${filter}`] = [`count>=${Math.ceil(stage.targetRps * stage.hold * 0.95)}`];
}
thresholds.dropped_iterations = ['count==0'];

export const options = {
  summaryTrendStats: ['avg', 'min', 'med', 'max', 'p(95)', 'p(99)'],
  scenarios: Object.fromEntries(['listHabits', 'profileAndTodos'].map((name) => [name, {
    executor: 'ramping-arrival-rate',
    exec: name,
    timeUnit: '1s',
    startRate: 1,
    stages,
    preAllocatedVUs: profile === 'stress' ? 45 : 12,
    maxVUs: profile === 'stress' ? 90 : 30,
    gracefulStop: '15s',
  }])),
  thresholds,
};

export function setup() {
  const username = `lr5_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const email = `${username}@example.com`;
  const password = 'Lab5-Local-Demo-2026!';
  const params = {
    headers: { 'Content-Type': 'application/json', 'x-client': 'LR5-Local-k6' },
    tags: { phase: 'setup' },
    redirects: 0,
    timeout: '10s',
  };
  const registration = http.post(`${base}/user/auth/local/register`,
    JSON.stringify({ username, email, password, confirmPassword: password }),
    { ...params, tags: { phase: 'setup', name: 'register' }, responseCallback: http.expectedStatuses(201) });
  if (registration.status !== 201) throw new Error(`Local registration returned HTTP ${registration.status}.`);
  const login = http.post(`${base}/user/auth/local/login`,
    JSON.stringify({ username: email, password }), { ...params, tags: { phase: 'setup', name: 'login' } });
  if (login.status !== 200) throw new Error(`Local login returned HTTP ${login.status}.`);
  const credential = login.json('data');
  if (!credential || !(credential.id || credential._id) || !credential.apiToken) {
    throw new Error('Local login did not return a user ID and API token.');
  }
  return { id: credential.id || credential._id, token: credential.apiToken };
}

function phase() {
  const seconds = (Date.now() - execution.scenario.startTime) / 1000;
  const stage = plateaus.find(({ start, end }) => seconds >= start && seconds < end);
  return stage ? stage.tag : 'ramp';
}

function get(credentials, path, name, phaseTag) {
  return http.get(`${base}${path}`, {
    headers: {
      'x-api-user': credentials.id,
      'x-api-key': credentials.token,
      'x-client': `${credentials.id}-LR5-k6`,
    },
    tags: { phase: phaseTag, name },
    redirects: 0,
    timeout: '8s',
    responseCallback: http.expectedStatuses(200),
  });
}

function readJson(response) {
  if (response.status !== 200) return null;
  try { return response.json(); } catch (_) { return null; }
}

function checkList(response, label, phaseTag) {
  const body = readJson(response);
  check(response, {
    [`${label}: HTTP 200 и массив data`]: (r) => r.status === 200 && body?.success === true && Array.isArray(body.data),
  }, { phase: phaseTag });
}

export function listHabits(credentials) {
  const tag = phase();
  checkList(get(credentials, '/tasks/user?type=habits', 'list habits', tag), 'Привычки', tag);
}

export function profileAndTodos(credentials) {
  const tag = phase();
  const response = get(credentials, '/user', 'get profile', tag);
  const body = readJson(response);
  check(response, {
    'Профиль: HTTP 200 и ID тестового пользователя': (r) => r.status === 200
      && body?.success === true && !!body.data?.profile
      && (body.data.id || body.data._id) === credentials.id,
  }, { phase: tag });
  // Always make the second request to keep the workload mix stable on errors.
  checkList(get(credentials, '/tasks/user?type=todos', 'list todos', tag), 'Список To Do', tag);
}

export function handleSummary(data) {
  const phases = plateaus.map((stage) => {
    const values = (metric) => data.metrics[`${metric}{phase:${stage.tag}}`]?.values || {};
    const duration = values('http_req_duration');
    const requests = values('http_reqs').count || 0;
    const errorRate = values('http_req_failed').rate;
    const checkRate = values('checks').rate;
    const rps = requests / stage.hold;
    const passed = rps >= stage.targetRps * 0.95 && duration['p(95)'] <= 2000
      && errorRate < 0.01 && checkRate >= 0.99;
    return { ...stage, requests, rps, averageMs: duration.avg, p95Ms: duration['p(95)'],
      p99Ms: duration['p(99)'], errorRate, checkRate, passed };
  });
  const droppedIterations = data.metrics.dropped_iterations?.values.count || 0;
  const errors = Object.entries(data.metrics).flatMap(([name, metric]) =>
    Object.entries(metric.thresholds || {}).filter(([, result]) => !result.ok)
      .map(([expression]) => `${name}: ${expression}`));
  const format = (n, decimals = 2) => typeof n === 'number' ? n.toFixed(decimals) : 'n/a';
  const lines = phases.map((p) => `${p.targetRps} RPS: actual ${format(p.rps)}, p95 ${format(p.p95Ms)} ms, p99 ${format(p.p99Ms)} ms, errors ${format(p.errorRate * 100)}%, ${p.passed ? 'PASS' : 'FAIL'}`);
  const summary = { profile, phases, droppedIterations, failedThresholds: errors, metrics: data.metrics };
  const summaryPath = __ENV.RESULT_PATH || `results/${profile}.json`;
  return {
    [summaryPath]: JSON.stringify(summary, null, 2),
    stdout: `\nProfile: ${profile}\n${lines.join('\n')}\nDropped iterations: ${droppedIterations}\nFailed thresholds: ${errors.length ? errors.join('; ') : 'none'}\nSummary: ${summaryPath}\n`,
  };
}
