// Maps a GitHub Actions event to a Plane state change + comment.
// Reads GITHUB_EVENT_NAME and the payload at GITHUB_EVENT_PATH.
// Env: PLANE_URL, PLANE_API_KEY, PLANE_WORKSPACE; optional PLANE_PROJECT_IDENTIFIER, PLANE_DRY_RUN=1,
// PLANE_QA_IDS (comma-separated Plane user ids, assigned when a PR is merged).
// A missing key or missing Plane item is logged and skipped (exit 0). Any other API error fails the run.

import { readFileSync } from 'node:fs';

const env = process.env;
const DRY = env.PLANE_DRY_RUN === '1';
const eventName = env.GITHUB_EVENT_NAME;
const ev = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8'));

// States this script uses. Missing ones are created in the Plane project automatically.
const STATES = {
  'In Development':    { group: 'started',   color: '#3b82f6' },
  'CI Failed':         { group: 'started',   color: '#ef4444' },
  'In Review':         { group: 'started',   color: '#f59e0b' },
  'Changes Requested': { group: 'started',   color: '#f97316' },
  'Approved':          { group: 'started',   color: '#22c55e' },
  'Ready for QA':      { group: 'started',   color: '#8b5cf6' },
  'Closed':            { group: 'cancelled', color: '#6b7280' },
};
// A plain push must not drag an item backwards from these.
const PUSH_KEEPS = new Set(['In Review', 'Approved', 'Ready for QA', 'Changes Requested', 'CI Failed']);

const esc = (s) => String(s ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const link = (url, text) => `<a href="${esc(url)}">${esc(text)}</a>`;

// ---- 1. Work out: which text carries the key, what happened -------------------------
function describe() {
  const repoUrl = ev.repository?.html_url;
  switch (eventName) {
    case 'push': {
      const branch = ev.ref.replace('refs/heads/', '');
      const n = ev.commits?.length ?? 0;
      const msg = (ev.head_commit?.message ?? '').split('\n')[0];
      return {
        text: `${branch} ${msg}`,
        state: 'In Development', onlyIfNot: PUSH_KEEPS,
        comment: `🚀 ${esc(ev.pusher?.name)} pushed ${n} commit(s) to <code>${esc(branch)}</code>: ${esc(msg)} — ${link(ev.compare, 'diff')}`,
      };
    }
    case 'pull_request': {
      const pr = ev.pull_request;
      const text = `${pr.head.ref} ${pr.title}`;
      const prLink = link(pr.html_url, `PR #${pr.number}`);
      switch (ev.action) {
        case 'opened': case 'reopened': case 'ready_for_review':
          return { text, state: 'In Review', comment: `📬 ${prLink} ${ev.action.replace('_', ' ')}: ${esc(pr.title)}` };
        case 'converted_to_draft':
          return { text, state: 'In Development', comment: `📝 ${prLink} converted to draft` };
        case 'review_requested': {
          const who = ev.requested_reviewer?.login ?? ev.requested_team?.name ?? 'someone';
          return { text, comment: `👀 Review requested from <b>${esc(who)}</b> on ${prLink}` };
        }
        case 'auto_merge_enabled':
          return { text, comment: `⏳ Merge requested: ${esc(ev.sender?.login)} enabled auto-merge on ${prLink}` };
        case 'auto_merge_disabled':
          return { text, comment: `⏸️ Auto-merge disabled on ${prLink}` };
        case 'closed':
          return pr.merged
            ? { text, state: 'Ready for QA', assignQa: true, comment: `✅ ${prLink} merged into <code>${esc(pr.base.ref)}</code> by ${esc(pr.merged_by?.login)}. Ready for testing.` }
            : { text, state: 'Closed', comment: `🚫 ${prLink} closed without merging` };
      }
      return null;
    }
    case 'pull_request_review': {
      const pr = ev.pull_request, r = ev.review;
      const text = `${pr.head.ref} ${pr.title}`;
      const prLink = link(r.html_url, `PR #${pr.number}`);
      const who = esc(r.user?.login);
      if (r.state === 'approved')
        return { text, state: 'Approved', comment: `👍 ${who} approved ${prLink}` };
      if (r.state === 'changes_requested')
        return { text, state: 'Changes Requested', comment: `🔁 ${who} requested changes on ${prLink}${r.body ? `: ${esc(r.body)}` : ''}` };
      return { text, comment: `💬 ${who} commented on ${prLink}${r.body ? `: ${esc(r.body)}` : ''}` };
    }
    case 'workflow_run': {
      const run = ev.workflow_run;
      const text = `${run.head_branch} ${run.head_commit?.message ?? ''}`;
      const runLink = link(run.html_url, `${run.name} run #${run.run_number}`);
      if (run.conclusion === 'success')
        return { text, comment: `🟢 ${runLink} passed`, recoverFrom: 'CI Failed' };
      if (run.conclusion === 'failure' || run.conclusion === 'timed_out')
        return { text, state: 'CI Failed', comment: `🔴 ${runLink} ${run.conclusion === 'timed_out' ? 'timed out' : 'failed'} on <code>${esc(run.head_branch)}</code>` };
      return { text, comment: `⚪ ${runLink} ${esc(run.conclusion)}` };
    }
  }
  return null;
}

const what = describe();
if (!what) { console.log(`Nothing to track for ${eventName}/${ev.action ?? ''}`); process.exit(0); }

// ---- 2. Find the key ----------------------------------------------------------------
const ident = env.PLANE_PROJECT_IDENTIFIER;
const keyRe = ident ? new RegExp(`\\b${ident}-\\d+\\b`, 'i') : /\b[A-Za-z][A-Za-z0-9]*-\d+\b/;
const key = what.text.match(keyRe)?.[0].toUpperCase();
if (!key) { console.log(`::notice::No Plane key found in "${what.text.trim()}". Skipping.`); process.exit(0); }
console.log(`Key: ${key} | ${eventName}/${ev.action ?? ''}`);

if (DRY) {
  console.log(`[dry-run] ${key} state=${what.state ?? '-'} assignQa=${!!what.assignQa} comment=${what.comment}`);
  process.exit(0);
}

// ---- 3. Talk to Plane ---------------------------------------------------------------
for (const k of ['PLANE_URL', 'PLANE_API_KEY', 'PLANE_WORKSPACE']) {
  if (!env[k]) { console.error(`Missing ${k}`); process.exit(1); }
}
const base = `${env.PLANE_URL.replace(/\/$/, '')}/api/v1/workspaces/${env.PLANE_WORKSPACE}`;
async function api(method, path, body) {
  const r = await fetch(base + path, {
    method,
    headers: { 'X-API-Key': env.PLANE_API_KEY, 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`${method} ${path} -> ${r.status} ${await r.text()}`);
  return r.json();
}

const item = await api('GET', `/work-items/${key}/`);
if (!item) { console.log(`::notice::Plane has no work item ${key}. Create it in Plane first. Skipping.`); process.exit(0); }
const pid = item.project, iid = item.id;

const stateList = async () => {
  const j = await api('GET', `/projects/${pid}/states/`);
  return j.results ?? j;
};
let states = await stateList();
const nameOf = (id) => states.find((s) => s.id === id)?.name;
const current = nameOf(item.state);

async function stateId(name) {
  let s = states.find((x) => x.name === name);
  if (!s) {
    s = await api('POST', `/projects/${pid}/states/`, { name, ...STATES[name] });
    states.push(s);
    console.log(`Created Plane state "${name}"`);
  }
  return s.id;
}

let target = what.state;
if (target && what.onlyIfNot?.has(current)) target = undefined;
if (!target && what.recoverFrom && current === what.recoverFrom) target = 'In Review';
if (target && target !== current) {
  await api('PATCH', `/projects/${pid}/work-items/${iid}/`, { state: await stateId(target) });
  console.log(`${key}: ${current} -> ${target}`);
}
if (what.assignQa) {
  const qa = (env.PLANE_QA_IDS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  if (!qa.length) console.log('::warning::PLANE_QA_IDS is not set, so no tester was assigned.');
  else {
    // Keep whoever is already assigned (the developer) and add the testers.
    const assigned = (item.assignees ?? []).map((a) => a.id ?? a);
    await api('PATCH', `/projects/${pid}/work-items/${iid}/`, { assignees: [...new Set([...assigned, ...qa])] });
    console.log(`${key}: assigned testers`);
  }
}
await api('POST', `/projects/${pid}/work-items/${iid}/comments/`, { comment_html: `<p>${what.comment}</p>` });
console.log(`${key}: commented`);
